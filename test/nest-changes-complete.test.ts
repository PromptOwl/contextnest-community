/**
 * PO-2082: a client that asks GET /nests/:id/changes again with the `now` it
 * was given misses nothing (EX-1), and a read-only member is told which notes
 * are gone, without a word about notes they could never read (EX-2).
 *
 * `now` is a promise: everything not in this answer comes with since=<now>.
 * Repeating a change a client has already seen is harmless; losing one is not.
 *
 * Runs on SQLite, and on Postgres too when TEST_DATABASE_URL is set.
 */
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { jsonRequest, settleSeals } from "./helpers.js";
import { onEachDatabase, type Suite, type User } from "./client-trust-helpers.js";

const changes = async (s: Suite, nestId: string, since: string, who?: { apiKey: string }) => {
  const r = await jsonRequest(s.app, "GET", `/nests/${nestId}/changes?since=${encodeURIComponent(since)}`, undefined, who?.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBe(200);
  return r.data as { now: string; created: any[]; updated: any[]; deleted: any[] | null };
};
const ids = (rows: Array<{ id: string }> | null) => (rows ?? []).map((r) => r.id);
const changedIds = (a: { created: any[]; updated: any[] }) => [...ids(a.created), ...ids(a.updated)];
const longAgo = () => new Date(Date.now() - 3_600_000).toISOString();

/** Runs `work` once, right after the next listing has been read from the
 *  database: what a second client does while this answer is being put together. */
async function duringTheNextListing(s: Suite, work: () => Promise<unknown>) {
  const db: any = await s.db();
  const real = db.all.bind(db);
  let armed = true;
  const ran = { done: false };
  vi.spyOn(db, "all").mockImplementation(async (...a: any[]) => {
    const rows = await real(...a);
    if (armed && /\bfrontmatter_json\b/.test(a[0]) && /FROM\s+node_index\b/i.test(a[0])) {
      armed = false;
      await work();
      ran.done = true;
    }
    return rows;
  });
  return ran;
}

onEachDatabase("PO-2082 EX-1 nothing is lost between two calls to /changes", (s) => {
  let owner: User;
  let nestId: string;

  beforeAll(async () => {
    owner = await s.register("owner@gap.test");
    nestId = await s.nest(owner, "Gap");
    await s.note(owner, nestId, "First note");
  }, 120_000);

  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  /** One call with `work` landing during it, then the call a client makes next. */
  async function twoCalls(nest: string, work: () => Promise<unknown>) {
    const ran = await duringTheNextListing(s, work);
    const asked = Date.now();
    const first = await changes(s, nest, longAgo(), owner);
    expect(ran.done, "the write landed during the call").toBe(true);
    vi.restoreAllMocks();
    vi.useRealTimers();
    // `now` stays a recent moment: answering with an old one would make every
    // client download the nest again and again.
    expect(Date.parse(first.now)).toBeGreaterThan(asked - 60_000);
    return { first, next: await changes(s, nest, first.now, owner) };
  }

  it("EX-1 a note saved during the call is in the next answer", async () => {
    const { first, next } = await twoCalls(nestId, () => s.note(owner, nestId, "Saved meanwhile"));
    expect(changedIds(first)).not.toContain("nodes/saved-meanwhile");
    expect(changedIds(next)).toContain("nodes/saved-meanwhile");
  });

  it("EX-1 a note saved in the very millisecond of `now` is in the next answer", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    const { next } = await twoCalls(nestId, () => s.note(owner, nestId, "Same millisecond"));
    expect(changedIds(next)).toContain("nodes/same-millisecond");
  });

  it("EX-1 a slow save, stamped a second before the call and landing during it, is in the next answer", async () => {
    const { next } = await twoCalls(nestId, async () => {
      const real = Date.now();
      vi.useFakeTimers({ toFake: ["Date"], now: real - 1_000 });
      await s.note(owner, nestId, "Slow save");
      vi.useRealTimers();
    });
    expect(changedIds(next)).toContain("nodes/slow-save");
  });

  it("EX-1 a note deleted during the call is in the next answer's deleted", async () => {
    const id = await s.note(owner, nestId, "Deleted meanwhile");
    const { next } = await twoCalls(nestId, () => s.ok("DELETE", `/nests/${nestId}/nodes/${id}`, undefined, owner));
    expect(ids(next.deleted)).toContain(id);
  });

  it("EX-1 an approval given during the call is in the next answer", async () => {
    const governed = await s.nest(owner, "Gap under review");
    await s.ok("PATCH", `/nests/${governed}/settings`, { stewardship_enabled: true }, owner);
    const id = await s.note(owner, governed, "Under review");
    await s.ok("POST", `/nests/${governed}/nodes/${id}/submit-review`, {}, owner);
    // Everything the note itself carries is older than the calls below.
    await new Promise((r) => setTimeout(r, 2_100));
    const { next } = await twoCalls(governed, async () => {
      const db: any = await s.db();
      // The approval as the store writes it: to the second, by its own clock.
      const at = db.dialect === "postgres" ? "to_char(now() at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS')" : "datetime('now')";
      await db.run(
        `INSERT INTO approved_versions (nest_id, node_id, approved_version, approved_by, approved_at) VALUES (?, ?, 1, ?, ${at})`,
        [governed, id, owner.email],
      );
    });
    expect(changedIds(next)).toContain(id);
  });

  it("asks no more of the database than before (a client that syncs)", async () => {
    const since = new Date().toISOString();
    const n = await s.statements(() => changes(s, nestId, since, owner));
    expect(n).toBeLessThanOrEqual(CHANGES_STATEMENTS[s.driver]);
  });
});

/** Measured on development at c59d5c23, an owner's /changes with nothing new. */
const CHANGES_STATEMENTS = { sqlite: 28, postgres: 25 };

onEachDatabase("PO-2082 EX-2 a read-only member learns which notes are gone", (s) => {
  let owner: User;
  let reader: User;
  let outsider: User;

  beforeAll(async () => {
    owner = await s.register("owner@gone.test");
    reader = await s.register("reader@gone.test");
    outsider = await s.register("outsider@gone.test");
  }, 120_000);

  const remove = (nestId: string, id: string) => s.ok("DELETE", `/nests/${nestId}/nodes/${id}`, undefined, owner);
  const canOpen = async (nestId: string, id: string, who: User) =>
    (await jsonRequest(s.app, "GET", `/nests/${nestId}/nodes/${id}`, undefined, who.apiKey)).status === 200;

  it("EX-2 deleted lists the id of a note they could read, and when, but not who deleted it", async () => {
    const nestId = await s.nest(owner, "Shared");
    await s.member(owner, nestId, reader, "read");
    const id = await s.note(owner, nestId, "Old plan");
    const since = longAgo();
    expect(await canOpen(nestId, id, reader)).toBe(true);
    await remove(nestId, id);

    const got = await changes(s, nestId, since, reader);
    expect(ids(got.deleted)).toEqual([id]);
    expect(Date.parse(got.deleted![0].deleted_at)).toBeGreaterThan(Date.parse(since));
    // People's addresses are for writers, here as everywhere else.
    expect(got.deleted![0].deleted_by ?? null).toBeNull();
    expect(JSON.stringify(got.deleted)).not.toContain(owner.email);
    // The owner still sees who.
    expect((await changes(s, nestId, since, owner)).deleted![0].deleted_by).toBe(owner.email);
  });

  it("EX-2 a viewer added as a steward is told too", async () => {
    const nestId = await s.nest(owner, "Shared with a viewer");
    await s.ok("PATCH", `/nests/${nestId}/settings`, { stewardship_enabled: true, allow_self_approve: true }, owner);
    await s.ok("POST", `/nests/${nestId}/stewards`, { scope: "nest", users: [{ email: reader.email, role: "viewer" }] }, owner);
    const id = await s.note(owner, nestId, "Old page");
    expect(await canOpen(nestId, id, reader)).toBe(true);
    await remove(nestId, id);
    expect(ids((await changes(s, nestId, longAgo(), reader)).deleted)).toEqual([id]);
  });

  it("EX-2 a read-only key of someone who may write is told too, without who", async () => {
    const nestId = await s.nest(owner, "Synced by a key");
    const id = await s.note(owner, nestId, "Old draft");
    const key = await s.ok("POST", "/auth/keys", { label: "sync", nest_id: nestId, capability: "read" }, owner);
    await remove(nestId, id);
    const got = await changes(s, nestId, longAgo(), { apiKey: key.api_key });
    expect(ids(got.deleted)).toEqual([id]);
    expect(JSON.stringify(got.deleted)).not.toContain(owner.email);
  });

  it("EX-2 access: a draft they were never shown is not named, a published note is", async () => {
    const nestId = await s.nest(owner, "Under review");
    await s.member(owner, nestId, reader, "read");
    const page = await s.note(owner, nestId, "Published page");
    await s.ok("PATCH", `/nests/${nestId}/settings`, { stewardship_enabled: true }, owner);
    const draft = await s.note(owner, nestId, "Secret reorganisation");
    expect(await canOpen(nestId, page, reader)).toBe(true);
    expect(await canOpen(nestId, draft, reader)).toBe(false);
    await remove(nestId, page);
    await remove(nestId, draft);

    const got = await changes(s, nestId, longAgo(), reader);
    expect(ids(got.deleted)).toEqual([page]);
    expect(JSON.stringify(got)).not.toContain(draft);
    expect(ids((await changes(s, nestId, longAgo(), owner)).deleted).sort()).toEqual([page, draft].sort());
  });

  it("EX-2 access: a pending draft proposed from chat and a Memory rule are not named", async () => {
    const nestId = await s.nest(owner, "Hidden notes");
    await s.member(owner, nestId, reader, "read");
    const plain = await s.note(owner, nestId, "Plain note");
    const proposed = await s.note(owner, nestId, "Proposed from chat");
    const rule = await s.note(owner, nestId, "Forget old leads", { type: "agent", folder: "agents/memory" });
    const db = await s.db();
    const p = randomUUID();
    await db.run(
      "INSERT INTO surface_proposals (id, window_id, binding_id, nest_id, card_kind, state, expires_at) VALUES (?, 'w1', 'b1', ?, 'single', 'posted', '2999-01-01')",
      [p, nestId],
    );
    await db.run(
      "INSERT INTO surface_proposal_items (id, proposal_id, nest_id, node_id, item_kind, op, target_folder, state) VALUES (?, ?, ?, ?, 'document', 'new', '', 'pending')",
      [randomUUID(), p, nestId, proposed],
    );
    for (const hidden of [proposed, rule]) expect(await canOpen(nestId, hidden, reader), hidden).toBe(false);
    for (const id of [plain, proposed, rule]) await remove(nestId, id);
    expect(ids((await changes(s, nestId, longAgo(), reader)).deleted)).toEqual([plain]);
  });

  it("EX-2 access: notes deleted before they joined are not named, one deleted right after is", async () => {
    const nestId = await s.nest(owner, "Joined late");
    const before = await s.note(owner, nestId, "Before you came");
    const after = await s.note(owner, nestId, "While you were here");
    // Same second on purpose: join times are kept to the second.
    await remove(nestId, before);
    await s.member(owner, nestId, reader, "read");
    await remove(nestId, after);
    expect(ids((await changes(s, nestId, longAgo(), reader)).deleted)).toEqual([after]);
  });

  it("EX-2 access: a deletion kept without who could read it answers null, never a name and never an empty list", async () => {
    const nestId = await s.nest(owner, "Older server");
    await s.member(owner, nestId, reader, "read");
    // A tombstone as the server wrote it before this change.
    await (await s.db()).run("INSERT INTO node_deletions (nest_id, node_id, deleted_by, deleted_at) VALUES (?, ?, ?, ?)", [
      nestId,
      "nodes/long-gone",
      owner.email,
      new Date().toISOString(),
    ]);
    const got = await changes(s, nestId, longAgo(), reader);
    // null means what it means today: "I can't say, compare the ids yourself".
    expect(got.deleted).toBeNull();
    expect(JSON.stringify(got)).not.toContain("long-gone");
    expect(ids((await changes(s, nestId, longAgo(), owner)).deleted)).toEqual(["nodes/long-gone"]);
  });

  it("EX-2 access: someone who only visits a public nest still gets null", async () => {
    const nestId = await s.nest(owner, "Open to all");
    const id = await s.note(owner, nestId, "Was public");
    await s.ok("PATCH", `/nests/${nestId}/visibility`, { visibility: "public", acknowledge_public: true }, owner);
    await remove(nestId, id);
    for (const who of [outsider, undefined]) {
      const got = await changes(s, nestId, longAgo(), who);
      expect(got.deleted).toBeNull();
      expect(JSON.stringify(got)).not.toContain(id);
    }
  });

  it("EX-2 access: someone given one note is never told about the others", async () => {
    const nestId = await s.nest(owner, "One note shared");
    const theirs = await s.note(owner, nestId, "Yours to read");
    const other = await s.note(owner, nestId, "Not yours");
    await s.ok("POST", `/nests/${nestId}/grants`, { target_type: "document", target: theirs, email: outsider.email, role: "read" }, owner);
    await remove(nestId, other);
    const r = await jsonRequest(s.app, "GET", `/nests/${nestId}/changes?since=${encodeURIComponent(longAgo())}`, undefined, outsider.apiKey);
    expect(JSON.stringify(r.data)).not.toContain(other);
  });

  it("deleting a note doesn't cost more for every reader the nest has", async () => {
    const cost = async (nestId: string) => {
      const made: string[] = [];
      for (let i = 0; i < 4; i++) made.push(await s.note(owner, nestId, `Throwaway ${i}`));
      await settleSeals();
      return s.statements(async () => {
        await remove(nestId, made.pop()!);
        await settleSeals();
      });
    };
    const one = await s.nest(owner, "One reader");
    await s.member(owner, one, reader, "read");
    const many = await s.nest(owner, "Nine readers");
    await s.member(owner, many, reader, "read");
    for (let i = 0; i < 8; i++) await s.member(owner, many, await s.register(`reader${i}@gone.test`), "read");
    expect(await cost(many)).toBeLessThan((await cost(one)) + 8);
  });
});
