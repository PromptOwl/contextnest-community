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

  // Rollup 3 review follow-up (#746): an inbox write used to look up every
  // connected person in one unbounded `users WHERE id IN (...)` query, on
  // every notice. Who is connected, and their email, is known in memory.
  it("an inbox notice reaches the connected person without a users lookup", async () => {
    const { getDb } = await import("../src/db/client.js");
    const { insertNotification } = await import("../src/notify/inbox.js");
    const p = await listen(priya);
    await p.next("hello");
    const db = getDb() as any;
    const seen: string[] = [];
    const spied = ["get", "all"].map((m) => {
      const real = db[m];
      db[m] = (sql: string, params?: unknown[]) => (seen.push(sql), real.call(db, sql, params));
      return () => (db[m] = real);
    });
    try {
      await insertNotification({ nestId, userEmail: priya.email, kind: "mention", subjectId: "nodes/x", message: "m" });
      expect(await p.next("work.changed")).not.toBeNull();
    } finally {
      spied.forEach((undo) => undo());
    }
    expect(seen.filter((s) => /FROM users WHERE id IN/i.test(s))).toEqual([]);
    await p.close();
  });

  it("who is connected, and their email, lives on the open streams only", async () => {
    const { connectedPeople } = await import("../src/chat/events.js");
    const p = await listen(priya);
    await p.next("hello");
    expect(connectedPeople()).toContainEqual({ id: priya.userId, email: priya.email.toLowerCase() });
    await p.close();
    await tick(100);
    expect(connectedPeople().map((x) => x.id)).not.toContain(priya.userId);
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
    // The count signals name nothing. The live chat event (#767 W-4) names
    // the conversation to its members only, and never carries the text.
    expect(p.raw()).not.toContain("Secret plan");
    expect(p.raw()).not.toContain("hello Priya");
    for (const s of [r.raw()]) {
      expect(s).not.toContain("Secret plan");
      expect(s).not.toContain(cid);
      expect(s).not.toContain(nestId);
    }
    await p.close();
    await r.close();
  });

  it("#767 W-4 a nest's live chat rides /me/events as chat.event, to exactly who the nest chat stream would tell", async () => {
    const enc = encodeURIComponent;
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "w4-open" }, dana.apiKey)).status).toBeLessThan(300);
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "w4-private", private: true }, dana.apiKey)).status).toBeLessThan(300);
    await resetAuthRateLimit();
    const outsider = await registerUser(app, "olga@elsewhere.test", "Olga");
    const p = await listen(priya);
    const v = await listen(vic);
    const o = await listen(outsider);
    for (const l of [p, v, o]) await l.next("hello");
    const post = (channel: string, body: string) =>
      jsonRequest(app, "POST", `/nests/${nestId}/nodes/${enc(`nodes/channels/${channel}`)}/annotations`, { body }, dana.apiKey);
    expect((await post("w4-open", "open news")).status).toBe(201);
    const heard = await p.next("chat.event", 5000);
    expect(heard?.data.nest_id).toBe(nestId);
    expect(heard?.data.event).toMatchObject({ type: "message.new", conversation: "nodes/channels/w4-open" });
    expect(await v.next("chat.event", 5000)).not.toBeNull(); // a read collaborator reads chat too
    expect(await o.next("chat.event", 400)).toBeNull(); // not on the nest
    expect(p.raw()).not.toContain("open news"); // a pointer, never the text
    // A private channel: its members only (Dana made it; Priya is not in it).
    p.clear();
    expect((await post("w4-private", "members only")).status).toBe(201);
    expect(await p.next("chat.event", 700)).toBeNull();
    // Typing reaches the channel's readers live, as it did on the nest stream.
    p.clear();
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/chat/typing`, { conversation: "nodes/channels/w4-open" }, dana.apiKey)).status).toBe(200);
    expect((await p.next("chat.event", 5000))?.data.event.type).toBe("typing");
    for (const l of [p, v, o]) await l.close();
  });

  it("requires a signed-in caller", async () => {
    const res: Response = await app.request("/me/events", { headers: { Accept: "text/event-stream" } });
    expect(res.status).toBe(401);
  });
});

describe("PO-1681 red-team fixes", () => {
  const enc = encodeURIComponent;
  const unread = async (u: User) => (await jsonRequest(app, "GET", "/me/chat/unread", undefined, u.apiKey)).data;
  const convUnread = (data: any, cid: string): number =>
    data.nests.flatMap((x: any) => x.conversations).find((x: any) => x.id === cid)?.unread ?? 0;
  const chanUnread = (data: any, name: string): number | undefined =>
    data.nests.flatMap((x: any) => x.channels).find((x: any) => x.name === name)?.unread;
  const post = (id: string, body: string, u: User) => jsonRequest(app, "POST", `/nests/${nestId}/nodes/${enc(id)}/annotations`, { body }, u.apiKey);
  let cid: string;

  it("FIX-1 a DM right after a count read is counted: chat.changed drops the person's cached count", async () => {
    cid = (await jsonRequest(app, "POST", `/nests/${nestId}/conversations`, { members: [priya.email] }, dana.apiKey)).data.conversation.id;
    const p = await listen(priya);
    await p.next("hello");
    await tick(700); // let the signal for the new conversation pass: the next one is the message's
    const before = convUnread(await unread(priya), cid); // the count is now cached for 30 s
    p.clear();
    expect((await post(cid, "one more", dana)).status).toBe(201);
    expect(await p.next("chat.changed", 5000)).not.toBeNull();
    expect(convUnread(await unread(priya), cid)).toBe(before + 1);
    await p.close();
  });

  it("FIX-1 marking a conversation read drops the count at once, and tells my other tabs", async () => {
    const p = await listen(priya);
    await p.next("hello");
    await tick(700);
    expect(convUnread(await unread(priya), cid)).toBeGreaterThan(0);
    p.clear();
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/conversations/${enc(cid)}/read`, {}, priya.apiKey)).status).toBe(200);
    expect(convUnread(await unread(priya), cid)).toBe(0);
    expect(await p.next("chat.changed", 5000)).not.toBeNull();
    await p.close();
  });

  it("FIX-2 a channel post says chat.changed to connected readers, and the count moves; a private channel only to its members", async () => {
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "general-live" }, dana.apiKey)).status).toBeLessThan(300);
    const priv = await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "need-to-know", private: true }, dana.apiKey);
    expect(priv.status).toBeLessThan(300);
    const p = await listen(priya);
    const r = await listen(rita);
    await p.next("hello");
    await r.next("hello");
    await tick(700); // let the channel.created bursts end
    const before = chanUnread(await unread(priya), "general-live") ?? 0;
    p.clear();
    r.clear();
    expect((await post("nodes/channels/general-live", "hello all", dana)).status).toBe(201);
    expect((await p.next("chat.changed", 5000))?.data).toEqual({ type: "chat.changed" });
    expect(await r.next("chat.changed", 5000)).not.toBeNull();
    expect(chanUnread(await unread(priya), "general-live")).toBe(before + 1);
    await tick(700);
    p.clear();
    r.clear();
    expect((await post("nodes/channels/need-to-know", "for members", dana)).status).toBe(201);
    expect(await p.next("chat.changed", 700)).toBeNull();
    expect(await r.next("chat.changed", 100)).toBeNull();
    // The private channel reaches neither (Dana made it; they are not in
    // it). The open one reaches both as a chat.event (#767 W-4): a pointer,
    // never the text.
    for (const s of [p.raw(), r.raw()]) {
      expect(s).not.toContain("need-to-know");
      expect(s).not.toContain("hello all");
      expect(s).toContain('"conversation":"nodes/channels/general-live"');
    }
    await p.close();
    await r.close();
  });

  it("FIX-2 being added to a private channel, chat switched off or on, and joining the nest all say chat.changed", async () => {
    const r = await listen(rita);
    await r.next("hello");
    await tick(700);
    r.clear();
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/channels/need-to-know/members`, { member: rita.email }, dana.apiKey)).status).toBeLessThan(300);
    expect(await r.next("chat.changed", 5000)).not.toBeNull();
    expect(chanUnread(await unread(rita), "need-to-know")).toBeDefined();

    await tick(700);
    r.clear();
    expect((await jsonRequest(app, "PATCH", `/nests/${nestId}/chat/settings`, { chat: false }, priya.apiKey)).status).toBe(200);
    expect(await r.next("chat.changed", 5000)).not.toBeNull();
    expect((await unread(rita)).nests.some((x: any) => x.nest_id === nestId)).toBe(false);
    await tick(700);
    r.clear();
    expect((await jsonRequest(app, "PATCH", `/nests/${nestId}/chat/settings`, { chat: true }, priya.apiKey)).status).toBe(200);
    expect(await r.next("chat.changed", 5000)).not.toBeNull();
    expect((await unread(rita)).nests.some((x: any) => x.nest_id === nestId)).toBe(true);
    await r.close();

    await resetAuthRateLimit();
    const zoe = await registerUser(app, "zoe@fernhill.test", "Zoe");
    const z = await listen(zoe);
    await z.next("hello");
    expect((await unread(zoe)).nests.some((x: any) => x.nest_id === nestId)).toBe(false);
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: zoe.email, permission: "read" }, priya.apiKey)).status).toBeLessThan(300);
    expect(await z.next("chat.changed", 5000)).not.toBeNull();
    expect((await unread(zoe)).nests.some((x: any) => x.nest_id === nestId)).toBe(true);
    await z.close();
  });

  it("#767 a member removed from the nest hears its live chat no more, at once (not after a cache)", async () => {
    await resetAuthRateLimit();
    const ula = await registerUser(app, "ula@fernhill.test", "Ula");
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: ula.email, permission: "read" }, priya.apiKey)).status).toBeLessThan(300);
    const u = await listen(ula);
    await u.next("hello");
    expect((await post("nodes/channels/general-live", "before", dana)).status).toBe(201);
    expect(await u.next("chat.event", 5000)).not.toBeNull(); // her "may hear" answer is now cached
    const rows = (await jsonRequest(app, "GET", `/nests/${nestId}/collaborators`, undefined, priya.apiKey)).data;
    const row = (rows.collaborators ?? rows).find((c: any) => c.email === ula.email);
    expect((await jsonRequest(app, "DELETE", `/nests/${nestId}/collaborators/${row.id}`, undefined, priya.apiKey)).status).toBeLessThan(300);
    u.clear();
    expect((await post("nodes/channels/general-live", "after", dana)).status).toBe(201);
    expect(await u.next("chat.event", 700)).toBeNull();
    await u.close();
  });

  it("FIX-6 a bulk approve is one burst: one signal at once, then at most one per 500 ms while it lasts (was two per document)", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 8; i++) {
      const id = await draft();
      expect((await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${id}/submit-review`, {}, dana.apiKey)).status).toBeLessThan(300);
      ids.push(id);
    }
    await tick(700);
    const d = await listen(dana);
    const p = await listen(priya);
    await d.next("hello");
    await p.next("hello");
    const started = Date.now();
    const bulk = await jsonRequest(app, "POST", `/nests/${nestId}/review-queue/bulk`, { nodeIds: ids, action: "approve" }, priya.apiKey);
    expect(bulk.status, JSON.stringify(bulk.data)).toBe(200);
    // The leading signal, one per window the burst spans, and the trailing one.
    const most = 2 + Math.floor((Date.now() - started) / 500);
    await tick(1200);
    const count = (l: Awaited<ReturnType<typeof listen>>) => l.clear().filter((f) => f.event === "work.changed").length;
    const [toDana, toPriya] = [count(d), count(p)];
    expect(toDana).toBeGreaterThanOrEqual(1);
    expect(toDana).toBeLessThanOrEqual(most);
    expect(toPriya).toBeLessThanOrEqual(most);
    // Eight documents were sixteen signals each before; a burst this short is far fewer.
    expect(most).toBeLessThan(8);
    await d.close();
    await p.close();
  });
});
