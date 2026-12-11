/**
 * Red team 2026-12-07 on GET /me/events (PO-1681), fixed in the shared
 * stream helper:
 *   L4 (PO-1727) `hello` carried a server-wide counter, so two connects told
 *      a person how many events everyone else had in between;
 *   L5 (PO-1729) a stream opened with an API key kept delivering after the
 *      key was deleted.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";

type User = Awaited<ReturnType<typeof registerUser>>;

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User, dana: User, mallory: User;
let nestId: string;

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function listen(apiKey: string) {
  const res: Response = await app.request("/me/events", { headers: { Authorization: `Bearer ${apiKey}`, Accept: "text/event-stream" } });
  expect(res.status).toBe(200);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let raw = "";
  let ended = false;
  let closed = false;
  const pump = (async () => {
    try {
      while (!closed) {
        const { value, done } = await reader.read();
        if (done) {
          ended = true;
          break;
        }
        raw += decoder.decode(value, { stream: true });
      }
    } catch {
      /* hung up */
    }
  })();
  return {
    raw: () => raw,
    /** The server ended the stream (not this client). */
    ended: () => ended,
    helloId: async () => {
      await vi.waitFor(() => expect(raw).toMatch(/event: hello[\s\S]*?\n\n/), { timeout: 3000, interval: 20 });
      return Number(/^id: (\d+)$/m.exec(raw)![1]);
    },
    close: async () => {
      closed = true;
      await reader.cancel().catch(() => {});
      await Promise.race([pump, tick(200)]);
    },
  };
}

beforeAll(async () => {
  env = setupTestEnv();
  process.env.TEAM_CHAT_ENABLED = "true";
  app = await createTestApp("key");
  priya = await registerUser(app, "priya@fernhill.test", "Priya");
  dana = await registerUser(app, "dana@fernhill.test", "Dana");
  mallory = await registerUser(app, "mallory@outside.test", "Mallory");
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, priya.apiKey)).data.nest.id;
  expect((await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: dana.email, permission: "write" }, priya.apiKey)).status).toBeLessThan(300);
}, 240_000);

afterAll(() => {
  delete process.env.TEAM_CHAT_ENABLED;
  env.cleanup();
});

describe("GET /me/events: ids and the credential", () => {
  it("PO-1727 EX-1 other people's events move neither my hello id nor my event ids", async () => {
    const { announceWork } = await import("../src/me/work-events.js");
    const first = await listen(mallory.apiKey);
    const before = await first.helloId();
    await first.close();
    // Other people's activity: a DM between Priya and Dana, and events on their own streams.
    const p = await listen(priya.apiKey);
    await p.helloId();
    const conv = await jsonRequest(app, "POST", `/nests/${nestId}/conversations`, { members: [priya.email] }, dana.apiKey);
    for (let i = 0; i < 5; i++) {
      await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${encodeURIComponent(conv.data.conversation.id)}/annotations`, { body: `note ${i}` }, dana.apiKey);
      announceWork(priya.userId, "work");
    }
    await vi.waitFor(() => expect(p.raw()).toContain("work.changed"), { timeout: 3000, interval: 20 });
    await p.close();

    const again = await listen(mallory.apiKey);
    expect(await again.helloId()).toBe(before);
    announceWork(mallory.userId, "work");
    await vi.waitFor(() => expect(again.raw()).toContain("work.changed"), { timeout: 3000, interval: 20 });
    expect(again.raw()).toContain(`id: ${before + 1}\n`);
    await again.close();
  });

  it("PO-1729 EX-1 a stream opened with an API key ends when the key is deleted; nothing is written after", async () => {
    const events = await import("../src/chat/events.js");
    const { announceWork } = await import("../src/me/work-events.js");
    const minted = await jsonRequest(app, "POST", "/auth/keys", { label: "leaked" }, mallory.apiKey);
    expect(minted.status, JSON.stringify(minted.data)).toBeLessThan(300);
    const key: string = minted.data.key ?? minted.data.apiKey ?? minted.data.api_key;
    const keys = await jsonRequest(app, "GET", "/auth/keys", undefined, mallory.apiKey);
    const keyId = (keys.data.keys as Array<{ id: string; label: string | null }>).find((k) => k.label === "leaked")!.id;
    events._setHeartbeatMs(50);
    try {
      const s = await listen(key);
      await s.helloId();
      announceWork(mallory.userId, "work");
      await vi.waitFor(() => expect(s.raw()).toContain("work.changed"), { timeout: 3000, interval: 20 });
      const del = await jsonRequest(app, "DELETE", `/auth/keys/${keyId}`, undefined, mallory.apiKey);
      expect(del.status, JSON.stringify(del.data)).toBe(200);
      announceWork(mallory.userId, "chat");
      await vi.waitFor(() => expect(s.ended()).toBe(true), { timeout: 3000, interval: 20 });
      expect(s.raw()).not.toContain("chat.changed");
      await s.close();
    } finally {
      events._setHeartbeatMs(null);
    }
  });
});
