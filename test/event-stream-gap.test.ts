/**
 * The shared stream helper (src/shared/event-stream.ts), rollup 3 review on
 * #767: an event emitted while a stream is being opened (during the
 * credential check, before the subscriber is registered) must reach that
 * stream, either in the replay or live, never fall between the two. And the
 * oldest stream is ended only once the new one is actually subscribed.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

const hook = vi.hoisted(() => ({ during: null as null | (() => void) }));
vi.mock("../src/auth/sessions.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/auth/sessions.js")>();
  return {
    ...real,
    credentialGuard: async (...args: Parameters<typeof real.credentialGuard>) => {
      const fn = hook.during;
      hook.during = null;
      fn?.();
      return real.credentialGuard(...args);
    },
  };
});

import { setupTestEnv, createTestApp, registerUser } from "./helpers.js";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: Awaited<ReturnType<typeof registerUser>>;
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function open(lastEventId?: string) {
  const headers: Record<string, string> = { Authorization: `Bearer ${priya.apiKey}`, Accept: "text/event-stream" };
  if (lastEventId) headers["Last-Event-ID"] = lastEventId;
  const res: Response = await app.request("/me/events", { headers });
  expect(res.status).toBe(200);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let raw = "";
  let done = false;
  void (async () => {
    try {
      for (;;) {
        const r = await reader.read();
        if (r.done) break;
        raw += decoder.decode(r.value, { stream: true });
      }
    } catch {
      /* hung up */
    }
    done = true;
  })();
  return {
    raw: () => raw,
    ended: () => done,
    close: async () => {
      await reader.cancel().catch(() => {});
    },
  };
}

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  priya = await registerUser(app, "gap-priya@example.com", "Priya");
}, 60_000);

afterAll(() => env.cleanup());

describe("shared event stream: opening", () => {
  it("an event emitted while the stream is being opened reaches it", async () => {
    const events = await import("../src/chat/events.js");
    const topic = events.personTopic(priya.userId);
    const since = String(events.latestEventId(topic));
    hook.during = () => {
      events.emitChatEvent(topic, { type: "work.changed", marker: "in-the-gap" });
    };
    const s = await open(since);
    await vi.waitFor(() => expect(s.raw()).toContain("in-the-gap"), { timeout: 1500, interval: 20 });
    await s.close();
  });

  it("the oldest stream is ended only once the new one is subscribed", async () => {
    const events = await import("../src/chat/events.js");
    const topic = events.personTopic(priya.userId);
    const streams = [];
    for (let i = 0; i < events.MAX_STREAMS_PER_USER; i++) streams.push(await open());
    await vi.waitFor(() => expect(events._subscriberCount(topic, priya.userId)).toBe(events.MAX_STREAMS_PER_USER), { timeout: 1500, interval: 20 });
    // The sixth goes away while it is being checked: nobody loses a stream for it.
    const gone = new AbortController();
    hook.during = () => gone.abort();
    await app
      .request("/me/events", { headers: { Authorization: `Bearer ${priya.apiKey}`, Accept: "text/event-stream" }, signal: gone.signal })
      .then((r: Response) => r.body?.cancel())
      .catch(() => {});
    await tick(100);
    expect(streams.some((s) => s.ended())).toBe(false);
    expect(events._subscriberCount(topic, priya.userId)).toBe(events.MAX_STREAMS_PER_USER);
    for (const s of streams) await s.close();
  });
});
