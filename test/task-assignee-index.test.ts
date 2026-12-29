/**
 * PO-2058 item 2: My Work's "assigned to you" reads node_index by a lowercased
 * `assignee` column (migration 129_node_index_assignee, index
 * idx_node_index_assignee ON node_index(assignee, nest_id)) instead of a LIKE
 * over every frontmatter_json row. Every writer of node_index fills the
 * column; backfill 009_backfill_node_index_assignee fills rows from before it.
 *
 * Each test asserts what the assignee sees (REST /me/work or MCP
 * context_my_work) and what node_index stores. The Postgres twin is
 * task-assignee-index-postgres.test.ts.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import Database from "better-sqlite3";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runMigrations } from "../src/db/migrations.js";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit, settleSeals } from "./helpers.js";

type User = Awaited<ReturnType<typeof registerUser>>;

const MIGRATION = "129_node_index_assignee";
const BACKFILL = "009_backfill_node_index_assignee";
const INDEX = "idx_node_index_assignee";
const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: User, alice: User, bob: User, carol: User;
let nestId: string;

const db = async () => (await import("../src/db/client.js")).getDb();

async function createTask(title: string, assignee: string, nest = nestId): Promise<string> {
  const r = await jsonRequest(app, "POST", `/nests/${nest}/nodes`, { title, content: `# ${title}\n`, type: "task", assignee }, owner.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  return r.data.node.id;
}

/** The node ids in the caller's My Work "assigned" section, for one nest. */
async function myWork(u: User, nest = nestId): Promise<string[]> {
  const r = await jsonRequest(app, "GET", "/me/work", undefined, u.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBe(200);
  return (r.data.assigned as Array<{ nest_id: string; node_id: string }>).filter((a) => a.nest_id === nest).map((a) => a.node_id);
}

/** node_index.assignee for one document, as stored. */
async function storedAssignee(nodeId: string, nest = nestId): Promise<string | null | undefined> {
  await settleSeals();
  const row = (await (await db()).get("SELECT assignee FROM node_index WHERE nest_id = ? AND node_id = ?", [nest, nodeId])) as
    | { assignee: string | null }
    | undefined;
  return row?.assignee;
}

async function callTool(apiKey: string, name: string, args: Record<string, unknown>, nest = nestId) {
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

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key", { ownerEmail: "owner@acme.com" });
  owner = await registerUser(app, "owner@acme.com", "Owner");
  await resetAuthRateLimit();
  alice = await registerUser(app, "alice@acme.com", "Alice");
  bob = await registerUser(app, "bob@acme.com", "Bob");
  carol = await registerUser(app, "carol@acme.com", "Carol");
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Tasks" }, owner.apiKey)).data.nest.id;
  for (const u of [alice, bob]) {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: u.email, permission: "write" }, owner.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  }
}, 120_000);
afterAll(() => env.cleanup());

describe("PO-2058 My Work assigned tasks read node_index.assignee", () => {
  let ex4Task: string;

  it("EX-4 a task assigned to Alice@Acme.com shows in Alice's My Work", async () => {
    // Given a task assigned to Alice@Acme.com
    ex4Task = await createTask("Ship the launch", "Alice@Acme.com");
    // When Alice opens My Work
    const shown = await myWork(alice);
    // Then the task shows, and node_index stores her lowercased email
    expect(shown).toContain(ex4Task);
    expect(await storedAssignee(ex4Task)).toBe("alice@acme.com");
  });

  it("EX-4 context_my_work lists the task assigned to Alice@Acme.com", async () => {
    // Given the task assigned to Alice@Acme.com
    const task = await createTask("Agent sees it", "Alice@Acme.com");
    // When Alice's agent calls context_my_work
    const r = await callTool(alice.apiKey, "context_my_work", { sections: ["assigned"] });
    // Then the task shows, and node_index stores her lowercased email
    expect(r.isError, r.text).toBe(false);
    expect((r.data?.assigned ?? []).map((a: any) => a.node_id)).toContain(task);
    expect(await storedAssignee(task)).toBe("alice@acme.com");
  });

  it("EX-4 the My Work query reads idx_node_index_assignee and the row stores alice@acme.com", async () => {
    // Given the task assigned to Alice@Acme.com
    expect(ex4Task, "EX-4 API test ran first").toBeTruthy();
    // When My Work looks up Alice's tasks (the listAssignedTo shape)
    const rows = (await (await db()).all(
      `EXPLAIN QUERY PLAN SELECT nest_id, node_id, frontmatter_json FROM node_index WHERE assignee = ? AND nest_id IN (?, ?)`,
      ["alice@acme.com", nestId, "other-nest"],
    )) as Array<{ detail: string }>;
    const plan = rows.map((r) => r.detail).join("\n");
    // Then SQLite searches the assignee index, not the whole table
    expect(plan).toContain(INDEX);
    expect(plan).not.toMatch(/\bSCAN node_index\b(?! USING)/);
    expect(await storedAssignee(ex4Task)).toBe("alice@acme.com");
  });

  it("EX-6 assigneeKeyOf lowercases an assignee typed with capitals and gives null for no assignee", async () => {
    const { assigneeKeyOf } = await import("../src/nodes/task-fields.js");
    expect(typeof assigneeKeyOf, "assigneeKeyOf is exported from src/nodes/task-fields.ts").toBe("function");
    expect(assigneeKeyOf({ assignee: "Alice@Acme.com" })).toBe("alice@acme.com");
    expect(assigneeKeyOf({ assignee: "" })).toBeNull();
    expect(assigneeKeyOf({})).toBeNull();
    expect(assigneeKeyOf(undefined)).toBeNull();
  });

  it("EX-5 a task reassigned from Alice to Bob shows only for Bob", async () => {
    // Given a task assigned to Alice, then reassigned to Bob
    const task = await createTask("Hand over", "Alice@Acme.com");
    const r = await jsonRequest(app, "PATCH", `/nests/${nestId}/nodes/${task}`, { assignee: "Bob@Acme.com" }, owner.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
    // When Alice and Bob open My Work
    const forAlice = await myWork(alice);
    const forBob = await myWork(bob);
    // Then the task shows only for Bob, and node_index stores Bob's lowercased email
    expect(forBob).toContain(task);
    expect(forAlice).not.toContain(task);
    expect(await storedAssignee(task)).toBe("bob@acme.com");
  });

  it("EX-6 a task written to disk by a file sync with Alice@Acme.com shows in Alice's My Work after the index rebuild", async () => {
    // Given a task file written straight into the vault (a file sync, not the API)
    const { resolveNestPath } = await import("../src/nests/service.js");
    const dir = join(resolveNestPath(nestId), "nodes");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "synced-task.md"),
      ["---", "title: Synced task", "type: task", "metadata:", "  assignee: Alice@Acme.com", "---", "", "# Synced task", ""].join("\n"),
    );
    const { markIndexStale, rebuildNodeIndex } = await import("../src/nodes/node-index.js");
    await markIndexStale(nestId);
    await rebuildNodeIndex(nestId);
    // When Alice opens My Work
    const shown = await myWork(alice);
    // Then the task shows, and the rebuilt row stores her lowercased email
    expect(shown).toContain("nodes/synced-task");
    expect(await storedAssignee("nodes/synced-task")).toBe("alice@acme.com");
  });

  describe("the deny cell of the access table", () => {
    let scoped: string;
    let covered: string;
    let hidden: string;

    beforeAll(async () => {
      // Carol is assigned two tasks while a member, then removed from the nest and
      // kept as steward of one document only: she can read it and nothing else.
      scoped = (await jsonRequest(app, "POST", "/nests", { name: "Scoped" }, owner.apiKey)).data.nest.id;
      expect((await jsonRequest(app, "POST", `/nests/${scoped}/collaborators`, { email: carol.email, permission: "write" }, owner.apiKey)).status).toBeLessThan(300);
      covered = await createTask("Covered task", "Carol@Acme.com", scoped);
      hidden = await createTask("Hidden task", "Carol@Acme.com", scoped);
      const roster = await jsonRequest(app, "GET", `/nests/${scoped}/collaborators`, undefined, owner.apiKey);
      const row = (roster.data.collaborators as any[]).find((c) => c.email === carol.email);
      expect((await jsonRequest(app, "DELETE", `/nests/${scoped}/collaborators/${row.id}`, undefined, owner.apiKey)).status).toBeLessThan(300);
      expect((await jsonRequest(app, "PATCH", `/nests/${scoped}/settings`, { stewardship_enabled: true }, owner.apiKey)).status).toBeLessThan(300);
      const r = await jsonRequest(app, "POST", `/nests/${scoped}/stewards`, { scope: "document", nodePattern: covered, email: carol.email, role: "reviewer" }, owner.apiKey);
      expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
      await settleSeals();
    }, 60_000);

    it("EX-4 an assignee who cannot read the document does not see the task in My Work", async () => {
      // Given a task assigned to Carol in a document she cannot read
      const { canReadNode } = await import("../src/governance/access-guard.js");
      expect(await canReadNode(scoped, hidden, carol.userId, carol.email)).toBe(false);
      expect(await canReadNode(scoped, covered, carol.userId, carol.email)).toBe(true);
      // When Carol opens My Work
      const shown = await myWork(carol, scoped);
      // Then the readable task shows, the unreadable one does not, though both rows name her
      expect(shown).toContain(covered);
      expect(shown).not.toContain(hidden);
      expect(await storedAssignee(hidden, scoped)).toBe("carol@acme.com");
      expect(await storedAssignee(covered, scoped)).toBe("carol@acme.com");
    });
  });

  // Last: it leaves node_index rows edited by hand.
  it("EX-7 tasks that exist before the migration show after the start-up backfill; a malformed row does not stop it; a second start changes nothing", async () => {
    const d = await db();
    // Given tasks whose rows were written before the column existed, and one malformed row
    const task = await createTask("Old task", "Alice@Acme.com");
    await settleSeals();
    await d.run("UPDATE node_index SET assignee = NULL WHERE nest_id = ?", [nestId]);
    await d.run("DELETE FROM schema_migrations WHERE id = ?", [BACKFILL]);
    await d.run("INSERT INTO node_index (nest_id, node_id, frontmatter_json) VALUES (?, ?, ?)", [nestId, "nodes/broken", "{not json"]);
    try {
      // When the server starts
      const { backfillNodeIndexAssignee } = await import("../src/db/backfill.js");
      expect(typeof backfillNodeIndexAssignee, "backfillNodeIndexAssignee is exported from src/db/backfill.ts").toBe("function");
      await backfillNodeIndexAssignee(d);
      // Then the old task shows in Alice's My Work and its row stores her lowercased email
      expect(await myWork(alice)).toContain(task);
      expect(await storedAssignee(task)).toBe("alice@acme.com");
      expect(await storedAssignee("nodes/synced-task")).toBe("alice@acme.com");
      // And the malformed row is skipped, not fatal: it stays empty and the backfill is recorded once
      expect(await storedAssignee("nodes/broken")).toBeNull();
      expect(await d.all("SELECT id FROM schema_migrations WHERE id = ?", [BACKFILL])).toHaveLength(1);

      // When the server starts a second time
      await d.run("UPDATE node_index SET assignee = NULL WHERE nest_id = ? AND node_id = ?", [nestId, "nodes/synced-task"]);
      await backfillNodeIndexAssignee(d);
      // Then nothing changes: the backfill does not run again
      expect(await storedAssignee("nodes/synced-task")).toBeNull();
      expect(await storedAssignee(task)).toBe("alice@acme.com");
      expect(await d.all("SELECT id FROM schema_migrations WHERE id = ?", [BACKFILL])).toHaveLength(1);
      // And start-up calls the backfill
      expect(readFileSync(join(__dirname, "..", "src", "index.ts"), "utf8")).toMatch(/backfillNodeIndexAssignee\(/);
    } finally {
      await d.run("DELETE FROM node_index WHERE nest_id = ? AND node_id = ?", [nestId, "nodes/broken"]);
    }
  });
});

describe("PO-2058 migration 129_node_index_assignee", () => {
  const columns = (db: Database.Database) =>
    (db.prepare("PRAGMA table_info(node_index)").all() as Array<{ name: string }>).map((c) => c.name);
  const indexColumns = (db: Database.Database, name: string) =>
    (db.prepare(`PRAGMA index_info(${name})`).all() as Array<{ name: string }>).map((c) => c.name);
  const recorded = (db: Database.Database) => db.prepare("SELECT id FROM schema_migrations WHERE id = ?").all(MIGRATION);

  it("EX-7 a database before migration 129 gets node_index.assignee and idx_node_index_assignee, and 129 is recorded once", () => {
    // Given a database as it was before migration 129
    const db = new Database(":memory:");
    runMigrations(db);
    db.exec(`DROP INDEX IF EXISTS ${INDEX}`);
    if (columns(db).includes("assignee")) db.exec("ALTER TABLE node_index DROP COLUMN assignee");
    db.prepare("DELETE FROM schema_migrations WHERE id = ?").run(MIGRATION);
    // When the server starts (twice: the second boot must change nothing)
    runMigrations(db);
    runMigrations(db);
    // Then node_index has the column and the index on (assignee, nest_id), and 129 is recorded once
    expect(columns(db)).toContain("assignee");
    expect(indexColumns(db, INDEX)).toEqual(["assignee", "nest_id"]);
    expect(recorded(db)).toHaveLength(1);
    db.close();
  });

  it("EX-7 Postgres adds node_index.assignee, builds idx_node_index_assignee online, and seeds 129 as historical", () => {
    const pg = readFileSync(join(__dirname, "..", "src", "db", "migrations.postgres.ts"), "utf8");
    expect(pg).toMatch(/ALTER TABLE node_index ADD COLUMN IF NOT EXISTS assignee TEXT/);
    const entry = pg.match(/\{[^{}]*name:\s*"idx_node_index_assignee"[^{}]*\}/)?.[0];
    expect(entry, "ONLINE_INDEXES has an idx_node_index_assignee entry").toBeTruthy();
    expect(entry).toMatch(/on:\s*"node_index\(assignee, nest_id\)"/);
    expect(pg).not.toMatch(/CREATE INDEX (IF NOT EXISTS )?idx_node_index_assignee\b/);
    const historical = pg.match(/HISTORICAL_MIGRATIONS\s*=\s*\[([\s\S]*?)\]/)?.[1] ?? "";
    expect(historical).toContain(`"${MIGRATION}"`);
  });
});
