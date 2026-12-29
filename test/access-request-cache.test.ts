/**
 * PO-2025: one request resolves access to a nest once.
 *
 * Every route, middleware and MCP tool asks resolveNestAccess, so one request
 * ran the same access query several times. Inside a request the answer is
 * now kept and reused; outside a request (background jobs), after the
 * response, and after a write in the same request, the query runs again.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, authed, resetAuthRateLimit } from "./helpers.js";

type User = Awaited<ReturnType<typeof registerUser>>;

const ACCESS_SQL = "n.shared_teams AS shared_teams";
const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: User;
let mate: User;
let root: User;
let nestId: string;

/** Counts the access query on the app's own database adapter. */
async function countAccessQueries() {
  const { getDb } = await import("../src/db/client.js");
  const db = getDb();
  const spy = vi.spyOn(db, "get");
  return {
    count: () => spy.mock.calls.filter((c) => String(c[0]).includes(ACCESS_SQL)).length,
    restore: () => spy.mockRestore(),
  };
}

async function access() {
  return (await import("../src/shared/access.js")) as typeof import("../src/shared/access.js");
}

async function requestCache(): Promise<any> {
  return await import("../src/shared/request-cache.js" as string);
}

async function callTool(u: User, name: string, args: Record<string, unknown>) {
  const res = await app.request(`/nests/${nestId}/mcp`, {
    method: "POST",
    headers: { ...MCP_HEADERS, ...authed(u.apiKey) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  expect(res.status).toBe(200);
  const ct = res.headers.get("content-type") || "";
  const payload = ct.includes("application/json")
    ? await res.json()
    : JSON.parse((await res.text()).split("\n").find((l: string) => l.startsWith("data: "))!.slice("data: ".length));
  return {
    text: (payload.result?.content ?? []).map((c: any) => c.text ?? "").join("\n"),
    isError: payload.result?.isError as boolean | undefined,
  };
}

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key", { superAdmins: ["root@cache.test"] });
  owner = await registerUser(app, "owner@cache.test", "Owner");
  mate = await registerUser(app, "mate@cache.test", "Mate");
  root = await registerUser(app, "root@cache.test", "Root");
  await resetAuthRateLimit();
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Cached" }, owner.apiKey)).data.nest.id;
  const r = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: mate.email, permission: "write" }, owner.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  const doc = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Plan", content: "# plan" }, owner.apiKey);
  expect(doc.status, JSON.stringify(doc.data)).toBeLessThan(300);
});

afterEach(() => vi.restoreAllMocks());
afterAll(() => env.cleanup());

describe("PO-2025 access is resolved once per request", () => {
  it("EX-3 one request resolves access to the same nest with one query and the same result", async () => {
    // Given a signed-in person and a request scope
    const { resolveNestAccess } = await access();
    const { runWithRequestCache } = await requestCache();
    const before = await resolveNestAccess(nestId, mate.userId);
    const q = await countAccessQueries();
    // When the request checks access to the same nest three times
    const results = await runWithRequestCache(async () => [
      await resolveNestAccess(nestId, mate.userId),
      await resolveNestAccess(nestId, mate.userId),
      await resolveNestAccess(nestId, mate.userId),
    ]);
    // Then the access query runs once and every answer is the same as before
    expect(q.count()).toBe(1);
    for (const r of results) expect(r).toEqual(before);
    expect(before.permission).toBe("write");
  });

  it("EX-3 outside a request every call queries (background jobs are not cached)", async () => {
    // Given no request scope (a background job)
    const { resolveNestAccess } = await access();
    const q = await countAccessQueries();
    // When it checks access three times
    for (let i = 0; i < 3; i++) expect((await resolveNestAccess(nestId, mate.userId)).permission).toBe("write");
    // Then the access query runs each time
    expect(q.count()).toBe(3);
  });

  it("EX-3 after the response is returned the cache is closed, so a stream re-checks", async () => {
    // Given a request that resolved access and left work running after it (a stream)
    const { resolveNestAccess } = await access();
    const { runWithRequestCache } = await requestCache();
    const q = await countAccessQueries();
    let later!: Promise<unknown>;
    await runWithRequestCache(async () => {
      await resolveNestAccess(nestId, mate.userId);
      later = new Promise((done) => setTimeout(() => done(resolveNestAccess(nestId, mate.userId)), 20));
    });
    expect(q.count()).toBe(1);
    // When the stream checks access after the response
    await later;
    // Then the access query runs again
    expect(q.count()).toBe(2);
  });

  it("EX-3 an MCP tool call that checks one nest several times runs the access query once", async () => {
    // Given a person with access to the nest, whose first read already synced the index
    expect((await callTool(mate, "context_get", { id: "nodes/plan" })).isError).toBeFalsy();
    const q = await countAccessQueries();
    // When an agent calls a tool on that nest
    const res = await callTool(mate, "context_get", { id: "nodes/plan" });
    // Then the result is as before, and the access query runs once
    expect(res.isError, res.text).toBeFalsy();
    expect(res.text).toContain("plan");
    expect(q.count()).toBe(1);
  });
});

describe("PO-2025 a change of access is seen at once", () => {
  it("EX-4 a write inside the same request drops the cached access", async () => {
    // Given a request that resolved the person's access
    const { resolveNestAccess } = await access();
    const { runWithRequestCache } = await requestCache();
    const { getDb } = await import("../src/db/client.js");
    const helper = await registerUser(app, "helper@cache.test", "Helper");
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: helper.email, permission: "write" }, owner.apiKey)).status).toBeLessThan(300);
    const q = await countAccessQueries();
    const [first, second] = await runWithRequestCache(async () => {
      const a = await resolveNestAccess(nestId, helper.userId);
      // When the same request removes the collaborator
      await getDb().run("DELETE FROM nest_collaborators WHERE nest_id = ? AND user_id = ?", [nestId, helper.userId]);
      const b = await resolveNestAccess(nestId, helper.userId);
      return [a, b];
    });
    // Then the next check queries again and sees the new access
    expect(first.permission).toBe("write");
    expect(second.permission).toBe("none");
    expect(q.count()).toBe(2);
  });

  it("EX-4 a sealed-nest refusal is audited on every check", async () => {
    // Given a sealed personal nest and a server admin
    const { resolveNestAccess } = await access();
    const { runWithRequestCache } = await requestCache();
    const { getDb } = await import("../src/db/client.js");
    const sealed = (await jsonRequest(app, "POST", "/nests", { name: "Sealed" }, owner.apiKey)).data.nest.id as string;
    await getDb().run(
      "INSERT INTO surface_personal_nests (install_id, community_user_id, nest_id, sealed) VALUES (?, ?, ?, 1)",
      ["po-2025-cache", owner.userId, sealed],
    );
    const refused = async () =>
      Number(
        ((await getDb().get(
          "SELECT COALESCE(SUM(refused), 0) AS n FROM surface_sealed_access_log WHERE nest_id = ? AND user_id = ?",
          [sealed, root.userId],
        )) as { n: number | string }).n,
      );
    // When one request checks the nest three times
    const results = await runWithRequestCache(async () => [
      await resolveNestAccess(sealed, root.userId),
      await resolveNestAccess(sealed, root.userId),
      await resolveNestAccess(sealed, root.userId),
    ]);
    // Then each check is refused and each refusal is in the audit log
    for (const r of results) expect(r).toMatchObject({ permission: "none", sealedAdmin: true });
    await vi.waitFor(async () => expect(await refused()).toBe(3), { timeout: 2000, interval: 20 });
  });

  it("EX-4b EX-4 parallel sealed checks are each audited", async () => {
    // Given a sealed personal nest and a server admin
    const { resolveNestAccess } = await access();
    const { runWithRequestCache } = await requestCache();
    const { getDb } = await import("../src/db/client.js");
    const sealed = (await jsonRequest(app, "POST", "/nests", { name: "Sealed parallel" }, owner.apiKey)).data.nest.id as string;
    await getDb().run(
      "INSERT INTO surface_personal_nests (install_id, community_user_id, nest_id, sealed) VALUES (?, ?, ?, 1)",
      ["po-2025-cache-parallel", owner.userId, sealed],
    );
    const refused = async () =>
      Number(
        ((await getDb().get(
          "SELECT COALESCE(SUM(refused), 0) AS n FROM surface_sealed_access_log WHERE nest_id = ? AND user_id = ?",
          [sealed, root.userId],
        )) as { n: number | string }).n,
      );
    // When one request checks the nest three times in parallel
    const results = await runWithRequestCache(() =>
      Promise.all([0, 1, 2].map(() => resolveNestAccess(sealed, root.userId))),
    );
    // Then each check is refused and the audit log holds 3 refusals
    for (const r of results) expect(r).toMatchObject({ permission: "none", sealedAdmin: true });
    await vi.waitFor(async () => expect(await refused()).toBe(3), { timeout: 2000, interval: 20 });
  });

  it("EX-4c EX-4 a rolled-back write does not leave a stored grant", async () => {
    // Given a person with no access to the nest (SQLite)
    const { resolveNestAccess } = await access();
    const { runWithRequestCache } = await requestCache();
    const { getDb } = await import("../src/db/client.js");
    const { randomUUID } = await import("node:crypto");
    const outsider = await registerUser(app, "rollback@cache.test", "Rollback");
    const fresh = await resolveNestAccess(nestId, outsider.userId);
    expect(fresh.permission).toBe("none");
    const [inside, after] = await runWithRequestCache(async () => {
      let seen: Awaited<ReturnType<typeof resolveNestAccess>> | undefined;
      // When a transaction grants write, checks access, then rolls back
      await getDb()
        .transaction(async (tx) => {
          await tx.run(
            "INSERT INTO nest_collaborators (id, nest_id, user_id, permission, granted_by) VALUES (?, ?, ?, ?, ?)",
            [randomUUID(), nestId, outsider.userId, "write", owner.userId],
          );
          seen = await resolveNestAccess(nestId, outsider.userId);
          throw new Error("roll back");
        })
        .catch(() => undefined);
      return [seen, await resolveNestAccess(nestId, outsider.userId)];
    });
    // Then the check after the rollback matches a fresh check (none), and no grant is stored
    expect(inside?.permission).toBe("write");
    expect(after.permission).toBe(fresh.permission);
    expect(after.permission).toBe("none");
    const row = await getDb().get("SELECT 1 AS x FROM nest_collaborators WHERE nest_id = ? AND user_id = ?", [nestId, outsider.userId]);
    expect(row).toBeFalsy();
  });

  it("EX-4 a removed collaborator is refused on the next request", async () => {
    // Given a collaborator who can open the nest
    const guest = await registerUser(app, "guest@cache.test", "Guest");
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: guest.email, permission: "write" }, owner.apiKey)).status).toBeLessThan(300);
    expect((await jsonRequest(app, "GET", `/nests/${nestId}`, undefined, guest.apiKey)).status).toBe(200);
    // When the owner removes them
    const roster = await jsonRequest(app, "GET", `/nests/${nestId}/collaborators`, undefined, owner.apiKey);
    const row = (roster.data.collaborators as any[]).find((c) => c.email === guest.email);
    expect((await jsonRequest(app, "DELETE", `/nests/${nestId}/collaborators/${row.id}`, undefined, owner.apiKey)).status).toBeLessThan(300);
    // Then their next request is refused, and the roster no longer holds them
    expect((await jsonRequest(app, "GET", `/nests/${nestId}`, undefined, guest.apiKey)).status).toBe(404);
    const after = await jsonRequest(app, "GET", `/nests/${nestId}/collaborators`, undefined, owner.apiKey);
    expect((after.data.collaborators as any[]).some((c) => c.email === guest.email)).toBe(false);
  });
});
