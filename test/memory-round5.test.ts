/**
 * Memory, round 5: the Rollup C independent review (s19-rollup-c-review).
 * - F1: a superadmin cannot ask their way into a sealed personal nest or a
 *   channel's own nest, and the 403 never names such a nest or its owner.
 * - F2: a scheduled slot never runs twice; the rule is re-read under its lock.
 * - F3.2: answering an ask to restore marks every manager's inbox row read.
 * - F4: one My Work item per Memory notice (EX-1.28); an informational one closes when read.
 * - F5: a superadmin who is a read member has exactly a reader's rights in Memory.
 * - F6: a superadmin's key cannot file an ask (access table 7.2).
 * - F7: the generic access-request route, superadmin outside the nest.
 * - F8: asking to restore the same note twice is one ask.
 */
import { describe, it, expect, afterEach } from "vitest";
import { useWorld, memory, memoryPath, req, session, seed, tick, model, digestsOf, linesOf, decide, addNote, askRestore, restore, isArchived, expectError, NOW, type World } from "./memory/fixture.js";
import { jsonRequest } from "./helpers.js";
import { getDb } from "../src/db/client.js";
import { listRules, saveRule } from "../src/memory/store.js";

const OLD = "2026-05-01T09:00:00.000Z";
const workItems = (data: any): any[] => data?.items ?? [];

afterEach(() => model.reset());

async function newNest(w: World, name: string, owner = w.p.priya): Promise<string> {
  const r = await jsonRequest(w.app, "POST", "/nests", { name }, owner.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  return r.data.nest.id as string;
}
const asksFor = async (nestId: string) => (await getDb().all("SELECT * FROM access_requests WHERE nest_id = ?", [nestId])) as any[];

describe("F1 — no asks into a sealed personal nest or a channel's own nest", () => {
  const W = useWorld({ noHistory: true });

  it("a sealed personal (DM) nest: Sam's Memory read is 404 with no name or owner, his ask is 404, and no request is filed", async () => {
    const w = W();
    const nest = await newNest(w, "Priya DM Sealed");
    await getDb().run("INSERT INTO surface_personal_nests (install_id, community_user_id, nest_id, sealed, created_at) VALUES (?, ?, ?, 1, ?)", ["inst-r5", w.p.priya.userId, nest, new Date().toISOString()]);
    const read = await req(w, { cookie: w.p.sam.cookie }, "GET", memoryPath(nest));
    expectError(read, 404, "not_found");
    expect(read.text).not.toContain("Priya DM Sealed");
    expect(read.text).not.toContain("Priya Shah");
    const ask = await req(w, { cookie: w.p.sam.cookie }, "POST", memoryPath(nest, "/ask-access"), {});
    expectError(ask, 404, "not_found");
    expect(ask.text).not.toContain("Priya");
    expect(await asksFor(nest)).toHaveLength(0);
  });

  it("an unsealed personal nest: the same 404, nothing filed", async () => {
    const w = W();
    const nest = await newNest(w, "Priya DM Open");
    await getDb().run("INSERT INTO surface_personal_nests (install_id, community_user_id, nest_id, sealed, created_at) VALUES (?, ?, ?, 0, ?)", ["inst-r5b", w.p.priya.userId, nest, new Date().toISOString()]);
    const read = await req(w, { cookie: w.p.sam.cookie }, "GET", memoryPath(nest));
    expect(read.text).not.toContain("Priya DM Open");
    const ask = await req(w, { cookie: w.p.sam.cookie }, "POST", memoryPath(nest, "/ask-access"), {});
    expectError(ask, 404, "not_found");
    expect(await asksFor(nest)).toHaveLength(0);
  });

  it("a channel's own nest (container nest): Sam's ask is 404 and nothing is filed", async () => {
    const w = W();
    const nest = await newNest(w, "Leads channel nest");
    await getDb().exec(`CREATE TABLE IF NOT EXISTS container_nests (
      nest_id TEXT PRIMARY KEY, parent_nest_id TEXT NOT NULL, container_id TEXT NOT NULL, kind TEXT NOT NULL,
      created_by TEXT NOT NULL, created_at TEXT NOT NULL, sync_pending INTEGER NOT NULL DEFAULT 0, sync_error TEXT, synced_at TEXT,
      UNIQUE (parent_nest_id, container_id))`);
    await getDb().run("INSERT INTO container_nests (nest_id, parent_nest_id, container_id, kind, created_by, created_at) VALUES (?, ?, ?, 'channel', ?, ?)", [nest, w.fin, "nodes/channels/leads", w.p.priya.userId, new Date().toISOString()]);
    const read = await req(w, { cookie: w.p.sam.cookie }, "GET", memoryPath(nest));
    expect(read.text).not.toContain("Leads channel nest");
    expectError(await req(w, { cookie: w.p.sam.cookie }, "POST", memoryPath(nest, "/ask-access"), {}), 404, "not_found");
    expect(await asksFor(nest)).toHaveLength(0);
  });

  it("createAccessRequest with knowsNest on a sealed nest throws not found (every server-side caller shares the guard)", async () => {
    const w = W();
    const nest = await newNest(w, "Priya DM Direct");
    await getDb().run("INSERT INTO surface_personal_nests (install_id, community_user_id, nest_id, sealed, created_at) VALUES (?, ?, ?, 1, ?)", ["inst-r5c", w.p.priya.userId, nest, new Date().toISOString()]);
    const { createAccessRequest } = await import("../src/governance/access-request-service.js");
    await expect(createAccessRequest({ nestId: nest, requesterId: w.p.sam.userId, requesterEmail: w.p.sam.email, targetType: "nest", level: "read", knowsNest: true })).rejects.toThrow(/not found/i);
    expect(await asksFor(nest)).toHaveLength(0);
  });

  it("an ordinary nest still works: Sam's signed-in ask files one request for its owner", async () => {
    const w = W();
    const nest = await newNest(w, "Priya Ordinary");
    const ask = await req(w, { cookie: w.p.sam.cookie }, "POST", memoryPath(nest, "/ask-access"), {});
    expect(ask.status, ask.text).toBe(200);
    expect(ask.data.owner_name).toBe("Priya Shah");
    expect(await asksFor(nest)).toHaveLength(1);
  });
});

describe("F6 / F7 — who files an ask", () => {
  const W = useWorld({ noHistory: true });

  it("F6 Sam's API key gets 403 session_only from ask-access, and nothing is filed", async () => {
    const w = W();
    const nest = await newNest(w, "Priya Keyed");
    expectError(await req(w, w.p.sam, "POST", memoryPath(nest, "/ask-access"), {}), 403, "session_only");
    expect(await asksFor(nest)).toHaveLength(0);
  });

  it("F7 the generic route: Sam (superadmin, not a member) files a nest read request; on a sealed nest he gets 404 and nothing is filed", async () => {
    const w = W();
    const nest = await newNest(w, "Priya Generic");
    const r = await jsonRequest(w.app, "POST", `/nests/${nest}/access-requests`, { target_type: "nest", level: "read" }, w.p.sam.apiKey);
    expect([200, 201], JSON.stringify(r.data)).toContain(r.status);
    expect(await asksFor(nest)).toHaveLength(1);
    const sealed = await newNest(w, "Priya Generic Sealed");
    await getDb().run("INSERT INTO surface_personal_nests (install_id, community_user_id, nest_id, sealed, created_at) VALUES (?, ?, ?, 1, ?)", ["inst-r5d", w.p.priya.userId, sealed, new Date().toISOString()]);
    const s = await jsonRequest(w.app, "POST", `/nests/${sealed}/access-requests`, { target_type: "nest", level: "read" }, w.p.sam.apiKey);
    expect(s.status, JSON.stringify(s.data)).toBe(404);
    expect(await asksFor(sealed)).toHaveLength(0);
  });
});

describe("F5 — a superadmin who is a read member is a reader in Memory", () => {
  const W = useWorld({ noHistory: true });

  it("Sam added to Northwind Ops as read: GET /memory is 404 like Rita, and he cannot set the budget or remove a rule", async () => {
    const w = W();
    const add = await jsonRequest(w.app, "POST", `/nests/${w.nw}/collaborators`, { email: w.p.sam.email, permission: "read" }, w.p.dana.apiKey);
    expect(add.status, JSON.stringify(add.data)).toBeLessThan(300);
    const rita = await memory(w, w.p.rita);
    expectError(rita, 404, "not_found");
    for (const who of [w.p.sam, { cookie: w.p.sam.cookie }]) {
      const r = await memory(w, who);
      expect(r.status, r.text).toBe(rita.status);
      expect(r.data.error).toBe(rita.data.error);
      expect(r.text).not.toContain("Superseded pricing notes");
      expect((await req(w, who, "PATCH", memoryPath(w.nw, "/settings"), { weekly_review_budget: 40 })).status).toBe(404);
      expect((await req(w, who, "POST", memoryPath(w.nw, `/rules/${w.rules.F4}/remove`))).status).toBe(404);
    }
  });
});

describe("F2 — a scheduled slot never runs twice", () => {
  const W = useWorld({ noHistory: true });

  it("a slot another tick already ran: runRule re-reads under the lock and refuses with slot_already_run, no model call, no new run", async () => {
    const w = W();
    const rule = (await listRules(w.nw)).find((r) => r.id === w.rules.F1)!;
    const slot = "2026-12-16T06:00:00.000Z";
    rule.state.lastSlot = slot;
    await saveRule(rule);
    const runsBefore = ((await getDb().all("SELECT id FROM memory_events WHERE rule_id = ? AND kind = 'run'", [rule.id])) as any[]).length;
    const { runRule } = await import("../src/memory/runner.js");
    await expect(runRule(w.nw, rule.id, null, slot)).rejects.toMatchObject({ code: "slot_already_run" });
    await expect(runRule(w.nw, rule.id, null, "2026-12-15T06:00:00.000Z")).rejects.toMatchObject({ code: "slot_already_run" });
    expect(model.calls).toBe(0);
    const runsAfter = ((await getDb().all("SELECT id FROM memory_events WHERE rule_id = ? AND kind = 'run'", [rule.id])) as any[]).length;
    expect(runsAfter).toBe(runsBefore);
    // The lock was released: a run now still works.
    const { takeRunLock, releaseRunLock } = await import("../src/memory/store.js");
    expect(await takeRunLock(rule.id, NOW)).toBe(true);
    await releaseRunLock(rule.id);
  });

  it("two ticks at the same time: each due rule runs at most once for the slot", async () => {
    const w = W();
    const at = "2026-12-23T06:30:00.000Z";
    const [a, b] = await Promise.all([tick(at), tick(at)]);
    const ran = [...a, ...b].filter((x: any) => x.run_id);
    const ids = ran.map((x: any) => x.rule_id);
    expect(new Set(ids).size).toBe(ids.length);
    // And a third tick for the same time runs nothing again.
    const c = await tick(at);
    expect(c.filter((x: any) => x.run_id)).toEqual([]);
  });
});

describe("F4 — one My Work item per Memory notice (EX-1.28)", () => {
  const W = useWorld();

  it("F3 paused itself: Dana and Chris each have one Memory item and no memory_notice row in the notifications list; Dana reads it and it closes for her only", async () => {
    const w = W();
    await seed(w, { open_digests: [{ rule: w.rules.F3, reviewer: "priya", filed_at: "2026-12-08T06:10:00.000Z", lines: [{ node_id: "nodes/meetings/vendor-call", verdict: "retire", reason: "Nothing open." }] }] });
    await tick(NOW);
    const paused = (i: any) => JSON.stringify(i).includes("paused itself");
    let danaItem: any;
    for (const who of [w.p.dana, w.p.chris]) {
      const work = await session(w, who, "GET", "/me/work");
      expect(work.status).toBe(200);
      const items = workItems(work.data).filter(paused);
      expect(items.length, who.name).toBe(1);
      expect(items[0].informational).toBe(true);
      expect(items[0].notification_id).toBeTruthy();
      const notes = (work.data.notifications ?? []) as any[];
      expect(notes.filter((n) => n.kind === "memory_notice")).toEqual([]);
      if (who === w.p.dana) danaItem = items[0];
    }
    // The inbox row still exists (unread) for the email digest.
    const row = (await getDb().get("SELECT read_at FROM notifications WHERE id = ?", [danaItem.notification_id])) as any;
    expect(row).toBeTruthy();
    expect(row.read_at).toBeNull();
    const read = await session(w, w.p.dana, "POST", "/me/notifications/read", { ids: [danaItem.notification_id] });
    expect(read.status, read.text).toBe(200);
    expect(workItems((await session(w, w.p.dana, "GET", "/me/work")).data).filter(paused)).toHaveLength(0);
    expect(workItems((await session(w, w.p.chris, "GET", "/me/work")).data).filter(paused)).toHaveLength(1);
  });
});

describe("F3.2 / F8 — asking to restore", () => {
  const W = useWorld({ noHistory: true });

  async function retiredNote(w: World, title: string) {
    const n = await addNote(w, { folder: "/ops", title, at: OLD });
    await seed(w, { open_digests: [{ rule: w.rules.F1, reviewer: "dana", filed_at: "2026-12-16T09:00:00.000Z", lines: [{ node_id: n.id, verdict: "retire", reason: "Superseded." }] }] });
    const d = (await digestsOf(w, w.p.dana)).find((x) => JSON.stringify(x).includes(n.id));
    expect((await decide(w, w.p.dana, d.id, linesOf(d).map((l: any) => l.id))).status).toBe(200);
    expect(await isArchived(w, n.id)).toBe(true);
    return n.id;
  }
  const noticeRows = async (w: World, email: string) =>
    (await getDb().all("SELECT id, read_at, email_state FROM notifications WHERE nest_id = ? AND LOWER(user_email) = LOWER(?) AND kind = 'memory_notice'", [w.nw, email])) as any[];

  it("F8 Tom asks twice for the same note: one ask (same request id), one notice each for Dana and Chris", async () => {
    const w = W();
    const x = await retiredNote(w, "Ops memo asked twice");
    const a = await askRestore(w, w.p.tom, x);
    const b = await askRestore(w, w.p.tom, x);
    expect(a.status, a.text).toBe(200);
    expect(b.data.request_id).toBe(a.data.request_id);
    for (const who of [w.p.dana, w.p.chris]) {
      const items = workItems((await session(w, who, "GET", "/me/work")).data).filter((i) => i.kind === "ask_restore" && i.node_id === x);
      expect(items, who.name).toHaveLength(1);
    }
  });

  it("F3.2 Tom asks; Dana restores: Dana's and Chris's notices are read (so never emailed) and their My Work items close", async () => {
    const w = W();
    const x = await retiredNote(w, "Ops memo to restore");
    const seen = new Set([...(await noticeRows(w, w.p.dana.email)), ...(await noticeRows(w, w.p.chris.email))].map((r) => r.id));
    expect((await askRestore(w, w.p.tom, x)).status).toBe(200);
    const danaRows = (await noticeRows(w, w.p.dana.email)).filter((r) => !seen.has(r.id));
    const chrisRows = (await noticeRows(w, w.p.chris.email)).filter((r) => !seen.has(r.id));
    expect(danaRows).toHaveLength(1);
    expect(chrisRows).toHaveLength(1);
    expect(danaRows[0].read_at).toBeNull();
    expect((await restore(w, w.p.dana, x)).status).toBe(200);
    for (const r of [...danaRows, ...chrisRows]) {
      const now = (await getDb().get("SELECT read_at FROM notifications WHERE id = ?", [r.id])) as any;
      expect(now.read_at, r.id).toBeTruthy();
    }
    for (const who of [w.p.dana, w.p.chris]) {
      expect(workItems((await session(w, who, "GET", "/me/work")).data).filter((i) => i.kind === "ask_restore" && i.node_id === x)).toHaveLength(0);
    }
  });
});
