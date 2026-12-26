/**
 * PO-2082: a client that asks GET /nests/:id/changes again with the `now` it
 * was given misses nothing (EX-1), and someone who may only read is always told
 * "I can't say which notes are gone, compare the ids yourself" (EX-2).
 *
 * `now` is a promise: everything not in this answer comes with since=<now>.
 * Repeating a change a client has already seen is harmless; losing one is not.
 *
 * Runs on SQLite, and on Postgres too when TEST_DATABASE_URL is set.
 */
import { afterEach, beforeAll, expect, it, vi } from "vitest";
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

/**
 * `deleted: null` is the only true answer for someone who may only read: a note
 * can leave their view by a delete, a move, an archive or lost access, and only
 * a delete leaves a record. A list, even an empty one, would tell a synced copy
 * that it holds nothing it should drop. The listing's ETag makes comparing
 * cheap, so it has to change each time.
 */
onEachDatabase("PO-2082 EX-2 a read-only synced copy knows that it has to compare", (s) => {
  let owner: User;
  let reader: User;
  let outsider: User;

  beforeAll(async () => {
    owner = await s.register("owner@gone.test");
    reader = await s.register("reader@gone.test");
    outsider = await s.register("outsider@gone.test");
  }, 120_000);

  const remove = (nestId: string, id: string) => s.ok("DELETE", `/nests/${nestId}/nodes/${id}`, undefined, owner);
  const listing = async (nestId: string, who?: { apiKey: string }, tag?: string) => {
    const res: Response = await s.app.request(`/nests/${nestId}/nodes`, {
      headers: { ...(who ? { Authorization: `Bearer ${who.apiKey}` } : {}), ...(tag ? { "If-None-Match": tag } : {}) },
    });
    return { status: res.status, etag: res.headers.get("etag"), ids: res.status === 200 ? ids((await res.json()).nodes) : null };
  };

  /** Each takes the note out of what a read-only person is shown. */
  const leaves: Array<[string, (nestId: string, id: string) => Promise<unknown>]> = [
    ["a delete", remove],
    ["a move", (n, id) => s.ok("POST", `/nests/${n}/nodes/${id}/move`, { folder: "elsewhere" }, owner)],
    ["an archive", (n, id) => s.ok("POST", `/nests/${n}/nodes/${id}/archive`, {}, owner)],
    [
      "a loss of access",
      async (n, id) => {
        // Its approval is taken back, so it is a draft that only writers see.
        const db = await s.db();
        await db.run("DELETE FROM approved_versions WHERE nest_id = ? AND node_id = ?", [n, id]);
        await db.run("UPDATE node_versions SET status = 'rejected' WHERE nest_id = ? AND node_id = ?", [n, id]);
      },
    ],
  ];
  it.each(leaves)("EX-2 %s: deleted is null, never a list, and the listing's ETag changes", async (what, leave) => {
    const nestId = await s.nest(owner, `Synced past ${what}`);
    await s.member(owner, nestId, reader, "read");
    const stays = await s.note(owner, nestId, "Stays");
    const goes = await s.note(owner, nestId, "Goes");
    await s.ok("PATCH", `/nests/${nestId}/settings`, { stewardship_enabled: true }, owner);
    await s.ok("PATCH", `/nests/${nestId}/visibility`, { visibility: "public", acknowledge_public: true }, owner);
    const key = await s.ok("POST", "/auth/keys", { label: `sync past ${what}`, nest_id: nestId, capability: "read" }, reader);
    await settleSeals();

    const people: Array<[string, { apiKey: string } | undefined]> = [
      ["a read-only member", reader],
      ["a read-only key", { apiKey: key.api_key }],
      ["a signed-in visitor", outsider],
      ["a visitor", undefined],
    ];
    const since = longAgo();
    const before = new Map<string, string | null>();
    for (const [name, who] of people) {
      const had = await listing(nestId, who);
      expect(had.ids?.sort(), name).toEqual([goes, stays].sort());
      before.set(name, had.etag);
    }

    await leave(nestId, goes);
    await settleSeals();

    for (const [name, who] of people) {
      const got = await changes(s, nestId, since, who);
      expect(got.deleted, name).toBeNull();
      expect(ids([...got.created, ...got.updated]), name).not.toContain(goes);
      const old = before.get(name);
      expect(String(old), `${name}: the listing carries an ETag`).toMatch(/^(W\/)?"[^"]+"$/);
      const now = await listing(nestId, who, old!);
      expect(now.status, `${name}: the old tag is stale`).toBe(200);
      expect(now.etag, name).not.toBe(old);
      expect(now.ids, name).toContain(stays);
      expect(now.ids, name).not.toContain(goes);
    }
  });

  it("EX-2 deleted is null when nothing is gone too, so null itself gives nothing away", async () => {
    const nestId = await s.nest(owner, "Nothing gone");
    await s.member(owner, nestId, reader, "read");
    await s.note(owner, nestId, "Stays");
    expect((await changes(s, nestId, longAgo(), reader)).deleted).toBeNull();
  });

  it("EX-2 a read-only key of someone who may write gets null too, and the writer still gets the list", async () => {
    const nestId = await s.nest(owner, "Synced by the owner's key");
    const id = await s.note(owner, nestId, "Old draft");
    const key = await s.ok("POST", "/auth/keys", { label: "sync", nest_id: nestId, capability: "read" }, owner);
    await remove(nestId, id);
    const got = await changes(s, nestId, longAgo(), { apiKey: key.api_key });
    expect(got.deleted).toBeNull();
    expect(JSON.stringify(got)).not.toContain(id);
    const full = (await changes(s, nestId, longAgo(), owner)).deleted!;
    expect(full).toEqual([{ id, deleted_by: owner.email, deleted_at: expect.any(String) }]);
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
});
