/**
 * PO-2025 on Postgres: document counts, the per-request access memo and the
 * session last-seen throttle, proven on the second dialect.
 *
 * GATED: runs only when TEST_DATABASE_URL points at a reachable PostgreSQL
 * (the CI "Unit tests (Postgres)" job). The app runs in its own schema through
 * the TEST_SUITE_PG_URL switch in helpers.ts; without the variable it skips.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit, settleSeals } from "./helpers.js";

const PG_URL = process.env.TEST_DATABASE_URL;
const d = PG_URL ? describe : describe.skip;

type User = Awaited<ReturnType<typeof registerUser>>;

const ACCESS_SQL = "n.shared_teams AS shared_teams";
const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: User;
let mate: User;
let mainNest: string;
let otherNest: string;
let emptyNest: string;

const db = async () => (await import("../src/db/client.js")).getDb();

async function register(email: string, name?: string) {
  await resetAuthRateLimit();
  return registerUser(app, email, name);
}

/** The per-version count GET /nests ran before PO-2025: the oracle, kept as a literal. */
async function oracle(): Promise<Map<string, { count: number; lastActivity: string | null }>> {
  const rows = (await (await db()).all(
    `SELECT v.nest_id AS nest_id,
            COUNT(DISTINCT CASE
              WHEN right(v.node_id, 13) <> ?
               AND (v.node_id NOT LIKE 'nodes/conversations/%'
                AND NOT (v.node_id LIKE 'nodes/channels/%' AND v.node_id NOT LIKE 'nodes/channels/%/%'
                  AND EXISTS (SELECT 1 FROM node_tag_index ct
                               WHERE ct.nest_id = v.nest_id AND ct.node_id = v.node_id AND ct.tag_name = 'channel')))
               AND NOT EXISTS (SELECT 1 FROM node_index arc
                 WHERE arc.nest_id = v.nest_id AND arc.node_id = v.node_id AND arc.frontmatter_json LIKE '%"archived":{%')
              THEN v.node_id END) AS c,
            MAX(v.created_at) AS last_activity
       FROM node_versions v GROUP BY v.nest_id`,
    ["--annotations"],
  )) as Array<{ nest_id: string; c: number | string; last_activity: string | null }>;
  return new Map(rows.map((r) => [r.nest_id, { count: Number(r.c), lastActivity: r.last_activity }]));
}

async function mcp(apiKey: string, path: string, name: string, args: Record<string, unknown>) {
  const res = await app.request(path, {
    method: "POST",
    headers: { ...MCP_HEADERS, Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  expect(res.status).toBe(200);
  const ct = res.headers.get("content-type") || "";
  return ct.includes("application/json")
    ? await res.json()
    : JSON.parse((await res.text()).split("\n").find((l: string) => l.startsWith("data: "))!.slice("data: ".length));
}

const minutesAgo = (minutes: number) =>
  new Date(Date.now() - minutes * 60_000).toISOString().slice(0, 19).replace("T", " ");
const asDate = (v: unknown) => {
  const s = v instanceof Date ? v.toISOString() : String(v);
  return new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s.replace(" ", "T") : `${s.replace(" ", "T")}Z`);
};

d("PO-2025 on Postgres", () => {
  beforeAll(async () => {
    process.env.TEST_SUITE_PG_URL = PG_URL;
    env = setupTestEnv();
    process.env.TEAM_CHAT_ENABLED = "true";
    process.env.EXPERIMENTAL_AGENT_STREAM = "true";
    app = await createTestApp("key");
    owner = await register("owner@pg2025.test", "Owner");
    mate = await register("mate@pg2025.test", "Mate");

    mainNest = (await jsonRequest(app, "POST", "/nests", { name: "Mixed" }, owner.apiKey)).data.nest.id;
    otherNest = (await jsonRequest(app, "POST", "/nests", { name: "Plain" }, owner.apiKey)).data.nest.id;
    emptyNest = (await jsonRequest(app, "POST", "/nests", { name: "Empty" }, owner.apiKey)).data.nest.id;
    expect((await jsonRequest(app, "POST", `/nests/${mainNest}/collaborators`, { email: mate.email, permission: "write" }, owner.apiKey)).status).toBeLessThan(300);

    const create = async (nest: string, body: Record<string, unknown>) => {
      const r = await jsonRequest(app, "POST", `/nests/${nest}/nodes`, body, owner.apiKey);
      expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
    };
    // A document edited twice: three versions, one document.
    await create(mainNest, { title: "Edited", content: "# v1" });
    for (const v of ["# v2", "# v3"]) {
      expect((await jsonRequest(app, "PATCH", `/nests/${mainNest}/nodes/nodes/edited`, { content: v }, owner.apiKey)).status).toBe(200);
    }
    // An archived document.
    await create(mainNest, { title: "Old", content: "# old" });
    expect((await jsonRequest(app, "POST", `/nests/${mainNest}/nodes/nodes/old/archive`, {}, owner.apiKey)).status).toBe(200);
    // A channel, and a plain document filed under channels/ (it counts).
    const ch = await jsonRequest(app, "POST", `/nests/${mainNest}/channels`, { name: "ops" }, owner.apiKey);
    expect(ch.status, JSON.stringify(ch.data)).toBe(201);
    await create(mainNest, { title: "x", content: "# filed under channels", folder: "channels" });
    // A conversation.
    const conv = await jsonRequest(app, "POST", `/nests/${mainNest}/conversations`, { members: [mate.email] }, owner.apiKey);
    expect(conv.status, JSON.stringify(conv.data)).toBeLessThan(300);
    // A commented artifact: its `--annotations` projection must not count.
    await create(mainNest, { title: "Deck", content: "<h1>slide</h1>", type: "artifact" });
    const ann = await jsonRequest(app, "POST", `/nests/${mainNest}/nodes/nodes/deck/annotations`, { body: "Add a date." }, owner.apiKey);
    expect([200, 201]).toContain(ann.status);
    // A second nest with plain documents, one edited.
    await create(otherNest, { title: "Alpha", content: "# a" });
    await create(otherNest, { title: "Beta", content: "# b" });
    expect((await jsonRequest(app, "PATCH", `/nests/${otherNest}/nodes/nodes/beta`, { content: "# b2" }, owner.apiKey)).status).toBe(200);
    await settleSeals();
  }, 120_000);

  afterEach(() => vi.restoreAllMocks());

  afterAll(async () => {
    delete process.env.TEAM_CHAT_ENABLED;
    delete process.env.EXPERIMENTAL_AGENT_STREAM;
    await env?.cleanup();
    delete process.env.TEST_SUITE_PG_URL;
  });

  it("the app under test runs on Postgres and the fixture holds every excluded kind", async () => {
    const conn = await db();
    expect(conn.dialect).toBe("postgres");
    const ids = ((await conn.all("SELECT DISTINCT node_id FROM node_versions WHERE nest_id = ?", [mainNest])) as Array<{ node_id: string }>).map((r) => r.node_id);
    expect(ids).toEqual(expect.arrayContaining(["nodes/edited", "nodes/old", "nodes/channels/ops", "nodes/channels/x", "nodes/deck"]));
    expect(ids.some((id) => id.startsWith("nodes/conversations/"))).toBe(true);
    expect(ids.some((id) => id.endsWith("--annotations"))).toBe(true);
  });

  it("EX-1 GET /nests shows each nest's count and last activity as the per-version query gives, and 0 for an empty nest", async () => {
    // Given the fixture; When the person opens the dashboard
    const res = await jsonRequest(app, "GET", "/nests", undefined, owner.apiKey);
    expect(res.status).toBe(200);
    // Then each nest shows the count and last activity the per-version query gives
    const want = await oracle();
    for (const id of [mainNest, otherNest]) {
      const tile = (res.data.nests as any[]).find((n) => n.id === id);
      expect(tile, id).toBeTruthy();
      expect(tile.document_count, id).toBe(want.get(id)!.count);
      expect(tile.last_activity, id).toBe(want.get(id)!.lastActivity);
    }
    expect(want.get(mainNest)!.count).toBe(3);
    expect(want.get(otherNest)!.count).toBe(2);
    const empty = (res.data.nests as any[]).find((n) => n.id === emptyNest);
    expect(empty.document_count).toBe(0);
    expect(want.get(emptyNest)?.count ?? 0).toBe(0);
  });

  it("EX-1 documentCountsByNest matches the per-version query on every nest of the fixture", async () => {
    // Given every nest of the fixture
    const want = await oracle();
    const nestIds = [...want.keys()];
    expect(nestIds).toEqual(expect.arrayContaining([mainNest, otherNest]));
    // When the service counts them in one call
    const service: any = await import("../src/nests/service.js");
    const got: Map<string, { count: number; lastActivity: string | null }> = await service.documentCountsByNest([...nestIds, emptyNest]);
    // Then each count and last activity equals the per-version query
    for (const id of nestIds) expect(got.get(id), id).toEqual(want.get(id));
    expect(got.get(emptyNest)?.count ?? 0).toBe(0);
  });

  it("EX-2 the MCP nest index shows the same count as the dashboard for the same nests", async () => {
    // Given the same nests; When an agent calls the MCP nest index
    const body = await mcp(owner.apiKey, "/mcp", "nest_index", {});
    const index = body.result.structuredContent.nests as Array<{ id: string; document_count: number | null }>;
    const tiles = (await jsonRequest(app, "GET", "/nests", undefined, owner.apiKey)).data.nests as any[];
    const want = await oracle();
    // Then each nest shows the same document count as the per-version query and the dashboard
    for (const id of [mainNest, otherNest, emptyNest]) {
      const row = index.find((n) => n.id === id);
      expect(row, id).toBeTruthy();
      expect(row!.document_count, id).toBe(want.get(id)?.count ?? 0);
      expect(row!.document_count, id).toBe(tiles.find((n) => n.id === id).document_count);
    }
  });

  it("EX-3 one request resolves access to the same nest with one query and the same result", async () => {
    // Given a collaborator and a request scope
    const { resolveNestAccess } = await import("../src/shared/access.js");
    const { runWithRequestCache }: any = await import("../src/shared/request-cache.js" as string);
    const before = await resolveNestAccess(mainNest, mate.userId);
    const spy = vi.spyOn(await db(), "get");
    // When the request checks access to the same nest three times
    const results = await runWithRequestCache(async () => [
      await resolveNestAccess(mainNest, mate.userId),
      await resolveNestAccess(mainNest, mate.userId),
      await resolveNestAccess(mainNest, mate.userId),
    ]);
    // Then the access query runs once and every answer is the same as before
    expect(spy.mock.calls.filter((c) => String(c[0]).includes(ACCESS_SQL)).length).toBe(1);
    for (const r of results) expect(r).toEqual(before);
    expect(before.permission).toBe("write");
  });

  it("EX-4 a collaborator removed by a write inside the same request is refused afterwards", async () => {
    // Given a request that resolved a collaborator's access
    const { resolveNestAccess } = await import("../src/shared/access.js");
    const { runWithRequestCache }: any = await import("../src/shared/request-cache.js" as string);
    const helper = await register("helper@pg2025.test", "Helper");
    expect((await jsonRequest(app, "POST", `/nests/${mainNest}/collaborators`, { email: helper.email, permission: "write" }, owner.apiKey)).status).toBeLessThan(300);
    const [first, second] = await runWithRequestCache(async () => {
      const a = await resolveNestAccess(mainNest, helper.userId);
      // When the same request removes the collaborator
      await (await db()).run("DELETE FROM nest_collaborators WHERE nest_id = ? AND user_id = ?", [mainNest, helper.userId]);
      return [a, await resolveNestAccess(mainNest, helper.userId)];
    });
    // Then the next check in that request sees no access, and no row is stored
    expect(first.permission).toBe("write");
    expect(second.permission).toBe("none");
    expect(await (await db()).get("SELECT 1 AS x FROM nest_collaborators WHERE nest_id = ? AND user_id = ?", [mainNest, helper.userId])).toBeFalsy();
  });

  it("EX-4 a removed collaborator is refused on the next request", async () => {
    // Given a collaborator who can open the nest
    const guest = await register("guest@pg2025.test", "Guest");
    expect((await jsonRequest(app, "POST", `/nests/${otherNest}/collaborators`, { email: guest.email, permission: "write" }, owner.apiKey)).status).toBeLessThan(300);
    expect((await jsonRequest(app, "GET", `/nests/${otherNest}`, undefined, guest.apiKey)).status).toBe(200);
    // When the owner removes them
    const roster = await jsonRequest(app, "GET", `/nests/${otherNest}/collaborators`, undefined, owner.apiKey);
    const row = (roster.data.collaborators as any[]).find((c) => c.email === guest.email);
    expect((await jsonRequest(app, "DELETE", `/nests/${otherNest}/collaborators/${row.id}`, undefined, owner.apiKey)).status).toBeLessThan(300);
    // Then their next request is refused, and the roster no longer holds them
    expect((await jsonRequest(app, "GET", `/nests/${otherNest}`, undefined, guest.apiKey)).status).toBe(404);
    const after = await jsonRequest(app, "GET", `/nests/${otherNest}/collaborators`, undefined, owner.apiKey);
    expect((after.data.collaborators as any[]).some((c) => c.email === guest.email)).toBe(false);
  });

  /** A signed-in person whose one session was last seen at `stamp`. */
  async function personSeen(email: string, stamp: string) {
    const user = await register(email);
    const conn = await db();
    await conn.run("UPDATE sessions SET last_seen_at = ? WHERE user_id = ?", [stamp, user.userId]);
    const lastSeen = async () =>
      ((await conn.get("SELECT last_seen_at FROM sessions WHERE user_id = ?", [user.userId])) as { last_seen_at: unknown }).last_seen_at;
    expect(asDate(await lastSeen()).getTime()).toBe(asDate(stamp).getTime());
    return { user, lastSeen };
  }

  async function signedInRequest(cookie: string) {
    const res = await app.request("/auth/keys", { headers: { Cookie: cookie } });
    return { status: res.status, data: await res.json() };
  }

  it("EX-5 a session seen less than 5 minutes ago is not written", async () => {
    // Given a session with last_seen_at 2 minutes old
    const stamp = minutesAgo(2);
    const { user, lastSeen } = await personSeen("recent@pg2025.test", stamp);
    // When the person sends a request
    const res = await signedInRequest(user.cookie);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.data.keys), JSON.stringify(res.data)).toBe(true);
    // Then last_seen_at does not change
    expect(asDate(await lastSeen()).getTime()).toBe(asDate(stamp).getTime());
  });

  it("EX-6 a session seen more than 5 minutes ago is written with now", async () => {
    // Given a session with last_seen_at 10 minutes old
    const { user, lastSeen } = await personSeen("stale@pg2025.test", minutesAgo(10));
    // When the person sends a request
    expect((await signedInRequest(user.cookie)).status).toBe(200);
    // Then last_seen_at changes to now
    const age = Date.now() - asDate(await lastSeen()).getTime();
    expect(age).toBeLessThan(60_000);
    expect(age).toBeGreaterThan(-60_000);
  });

  it("EX-6 a last_seen_at in the future is rewritten with now", async () => {
    // Given a session with last_seen_at in the future
    const { user, lastSeen } = await personSeen("future@pg2025.test", "2099-01-01 00:00:00");
    // When the person sends a request
    expect((await signedInRequest(user.cookie)).status).toBe(200);
    // Then last_seen_at changes to now
    const age = Date.now() - asDate(await lastSeen()).getTime();
    expect(age).toBeLessThan(60_000);
    expect(age).toBeGreaterThan(-60_000);
  });
});
