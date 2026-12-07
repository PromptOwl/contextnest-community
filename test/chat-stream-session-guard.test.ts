/**
 * The chat event stream ends with the session that opened it.
 *
 * A stream opened by a browser session used to check the session once, at
 * connect: the heartbeat re-asked nest membership for that user, never
 * whether the session was still alive. So after a sign-out (the session row
 * deleted) the stream kept delivering that person's events, to whoever now
 * held the tab. Found while investigating the 2026-11-28 report.
 *
 * Examples EX-1..EX-3 are on the Engineering Ops ticket "[Community Nest]
 * Switching accounts drops everything the old account had open".
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

type User = Awaited<ReturnType<typeof registerUser>>;
type Frame = { event: string; data: any };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: User;
let rita: User;
let nestId: string;
let events: typeof import("../src/chat/events.js");

/** Subscribe by browser session cookie (no API key), and read frames. */
async function subscribeByCookie(cookie: string) {
  const res: Response = await app.request(`/nests/${nestId}/chat/events`, {
    method: "GET",
    headers: { Cookie: cookie, Accept: "text/event-stream" },
  });
  expect(res.status).toBe(200);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const frames: Frame[] = [];
  let ended = false;
  const pump = (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let at: number;
        while ((at = buffer.indexOf("\n\n")) >= 0) {
          const chunk = buffer.slice(0, at);
          buffer = buffer.slice(at + 2);
          let event = "message";
          const data: string[] = [];
          for (const line of chunk.split("\n")) {
            if (line.startsWith("event:")) event = line.slice(6).trim();
            else if (line.startsWith("data:")) data.push(line.slice(5).trim());
          }
          if (data.length) frames.push({ event, data: JSON.parse(data.join("\n")) });
        }
      }
    } catch {
      /* cancelled */
    } finally {
      ended = true;
    }
  })();
  const waitFor = async (pred: () => boolean, ms = 2000) => {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      if (pred()) return true;
      await new Promise((r) => setTimeout(r, 10));
    }
    return pred();
  };
  return {
    frames,
    ended: () => ended,
    waitFor,
    close: async () => {
      await reader.cancel().catch(() => {});
      await pump;
    },
  };
}

beforeAll(async () => {
  env = setupTestEnv();
  delete process.env.EXPERIMENTAL_AGENT_STREAM;
  process.env.TEAM_CHAT_ENABLED = "true";
  app = await createTestApp("key", { ownerEmail: "olivia@guard.test" });
  owner = await registerUser(app, "olivia@guard.test", "Olivia Owner");
  rita = await registerUser(app, "rita@guard.test", "Rita Reader");
  await resetAuthRateLimit();
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Guarded" }, owner.apiKey)).data.nest.id;
  const share = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: rita.email, permission: "read" }, owner.apiKey);
  expect(share.status, JSON.stringify(share.data)).toBeLessThan(300);
  events = await import("../src/chat/events.js");
  events._setHeartbeatMs(50);
});

afterAll(() => {
  events?._setHeartbeatMs(null);
  delete process.env.TEAM_CHAT_ENABLED;
  env.cleanup();
});

describe("chat event stream: session guard", () => {
  it("EX-3: a stream on a live session receives events, as today", async () => {
    const s = await subscribeByCookie(owner.cookie);
    expect(await s.waitFor(() => s.frames.some((f) => f.event === "hello"))).toBe(true);
    events.emitChatEvent(nestId, { type: "message.changed", conversation: "nodes/channels/general", thread_id: "t", message_id: "live" });
    expect(await s.waitFor(() => s.frames.some((f) => f.data?.message_id === "live"))).toBe(true);
    await s.close();
  });

  it("EX-1/EX-2: after sign-out the stream writes nothing more and hangs up", async () => {
    // Rita's own session, separate from the one registration gave the owner.
    const login = await app.request("/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: rita.email, password: "testpass" }),
    });
    expect(login.status).toBe(200);
    const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
    const s = await subscribeByCookie(cookie);
    expect(await s.waitFor(() => s.frames.some((f) => f.event === "hello"))).toBe(true);

    const out = await app.request("/auth/logout", { method: "POST", headers: { Cookie: cookie } });
    expect(out.status).toBe(200);

    // EX-2: an event published after the session is gone is not written.
    events.emitChatEvent(nestId, { type: "message.changed", conversation: "nodes/channels/general", thread_id: "t", message_id: "after-logout" });
    // EX-1: the stream ends within a few heartbeats.
    expect(await s.waitFor(() => s.ended(), 2000)).toBe(true);
    expect(s.frames.some((f) => f.data?.message_id === "after-logout")).toBe(false);
    await s.close();
  });
});
