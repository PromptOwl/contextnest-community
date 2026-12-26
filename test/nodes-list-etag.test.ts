/**
 * PO-2082 EX-3: GET /nests/:id/nodes sends an ETag, and answers 304 with no
 * body to a client that already has this listing.
 *
 * The tag stands for what THIS person may see: it changes whenever their
 * listing does, for whatever reason (an approval, a share, someone removed),
 * and one person's tag is never good for another person's listing.
 *
 * Runs on SQLite, and on Postgres too when TEST_DATABASE_URL is set.
 */
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { settleSeals } from "./helpers.js";
import { onEachDatabase, type User } from "./client-trust-helpers.js";

/** Measured on development at c59d5c23: an owner's listing of three notes. */
const LISTING_STATEMENTS = { sqlite: 26, postgres: 23 };

onEachDatabase("PO-2082 EX-3 the node listing has an ETag", (s) => {
  let owner: User;
  let anna: User;
  let ben: User;
  let nestId: string;
  let first: string;

  const list = async (who: User | undefined, tag?: string | null, nest = nestId, query = "") => {
    const res: Response = await s.app.request(`/nests/${nest}/nodes${query}`, {
      headers: { ...(who ? { Authorization: `Bearer ${who.apiKey}` } : {}), ...(tag ? { "If-None-Match": tag } : {}) },
    });
    const text = await res.text();
    return { status: res.status, etag: res.headers.get("etag"), cache: res.headers.get("cache-control"), text };
  };
  const idsOf = (r: { text: string }) => JSON.parse(r.text).nodes.map((n: any) => n.id).sort();
  /** The listing and its tag; there must be one. */
  const tagged = async (who: User | undefined, nest = nestId) => {
    const r = await list(who, null, nest);
    expect(r.status).toBe(200);
    expect(String(r.etag), "the listing carries an ETag").toMatch(/^(W\/)?"[^"]+"$/);
    return { ...r, etag: r.etag! };
  };

  beforeAll(async () => {
    owner = await s.register("owner@etag.test");
    anna = await s.register("anna@etag.test");
    ben = await s.register("ben@etag.test");
    nestId = await s.nest(owner, "Tagged");
    first = await s.note(owner, nestId, "One");
    await s.note(owner, nestId, "Two");
    await s.note(owner, nestId, "Three");
    await settleSeals();
  }, 120_000);

  afterEach(() => vi.useRealTimers());

  it("EX-3 an unchanged listing asked for with its ETag is a 304 with no body", async () => {
    const got = await tagged(owner);
    const again = await list(owner, got.etag);
    expect(again.status).toBe(304);
    expect(again.text).toBe("");
    expect(again.etag).toBe(got.etag);
  });

  it("EX-3 the tag is found in a list of tags, and with or without the weak mark", async () => {
    const { etag } = await tagged(owner);
    const bare = etag.replace(/^W\//, "");
    for (const sent of [`"something-else", ${etag}`, bare, `W/${bare}`]) {
      expect((await list(owner, sent)).status, sent).toBe(304);
    }
    expect((await list(owner, '"something-else"')).status).toBe(200);
  });

  it("EX-3 no shared cache may keep the listing", async () => {
    expect((await tagged(owner)).cache ?? "").toMatch(/\bprivate\b|\bno-store\b/);
  });

  it("EX-3 an edit, a new note and a deleted note each make the old tag stale", async () => {
    const steps: Array<[string, () => Promise<unknown>]> = [
      ["an edit", () => s.ok("PATCH", `/nests/${nestId}/nodes/${first}`, { append: "\nMore." }, owner)],
      ["a new note", () => s.note(owner, nestId, "Four")],
      ["a deleted note", () => s.ok("DELETE", `/nests/${nestId}/nodes/nodes/two`, undefined, owner)],
    ];
    for (const [what, change] of steps) {
      const { etag } = await tagged(owner);
      await change();
      const after = await list(owner, etag);
      expect(after.status, what).toBe(200);
      expect(after.etag, what).not.toBe(etag);
    }
  });

  it("EX-3 an approval makes the old tag stale, though no note was edited", async () => {
    const governed = await s.nest(owner, "Tagged under review");
    await s.ok("PATCH", `/nests/${governed}/settings`, { stewardship_enabled: true }, owner);
    await s.member(owner, governed, ben, "write");
    const id = (await s.ok("POST", `/nests/${governed}/nodes`, { title: "Proposal", content: "# Proposal" }, ben)).node.id;
    await s.ok("POST", `/nests/${governed}/nodes/${id}/submit-review`, {}, ben);
    await settleSeals();
    const before = await tagged(owner, governed);
    await s.ok("POST", `/nests/${governed}/nodes/${id}/approve`, { note: "ok" }, owner);
    await settleSeals();
    const after = await list(owner, before.etag, governed);
    expect(after.status).toBe(200);
    expect(JSON.parse(after.text).nodes[0].status).not.toBe(JSON.parse(before.text).nodes[0].status);
  });

  it("EX-3 access: two people who see different notes have different tags, and one's tag is no good to the other", async () => {
    // Same number of notes, same time of change: only what they may see differs.
    const shared = await s.nest(owner, "Two guests");
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    const forAnna = await s.note(owner, shared, "For Anna");
    const forBen = await s.note(owner, shared, "For Ben");
    vi.useRealTimers();
    const share = (target: string, who: User) =>
      s.ok("POST", `/nests/${shared}/grants`, { target_type: "document", target, email: who.email, role: "read" }, owner);
    await share(forAnna, anna);
    await share(forBen, ben);
    await settleSeals();

    const annas = await tagged(anna, shared);
    const bens = await tagged(ben, shared);
    expect(idsOf(annas)).toEqual([forAnna]);
    expect(idsOf(bens)).toEqual([forBen]);
    expect(annas.etag).not.toBe(bens.etag);
    const crossed = await list(ben, annas.etag, shared);
    expect(crossed.status).toBe(200);
    expect(idsOf(crossed)).toEqual([forBen]);
  });

  it("EX-3 access: when what a person may see changes, their old tag is stale; when they may see nothing, it opens nothing", async () => {
    const shared = await s.nest(owner, "One guest");
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    const a = await s.note(owner, shared, "Note A");
    const b = await s.note(owner, shared, "Note B");
    vi.useRealTimers();
    const share = async (target: string) => {
      const r = await s.ok("POST", `/nests/${shared}/grants`, { target_type: "document", target, email: anna.email, role: "read" }, owner);
      return (r.grant ?? r).id as string;
    };
    const drop = (id: string) => s.ok("DELETE", `/nests/${shared}/grants/${id}`, undefined, owner);
    const toA = await share(a);
    await settleSeals();
    const before = await tagged(anna, shared);
    expect(idsOf(before)).toEqual([a]);

    const toB = await share(b);
    await drop(toA);
    const after = await list(anna, before.etag, shared);
    expect(after.status).toBe(200);
    expect(idsOf(after)).toEqual([b]);

    await drop(toB);
    const gone = await list(anna, after.etag, shared);
    expect([401, 403, 404]).toContain(gone.status);
  });

  it("asks no more of the database than before (a client that sends no tag)", async () => {
    const plain = await s.nest(owner, "Counted");
    for (const t of ["A", "B", "C"]) await s.note(owner, plain, t);
    await settleSeals();
    expect(await s.statements(() => list(owner, null, plain))).toBeLessThanOrEqual(LISTING_STATEMENTS[s.driver]);
  });
});

const APP = "https://canvas.example";

onEachDatabase(
  "PO-2082 EX-3 an app on its own origin",
  (s) => {
    it("EX-3 a signed-in app's browser may send If-None-Match", async () => {
      const registered = await s.app.request("/oauth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ client_name: "Canvas", redirect_uris: [`${APP}/callback`] }),
      });
      expect(registered.status).toBe(201);
      const preflight = await s.app.request("/nests/some-nest/nodes", {
        method: "OPTIONS",
        headers: { Origin: APP, "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "authorization,if-none-match" },
      });
      expect(preflight.headers.get("access-control-allow-origin")).toBe(APP);
      expect((preflight.headers.get("access-control-allow-headers") ?? "").toLowerCase()).toContain("if-none-match");
    });
  },
  { env: { MCP_OAUTH_ENABLED: "true", PUBLIC_BASE_URL: "https://nest.example.com" } },
);
