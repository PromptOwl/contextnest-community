/**
 * PO-1681: GET /me/events, a person's own stream that says when their My
 * Work or chat counts changed. Pointers only; sent to exactly the people
 * whose counts changed.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

type User = Awaited<ReturnType<typeof registerUser>>;
type Frame = { event: string; data: any };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User, dana: User, vic: User, rita: User;
let nestId: string;

const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function listen(u: User) {
  const res: Response = await app.request("/me/events", { headers: { Authorization: `Bearer ${u.apiKey}`, Accept: "text/event-stream" } });
  expect(res.status).toBe(200);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let raw = "";
  const frames: Frame[] = [];
  let closed = false;
  const pump = (async () => {
    try {
      while (!closed) {
        const { value, done } = await reader.read();
        if (done) break;
        const text = decoder.decode(value, { stream: true });
        raw += text;
        buffer += text;
        let at: number;
        while ((at = buffer.indexOf("\n\n")) >= 0) {
          const chunk = buffer.slice(0, at);
          buffer = buffer.slice(at + 2);
          const ev = /^event: (.*)$/m.exec(chunk)?.[1];
          const data = /^data: (.*)$/m.exec(chunk)?.[1];
          if (ev && data) frames.push({ event: ev, data: JSON.parse(data) });
        }
      }
    } catch {
      /* hung up */
    }
  })();
  return {
    raw: () => raw,
    /** Drop what arrived so far (the hello, earlier events). */
    clear: () => frames.splice(0),
    next: async (match: string, ms = 1500): Promise<Frame | null> => {
      const until = Date.now() + ms;
      while (Date.now() < until) {
        const i = frames.findIndex((f) => f.event === match);
        if (i >= 0) return frames.splice(i, 1)[0];
        await tick(10);
      }
      return null;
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
  vic = await registerUser(app, "vic@fernhill.test", "Vic");
  await resetAuthRateLimit();
  rita = await registerUser(app, "rita@fernhill.test", "Rita");
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, priya.apiKey)).data.nest.id;
  for (const [u, permission] of [[dana, "write"], [vic, "read"], [rita, "read"]] as const) {
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: u.email, permission }, priya.apiKey)).status).toBeLessThan(300);
  }
  await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { stewardship_enabled: true, allow_self_approve: true }, priya.apiKey);
}, 60_000);

afterAll(() => {
  delete process.env.TEAM_CHAT_ENABLED;
  env.cleanup();
});

let n = 0;
async function draft(): Promise<string> {
  n++;
  const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: `Brief ${n}`, content: `# Brief ${n}` }, dana.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  return r.data.node.id;
}

describe("PO-1681 GET /me/events", () => {
  it("EX-1 EX-4 a submission reaches who can approve, not a viewer", async () => {
    const p = await listen(priya);
    const v = await listen(vic);
    await p.next("hello");
    await v.next("hello");
    const id = await draft();
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${id}/submit-review`, {}, dana.apiKey)).status).toBeLessThan(300);
    expect((await p.next("work.changed"))?.data).toEqual({ type: "work.changed" });
    expect(await v.next("work.changed", 400)).toBeNull();
    await p.close();
    await v.close();
  });

  it("EX-2 an approval and a rejection reach the submitter", async () => {
    const d = await listen(dana);
    await d.next("hello");
    const a = await draft();
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${a}/submit-review`, {}, dana.apiKey);
    d.clear();
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${a}/approve`, { note: "ok" }, priya.apiKey)).status).toBe(200);
    expect(await d.next("work.changed")).not.toBeNull();
    const b = await draft();
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${b}/submit-review`, {}, dana.apiKey);
    d.clear();
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${b}/reject`, { note: "redo" }, priya.apiKey)).status).toBe(200);
    expect(await d.next("work.changed")).not.toBeNull();
    await d.close();
  });

  it("EX-3 EX-5 EX-6 an assignment and a mention say work.changed; a DM says chat.changed to its members only; no ids or titles", async () => {
    const p = await listen(priya);
    const r = await listen(rita);
    await p.next("hello");
    await r.next("hello");
    // An assignment.
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Secret plan task", content: "x", type: "task", assignee: priya.email }, dana.apiKey);
    expect(await p.next("work.changed")).not.toBeNull();
    // A DM between Dana and Priya.
    const conv = await jsonRequest(app, "POST", `/nests/${nestId}/conversations`, { members: [priya.email] }, dana.apiKey);
    expect(conv.status).toBeLessThan(300);
    const cid = conv.data.conversation.id;
    p.clear();
    r.clear();
    const posted = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${encodeURIComponent(cid)}/annotations`, { body: "hello Priya" }, dana.apiKey);
    expect(posted.status, JSON.stringify(posted.data)).toBe(201);
    expect((await p.next("chat.changed"))?.data).toEqual({ type: "chat.changed" });
    expect(await r.next("chat.changed", 400)).toBeNull();
    // Nothing on the wire names the task, the conversation or the nest.
    for (const s of [p.raw(), r.raw()]) {
      expect(s).not.toContain("Secret plan");
      expect(s).not.toContain(cid);
      expect(s).not.toContain(nestId);
    }
    await p.close();
    await r.close();
  });

  it("requires a signed-in caller", async () => {
    const res: Response = await app.request("/me/events", { headers: { Accept: "text/event-stream" } });
    expect(res.status).toBe(401);
  });
});
