/**
 * My Work `issues` (PO-2107): a person's whole issue list from
 * the index in one call — every task assigned to them OR written by them,
 * finished ones on request, paged by cursor. MCP `context_my_work` and REST
 * `GET /me/work` take the same options. With no new option the answer is
 * the same as before (EX-4).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit, settleSeals } from "./helpers.js";

type User = Awaited<ReturnType<typeof registerUser>>;
const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: User, alice: User, bob: User;
const nests: string[] = [];
/** "nest node" keys of what Alice should see. */
const expected = new Set<string>();
let doneTask = "";
let writtenTask = "";

async function create(u: User, nest: string, body: Record<string, unknown>): Promise<string> {
  const r = await jsonRequest(app, "POST", `/nests/${nest}/nodes`, { content: `# ${body.title}\n`, ...body }, u.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  return r.data.node.id;
}

async function callTool(apiKey: string, name: string, args: Record<string, unknown>, nest = nests[0]) {
  const res = await app.request(`/nests/${nest}/mcp`, {
    method: "POST",
    headers: { ...MCP_HEADERS, Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const ct = res.headers.get("content-type") || "";
  const body = ct.includes("application/json")
    ? await res.json()
    : JSON.parse((await res.text()).split("\n").find((l: string) => l.startsWith("data: "))!.slice("data: ".length));
  return {
    text: String(body?.result?.content?.[0]?.text ?? JSON.stringify(body?.error ?? "")),
    data: body?.result?.structuredContent,
    isError: body?.result?.isError === true || !!body?.error,
  };
}

const key = (i: { nest_id: string; node_id: string }) => `${i.nest_id} ${i.node_id}`;

/** Count SQL statements issued through the app's DB adapter while `fn` runs. */
async function countQueries<T>(fn: () => Promise<T>): Promise<{ out: T; queries: number }> {
  const { getDb } = await import("../src/db/client.js");
  const db = getDb() as any;
  const originals = { get: db.get, all: db.all, run: db.run };
  let queries = 0;
  for (const m of ["get", "all", "run"] as const) {
    db[m] = function (...a: any[]) {
      queries++;
      return originals[m].apply(this, a);
    };
  }
  try {
    return { out: await fn(), queries };
  } finally {
    Object.assign(db, originals);
  }
}

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key", { ownerEmail: "owner@acme.com" });
  owner = await registerUser(app, "owner@acme.com", "Owner");
  await resetAuthRateLimit();
  alice = await registerUser(app, "alice@acme.com", "Alice");
  bob = await registerUser(app, "bob@acme.com", "Bob");
  for (const name of ["Alpha", "Beta", "Gamma"]) {
    const id = (await jsonRequest(app, "POST", "/nests", { name }, owner.apiKey)).data.nest.id;
    nests.push(id);
    for (const u of [alice, bob]) {
      const r = await jsonRequest(app, "POST", `/nests/${id}/collaborators`, { email: u.email, permission: "write" }, owner.apiKey);
      expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
    }
  }
  const [a, b, c] = nests;
  // Assigned to Alice: 3 open (one tagged with capitals and a parent), 1 done.
  const parent = await create(owner, a, { title: "Epic", type: "task" });
  const t1 = await create(owner, a, { title: "Open one", type: "task", assignee: alice.email, tags: ["#Stage:Doing", "Launch"], priority: "high", due: "2027-01-15", parent });
  const t2 = await create(owner, b, { title: "Open two", type: "task", assignee: alice.email });
  const t3 = await create(owner, c, { title: "Open three", type: "task", assignee: alice.email });
  doneTask = await create(owner, b, { title: "Finished", type: "task", assignee: alice.email, tags: ["done"] });
  // Written by Alice, assigned to Bob.
  writtenTask = await create(alice, a, { title: "Alice wrote this", type: "task", assignee: bob.email });
  const w2 = await create(alice, c, { title: "Alice wrote that", type: "task", assignee: bob.email });
  for (const [n, id] of [[a, t1], [b, t2], [c, t3], [b, doneTask], [a, writtenTask], [c, w2]] as const) expected.add(`${n} ${id}`);
  // Not hers: a document she wrote (not a task) and Bob's task by the owner.
  await create(alice, a, { title: "Alice's notes" });
  await create(owner, b, { title: "Bob's own", type: "task", assignee: bob.email });
  await settleSeals();
}, 180_000);
afterAll(() => env.cleanup());

describe("context_my_work issues", () => {
  it("EX-1 every task assigned to or written by the person, done included, each once, in one call", async () => {
    const r = await callTool(alice.apiKey, "context_my_work", { sections: ["issues"], include_done: true });
    expect(r.isError, r.text).toBe(false);
    const got = (r.data.issues as any[]).map(key);
    expect(new Set(got)).toEqual(expected);
    expect(got).toHaveLength(6);
    expect(r.data.issues_pagination.has_more).toBe(false);
    expect(r.data.issues_pagination.next_cursor).toBeNull();
  });

  it("EX-1 without include_done the finished task stays out", async () => {
    const r = await callTool(alice.apiKey, "context_my_work", { sections: ["issues"] });
    const got = (r.data.issues as any[]).map(key);
    expect(got).toHaveLength(5);
    expect(got).not.toContain(`${nests[1]} ${doneTask}`);
  });

  it("EX-2 each item carries the issue fields, tags as stored", async () => {
    const r = await callTool(alice.apiKey, "context_my_work", { sections: ["issues"], include_done: true });
    const items = r.data.issues as any[];
    for (const i of items) {
      for (const f of ["node_id", "nest_id", "nest_name", "title", "type", "stage", "status", "assignee", "author", "parent", "priority", "due", "created_at", "updated_at", "tags"]) {
        expect(i, `${i.title} has ${f}`).toHaveProperty(f);
      }
      expect(Date.parse(i.created_at)).not.toBeNaN();
      expect(Date.parse(i.updated_at)).not.toBeNaN();
    }
    const one = items.find((i) => i.title === "Open one");
    expect(one).toMatchObject({ nest_name: "Alpha", type: "task", stage: "doing", status: "open", assignee: alice.email, author: owner.email, priority: "high", due: "2027-01-15" });
    expect(one.parent).toBeTruthy();
    // As stored: the leading # kept (not lowercased and stripped as in `assigned`).
    const { getDb } = await import("../src/db/client.js");
    const row = (await getDb().get("SELECT frontmatter_json FROM node_index WHERE nest_id = ? AND node_id = ?", [one.nest_id, one.node_id])) as { frontmatter_json: string };
    expect(one.tags).toEqual(JSON.parse(row.frontmatter_json).tags);
    expect(one.tags).toContain("#stage:doing");
    const wrote = items.find((i) => i.node_id === writtenTask);
    expect(wrote).toMatchObject({ author: alice.email, assignee: bob.email, status: "open" });
    expect(items.find((i) => i.node_id === doneTask)).toMatchObject({ status: "done" });
  });

  it("EX-3 the cursor pages through every issue, none twice, none missed", async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const r = await callTool(alice.apiKey, "context_my_work", { sections: ["issues"], include_done: true, limit: 2, ...(cursor ? { cursor } : {}) });
      expect(r.isError, r.text).toBe(false);
      const items = r.data.issues as any[];
      expect(items.length).toBeLessThanOrEqual(2);
      seen.push(...items.map(key));
      cursor = r.data.issues_pagination.next_cursor;
      expect(r.data.issues_pagination.has_more).toBe(cursor !== null);
      pages++;
    } while (cursor && pages < 10);
    expect(pages).toBe(3);
    expect(seen).toHaveLength(6);
    expect(new Set(seen)).toEqual(expected);
  });

  it("EX-3 newest first, ties broken by id", async () => {
    const r = await callTool(alice.apiKey, "context_my_work", { sections: ["issues"], include_done: true });
    const items = r.data.issues as any[];
    const sorted = [...items].sort((x, y) => (x.updated_at === y.updated_at ? key(x).localeCompare(key(y)) : x.updated_at < y.updated_at ? 1 : -1));
    expect(items.map(key)).toEqual(sorted.map(key));
  });

  it("EX-3 a cursor that is not one we gave is refused", async () => {
    const r = await callTool(alice.apiKey, "context_my_work", { sections: ["issues"], cursor: "nonsense" });
    expect(r.isError).toBe(true);
  });

  it("EX-4 with no new option the answer is unchanged (no issues key, same keys as the default)", async () => {
    const plain = await callTool(alice.apiKey, "context_my_work", {});
    expect(plain.isError, plain.text).toBe(false);
    expect(plain.data).not.toHaveProperty("issues");
    expect(plain.data).not.toHaveProperty("issues_pagination");
    // include_done / cursor alone change nothing either: issues is opt-in by name.
    const withFlags = await callTool(alice.apiKey, "context_my_work", { include_done: true });
    expect(withFlags.data).toEqual(plain.data);
    expect(withFlags.text).toEqual(plain.text);
    const rest = await jsonRequest(app, "GET", "/me/work", undefined, alice.apiKey);
    expect(rest.data).not.toHaveProperty("issues");
    expect(Object.keys(rest.data).sort()).toMatchInlineSnapshot(`
      [
        "assigned",
        "assigned_open_total",
        "items",
        "mentions",
        "mentions_pagination",
        "notifications",
        "notifications_unread_total",
        "pagination",
        "urgent_reviews_total",
        "waiting",
        "waiting_on_me_total",
      ]
    `);
  });

  it("EX-7 REST /me/work takes the same options for an API key", async () => {
    const mcp = await callTool(alice.apiKey, "context_my_work", { sections: ["issues"], include_done: true, limit: 4 });
    const rest = await jsonRequest(app, "GET", "/me/work?sections=issues&include_done=1&limit=4", undefined, alice.apiKey);
    expect(rest.status, JSON.stringify(rest.data)).toBe(200);
    expect(rest.data.issues).toEqual(mcp.data.issues);
    expect(rest.data.issues_pagination).toEqual(mcp.data.issues_pagination);
    const next = await jsonRequest(app, "GET", `/me/work?sections=issues&include_done=true&limit=4&cursor=${encodeURIComponent(rest.data.issues_pagination.next_cursor)}`, undefined, alice.apiKey);
    expect(next.status).toBe(200);
    expect(new Set([...rest.data.issues, ...next.data.issues].map(key))).toEqual(expected);
    const bad = await jsonRequest(app, "GET", "/me/work?sections=issues&cursor=nonsense", undefined, alice.apiKey);
    expect(bad.status).toBe(400);
  });

  it("EX-5 a task in a nest the person can no longer read is not returned", async () => {
    const gone = nests[2];
    const roster = await jsonRequest(app, "GET", `/nests/${gone}/collaborators`, undefined, owner.apiKey);
    const row = (roster.data.collaborators as any[]).find((c) => c.email === alice.email);
    expect((await jsonRequest(app, "DELETE", `/nests/${gone}/collaborators/${row.id}`, undefined, owner.apiKey)).status).toBeLessThan(300);
    await settleSeals();
    const r = await callTool(alice.apiKey, "context_my_work", { sections: ["issues"], include_done: true });
    const got = (r.data.issues as any[]).map(key);
    expect(got).toHaveLength(4);
    expect(got.some((k) => k.startsWith(`${gone} `))).toBe(false);
  });
});

describe("review round 1", () => {
  it("an archived task is not an issue", async () => {
    const id = await create(owner, nests[0], { title: "Shelved", type: "task", assignee: alice.email });
    await settleSeals();
    const before = await callTool(alice.apiKey, "context_my_work", { sections: ["issues"] });
    expect((before.data.issues as any[]).map((i) => i.node_id)).toContain(id);
    const a = await callTool(owner.apiKey, "context_archive", { id });
    expect(a.isError, a.text).toBe(false);
    await settleSeals();
    const after = await callTool(alice.apiKey, "context_my_work", { sections: ["issues"], include_done: true });
    expect((after.data.issues as any[]).map((i) => i.node_id)).not.toContain(id);
  });

  it("a task whose stored version author has capitals is still found as written", async () => {
    const id = await create(alice, nests[0], { title: "Mixed case author", type: "task", assignee: bob.email });
    await settleSeals();
    const { getDb } = await import("../src/db/client.js");
    await getDb().run("UPDATE node_versions SET author = ? WHERE nest_id = ? AND node_id = ?", ["Alice@Acme.COM", nests[0], id]);
    const r = await callTool(alice.apiKey, "context_my_work", { sections: ["issues"] });
    const row = (r.data.issues as any[]).find((i) => i.node_id === id);
    expect(row).toBeTruthy();
    expect(row.author).toBe("Alice@Acme.COM");
  });

  it("naming every counted section plus issues returns the totals and issues both", async () => {
    const r = await callTool(alice.apiKey, "context_my_work", { sections: ["mentions", "items", "assigned", "waiting", "notifications", "issues"] });
    expect(r.isError, r.text).toBe(false);
    expect(Array.isArray(r.data.issues)).toBe(true);
    expect(r.data.issues.length).toBeGreaterThan(0);
    expect(r.data).toHaveProperty("issues_pagination");
    expect(r.data).toHaveProperty("waiting_on_me_total");
  });

  it("the real issues query reads the assignee and version-author indexes, not node_index whole", async () => {
    const { issuesQuery } = await import("../src/nodes/assigned-service.js");
    const { getDb } = await import("../src/db/client.js");
    for (const after of [null, { u: "2026-12-25T00:00:00.000Z", n: nests[0], i: "nodes/x" }]) {
      const q = issuesQuery(nests, "alice@acme.com", { includeDone: false, after, take: 11 });
      const plan = ((await getDb().all(`EXPLAIN QUERY PLAN ${q.sql}`, q.params)) as Array<{ detail: string }>).map((r) => r.detail).join("\n");
      expect(plan).toContain("idx_node_index_assignee");
      expect(plan).toContain("idx_versions_author_lower");
      expect(plan).not.toMatch(/\bSCAN (n|node_index)\b(?! USING)/);
      expect(plan).not.toMatch(/\bSCAN v\b(?! USING)/);
    }
  });
});

describe("access: who sees which issues", () => {
  let first = "";
  let second = "";
  let inFirst = "";
  let shared = "";
  let hidden = "";
  let dana: User;
  const issuesOf = async (apiKey: string, nest?: string) => {
    const r = await callTool(apiKey, "context_my_work", { sections: ["issues"], include_done: true }, nest);
    expect(r.isError, r.text).toBe(false);
    return (r.data.issues as any[]).map((i) => i.node_id);
  };

  beforeAll(async () => {
    await resetAuthRateLimit();
    dana = await registerUser(app, "dana@acme.com", "Dana");
    const ids: string[] = [];
    for (const name of ["Access one", "Access two"]) {
      const id = (await jsonRequest(app, "POST", "/nests", { name }, owner.apiKey)).data.nest.id;
      expect((await jsonRequest(app, "POST", `/nests/${id}/collaborators`, { email: dana.email, permission: "write" }, owner.apiKey)).status).toBeLessThan(300);
      ids.push(id);
    }
    [first, second] = ids;
    inFirst = await create(owner, first, { title: "Dana in one", type: "task", assignee: dana.email });
    shared = await create(owner, second, { title: "Dana shared", type: "task", assignee: dana.email });
    hidden = await create(owner, second, { title: "Dana hidden", type: "task", assignee: dana.email });
    await settleSeals();
  }, 120_000);

  it("EX-8 another person's issues are not returned", async () => {
    expect((await issuesOf(dana.apiKey, first)).sort()).toEqual([inFirst, shared, hidden].sort());
    const bobs = await issuesOf(bob.apiKey);
    for (const id of [inFirst, shared, hidden]) expect(bobs).not.toContain(id);
  });

  it("EX-9 a nest-scoped key gets its own nest's issues over MCP, and is refused on REST", async () => {
    const minted = await jsonRequest(app, "POST", "/auth/keys", { label: "one nest", nest_id: first }, dana.apiKey);
    expect(minted.status, JSON.stringify(minted.data)).toBeLessThan(300);
    expect(await issuesOf(minted.data.api_key, first)).toEqual([inFirst]);
    expect((await jsonRequest(app, "GET", "/me/work?sections=issues", undefined, minted.data.api_key)).status).toBe(403);
  });

  it("EX-10 off the nest, a share on one document lists nothing; a steward of one document sees that task only", async () => {
    const roster = await jsonRequest(app, "GET", `/nests/${second}/collaborators`, undefined, owner.apiKey);
    const row = (roster.data.collaborators as any[]).find((c) => c.email === dana.email);
    expect((await jsonRequest(app, "DELETE", `/nests/${second}/collaborators/${row.id}`, undefined, owner.apiKey)).status).toBeLessThan(300);
    const g = await jsonRequest(app, "POST", `/nests/${second}/grants`, { target_type: "document", target: shared, email: dana.email, role: "read" }, owner.apiKey);
    expect(g.status, JSON.stringify(g.data)).toBeLessThan(300);
    // My Work covers the nests a person belongs to: a share alone does not add one.
    expect(await issuesOf(dana.apiKey, first)).toEqual([inFirst]);
    // A steward row does, and the per-document check keeps the other task out.
    expect((await jsonRequest(app, "PATCH", `/nests/${second}/settings`, { stewardship_enabled: true }, owner.apiKey)).status).toBeLessThan(300);
    const st = await jsonRequest(app, "POST", `/nests/${second}/stewards`, { scope: "document", nodePattern: shared, email: dana.email, role: "editor" }, owner.apiKey);
    expect(st.status, JSON.stringify(st.data)).toBeLessThan(300);
    expect((await issuesOf(dana.apiKey, first)).sort()).toEqual([inFirst, shared].sort());
  });

  it("EX-11 REST refuses an OAuth token issued for /mcp, and a call with no credential", async () => {
    process.env.MCP_OAUTH_ENABLED = "true";
    try {
      const { issueTokens, upsertClient } = await import("../src/auth/oauth-store.js");
      await upsertClient({ client_id: "c", client_name: "App", redirect_uris: ["https://claude.ai/cb"], kind: "dcr" });
      const t = await issueTokens({ userId: alice.userId, clientId: "c", clientName: "App", scope: "nests:read", resource: "http://localhost/mcp", withRefresh: false });
      expect((await jsonRequest(app, "GET", "/me/work?sections=issues", undefined, t.accessToken)).status).toBe(401);
    } finally {
      delete process.env.MCP_OAUTH_ENABLED;
    }
    expect((await jsonRequest(app, "GET", "/me/work?sections=issues")).status).toBe(401);
  });
});

describe("PR review fixes", () => {
  it("an open task with a custom field named completed_at stays listed without include_done", async () => {
    const nest = nests[0];
    const f = await jsonRequest(app, "POST", `/nests/${nest}/fields`, { key: "completed_at", label: "Completed at", type: "text" }, owner.apiKey);
    expect(f.status, JSON.stringify(f.data)).toBeLessThan(300);
    const id = await create(owner, nest, { title: "Custom stamp", type: "task", assignee: alice.email, fields: { completed_at: "phase 2" } });
    await settleSeals();
    const r = await callTool(alice.apiKey, "context_my_work", { sections: ["issues"] });
    expect((r.data.issues as any[]).find((i) => i.node_id === id)).toMatchObject({ status: "open" });
  });

  it("an aborted read starts no issues query", async () => {
    const { listMyIssues } = await import("../src/nodes/assigned-service.js");
    const names = new Map(nests.map((id) => [id, id] as [string, string]));
    const { queries } = await countQueries(async () => {
      await expect(listMyIssues(alice.email, alice.userId, names, { signal: AbortSignal.abort() })).rejects.toThrow();
    });
    expect(queries).toBe(0);
  });
});

describe("EX-6 the database-call bound", () => {
  const many: string[] = [];
  let carol: User;
  const base = () => ({ userId: carol.userId, limit: 50, offset: 0, mentionsLimit: 50, mentionsOffset: 0 });

  beforeAll(async () => {
    await resetAuthRateLimit();
    carol = await registerUser(app, "carol@acme.com", "Carol");
    for (let i = 0; i < 60; i++) {
      const id = (await jsonRequest(app, "POST", "/nests", { name: `Bulk ${i}` }, owner.apiKey)).data.nest.id;
      many.push(id);
      expect((await jsonRequest(app, "POST", `/nests/${id}/collaborators`, { email: carol.email, permission: "write" }, owner.apiKey)).status).toBeLessThan(300);
    }
  }, 300_000);

  it("60 nests, 20 tasks in 5 of them: issues reads the index, within the assigned section's budget", async () => {
    const { buildMyWork } = await import("../src/me/my-work.js");
    // 10 assigned to Carol, 10 she wrote.
    for (let i = 0; i < 10; i++) await create(owner, many[i % 5], { title: `For Carol ${i}`, type: "task", assignee: carol.email });
    for (let i = 0; i < 10; i++) await create(carol, many[i % 5], { title: `By Carol ${i}`, type: "task", assignee: owner.email });
    await settleSeals();
    const issuesOpts = { includeDone: true, cursor: null };
    // Warm the per-process caches both paths share.
    await buildMyWork({ ...base(), sections: ["assigned"] });
    await buildMyWork({ ...base(), sections: ["issues"], issues: issuesOpts });
    const assigned = await countQueries(() => buildMyWork({ ...base(), sections: ["assigned"] }));
    const issues = await countQueries(() => buildMyWork({ ...base(), sections: ["issues"], issues: issuesOpts }));
    expect((issues.out as any).issues).toHaveLength(20);
    expect((assigned.out as any).assigned).toHaveLength(10);
    console.log(`[EX-6] 5 nests: db calls assigned (4.7) ${assigned.queries}, issues ${issues.queries}`);
    expect(issues.queries).toBeLessThanOrEqual(assigned.queries + 5);
    expect(issues.queries).toBeLessThan(60);
  }, 300_000);

  it("tasks spread across all 60 nests: a page costs what its rows cost, not what the person ever touched", async () => {
    const { buildMyWork } = await import("../src/me/my-work.js");
    // One more task assigned to Carol in each of the other 55 nests.
    for (let i = 5; i < 60; i++) await create(owner, many[i], { title: `Spread ${i}`, type: "task", assignee: carol.email });
    await settleSeals();
    const issuesOpts = { includeDone: true, cursor: null };
    await buildMyWork({ ...base(), sections: ["assigned"] });
    await buildMyWork({ ...base(), sections: ["issues"], issues: issuesOpts, sectionLimit: 100 });
    const assigned = await countQueries(() => buildMyWork({ ...base(), sections: ["assigned"] }));
    const full = await countQueries(() => buildMyWork({ ...base(), sections: ["issues"], issues: issuesOpts, sectionLimit: 100 }));
    const page = await countQueries(() => buildMyWork({ ...base(), sections: ["issues"], issues: issuesOpts, sectionLimit: 10 }));
    expect((assigned.out as any).assigned).toHaveLength(65);
    expect((full.out as any).issues).toHaveLength(75);
    expect((page.out as any).issues).toHaveLength(10);
    console.log(`[EX-6] 60 nests spread: db calls assigned (4.7, 65 rows) ${assigned.queries}, issues 75 rows ${full.queries}, issues page of 10 ${page.queries}`);
    // The whole list stays within the 4.7 assigned budget (per row it is lower),
    // and a page of 10 costs a fraction of it: paging is in SQL.
    expect(full.queries).toBeLessThanOrEqual(assigned.queries + 10);
    expect(page.queries * 3).toBeLessThan(full.queries);
  }, 300_000);
});

describe("migration 130_node_versions_author_index", () => {
  it("EX-6 node_versions has idx_versions_author_lower on (LOWER(author), nest_id, node_id), here and on Postgres", async () => {
    const { getDb } = await import("../src/db/client.js");
    const row = (await getDb().get("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = 'idx_versions_author_lower'")) as { sql: string };
    expect(row.sql).toMatch(/ON node_versions\(LOWER\(author\), nest_id, node_id\)/);
    const pg = readFileSync(join(__dirname, "..", "src", "db", "migrations.postgres.ts"), "utf8");
    expect(pg).toMatch(/name: "idx_versions_author_lower", on: "node_versions\(LOWER\(author\), nest_id, node_id\)"/);
    expect(pg).toContain(`"130_node_versions_author_index"`);
  });
});
