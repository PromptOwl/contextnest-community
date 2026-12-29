/**
 * PO-2058 item 2 on Postgres: My Work's assigned tasks read node_index.assignee,
 * the upsert keeps the column on reassignment, and migration
 * 129_node_index_assignee builds idx_node_index_assignee online.
 *
 * GATED: runs only when TEST_DATABASE_URL points at a reachable PostgreSQL
 * (the CI "Unit tests (Postgres)" job finds this file by that name). The app
 * runs in its own schema through the TEST_SUITE_PG_URL switch in helpers.ts;
 * the migration test boots into a schema of its own. Without the variable
 * every test skips.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { DatabaseAdapter, Querier } from "../src/db/adapter.js";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit, settleSeals } from "./helpers.js";

const PG_URL = process.env.TEST_DATABASE_URL;
const d = PG_URL ? describe : describe.skip;

type User = Awaited<ReturnType<typeof registerUser>>;

const MIGRATION = "129_node_index_assignee";
const BACKFILL = "009_backfill_node_index_assignee";
const INDEX = "idx_node_index_assignee";

d("PO-2058 on Postgres: My Work assigned tasks", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;
  let owner: User, alice: User, bob: User;
  let nestId: string;

  const createTask = async (title: string, assignee: string) => {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title, content: `# ${title}\n`, type: "task", assignee }, owner.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
    return r.data.node.id as string;
  };
  const myWork = async (u: User) => {
    const r = await jsonRequest(app, "GET", "/me/work", undefined, u.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    return (r.data.assigned as Array<{ nest_id: string; node_id: string }>).filter((a) => a.nest_id === nestId).map((a) => a.node_id);
  };
  const storedAssignee = async (nodeId: string) => {
    await settleSeals();
    const { getDb } = await import("../src/db/client.js");
    const row = (await getDb().get("SELECT assignee FROM node_index WHERE nest_id = ? AND node_id = ?", [nestId, nodeId])) as
      | { assignee: string | null }
      | undefined;
    return row?.assignee;
  };

  beforeAll(async () => {
    process.env.TEST_SUITE_PG_URL = PG_URL;
    env = setupTestEnv();
    app = await createTestApp("key", { ownerEmail: "owner@acme.com" });
    owner = await registerUser(app, "owner@acme.com", "Owner");
    await resetAuthRateLimit();
    alice = await registerUser(app, "alice@acme.com", "Alice");
    bob = await registerUser(app, "bob@acme.com", "Bob");
    nestId = (await jsonRequest(app, "POST", "/nests", { name: "Tasks" }, owner.apiKey)).data.nest.id;
    for (const u of [alice, bob]) {
      const r = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: u.email, permission: "write" }, owner.apiKey);
      expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
    }
  }, 120_000);

  afterAll(async () => {
    await env?.cleanup();
    delete process.env.TEST_SUITE_PG_URL;
  });

  it("EX-4 on Postgres a task assigned to Alice@Acme.com shows in Alice's My Work", async () => {
    const { getDb } = await import("../src/db/client.js");
    expect(getDb().dialect).toBe("postgres");
    // Given a task assigned to Alice@Acme.com
    const task = await createTask("Ship the launch", "Alice@Acme.com");
    // When Alice opens My Work
    const shown = await myWork(alice);
    // Then the task shows, and node_index stores her lowercased email
    expect(shown).toContain(task);
    expect(await storedAssignee(task)).toBe("alice@acme.com");
  });

  it("EX-5 on Postgres a task reassigned from Alice to Bob shows only for Bob", async () => {
    // Given a task assigned to Alice, then reassigned to Bob (the upsert path)
    const task = await createTask("Hand over", "Alice@Acme.com");
    const r = await jsonRequest(app, "PATCH", `/nests/${nestId}/nodes/${task}`, { assignee: "Bob@Acme.com" }, owner.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
    // When Alice and Bob open My Work
    const forAlice = await myWork(alice);
    const forBob = await myWork(bob);
    // Then the task shows only for Bob, and the upserted row stores Bob's lowercased email
    expect(forBob).toContain(task);
    expect(forAlice).not.toContain(task);
    expect(await storedAssignee(task)).toBe("bob@acme.com");
  });
});

interface Stmt { sql: string; inTx: boolean }

d("PO-2058 migration 129 on Postgres", { timeout: 90_000 }, () => {
  const cleanups: Array<() => Promise<void>> = [];
  let n = 0;

  async function freshSchema() {
    const { Pool } = await import("pg");
    const { PostgresAdapter } = await import("../src/db/adapter.postgres.js");
    const schema = `cnst_po2058a_${process.pid}_${Date.now()}_${n++}`;
    const admin = new Pool({ connectionString: PG_URL });
    await admin.query(`CREATE SCHEMA ${schema}`);
    await admin.end();
    const pool = new Pool({ connectionString: PG_URL, options: `-c search_path=${schema}` });
    const adapter = new PostgresAdapter(pool);
    cleanups.push(async () => {
      await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await adapter.close();
    });
    return adapter;
  }

  /** Every statement the migration sends, and whether it went through a transaction. */
  function recording(inner: DatabaseAdapter, log: Stmt[]): DatabaseAdapter {
    const wrap = (q: Querier, inTx: boolean): Querier =>
      ({
        get: (sql: string, p?: unknown[]) => (log.push({ sql, inTx }), q.get(sql, p as any)),
        all: (sql: string, p?: unknown[]) => (log.push({ sql, inTx }), q.all(sql, p as any)),
        run: (sql: string, p?: unknown[]) => (log.push({ sql, inTx }), q.run(sql, p as any)),
        exec: (sql: string) => (log.push({ sql, inTx }), q.exec(sql)),
      }) as Querier;
    return {
      ...wrap(inner, false),
      dialect: inner.dialect,
      transaction: (fn: (tx: Querier) => Promise<unknown>) => inner.transaction((tx) => fn(wrap(tx, true))),
      close: () => inner.close(),
    } as unknown as DatabaseAdapter;
  }

  async function migrate(db: DatabaseAdapter) {
    const { runPostgresMigrations } = await import("../src/db/migrations.postgres.js");
    await runPostgresMigrations(db);
  }

  async function indexState(db: DatabaseAdapter) {
    return (await db.get<{ valid: boolean; def: string }>(
      `SELECT i.indisvalid AS valid, pg_get_indexdef(i.indexrelid) AS def
         FROM pg_index i
         JOIN pg_class c ON c.oid = i.indexrelid
         JOIN pg_namespace ns ON ns.oid = c.relnamespace
        WHERE ns.nspname = current_schema() AND c.relname = ?`,
      [INDEX],
    )) as { valid: boolean; def: string } | undefined;
  }

  const assigneeOf = async (db: DatabaseAdapter, nodeId: string) =>
    ((await db.get("SELECT assignee FROM node_index WHERE nest_id = ? AND node_id = ?", ["n1", nodeId])) as { assignee: string | null })
      .assignee;

  afterAll(async () => {
    for (const c of cleanups) await c();
  });

  it("EX-7 on Postgres a schema rewound to before 129 boots with idx_node_index_assignee valid, the backfill fills existing rows once, and a second boot builds nothing", async () => {
    // Given a database as it was before migration 129, with a task row and a malformed row
    const db = await freshSchema();
    await migrate(db);
    await db.exec(`DROP INDEX IF EXISTS ${INDEX}`);
    await db.exec("ALTER TABLE node_index DROP COLUMN IF EXISTS assignee");
    await db.run("DELETE FROM schema_migrations WHERE id IN (?, ?)", [MIGRATION, BACKFILL]);
    await db.run("INSERT INTO users (id, email, password_hash) VALUES (?, ?, ?)", ["u1", "owner@acme.com", "h"]);
    await db.run("INSERT INTO nests (id, user_id, name, slug) VALUES (?, ?, ?, ?)", ["n1", "u1", "N", "n"]);
    await db.run("INSERT INTO node_index (nest_id, node_id, frontmatter_json) VALUES (?, ?, ?)", [
      "n1",
      "nodes/old-task",
      JSON.stringify({ title: "Old task", type: "task", metadata: { assignee: "Alice@Acme.com" } }),
    ]);
    await db.run("INSERT INTO node_index (nest_id, node_id, frontmatter_json) VALUES (?, ?, ?)", ["n1", "nodes/broken", "{not json"]);

    // When the server starts: migrations, then the start-up backfill
    const first: Stmt[] = [];
    await migrate(recording(db, first));
    const { backfillNodeIndexAssignee } = await import("../src/db/backfill.js");
    expect(typeof backfillNodeIndexAssignee, "backfillNodeIndexAssignee is exported from src/db/backfill.ts").toBe("function");
    await backfillNodeIndexAssignee(db);

    // Then idx_node_index_assignee is valid on (assignee, nest_id), built online outside any transaction
    const state = await indexState(db);
    expect(state?.valid, INDEX).toBe(true);
    expect(state?.def).toMatch(/\(assignee, nest_id\)/);
    const ddl = first.filter((s) => new RegExp(`\\b${INDEX}\\b`).test(s.sql) && /\bCREATE\s+INDEX\b/i.test(s.sql));
    expect(ddl.length).toBeGreaterThanOrEqual(1);
    for (const s of ddl) {
      expect(s.inTx, s.sql).toBe(false);
      expect(s.sql, s.sql).toMatch(/^\s*CREATE INDEX CONCURRENTLY IF NOT EXISTS \w+[^;]*;?\s*$/);
    }
    // And the existing task row stores the lowercased email; the malformed row is skipped
    expect(await assigneeOf(db, "nodes/old-task")).toBe("alice@acme.com");
    expect(await assigneeOf(db, "nodes/broken")).toBeNull();
    expect(await db.all("SELECT id FROM schema_migrations WHERE id = ?", [MIGRATION])).toHaveLength(1);
    expect(await db.all("SELECT id FROM schema_migrations WHERE id = ?", [BACKFILL])).toHaveLength(1);

    // When the server starts a second time
    await db.run("UPDATE node_index SET assignee = NULL WHERE nest_id = ? AND node_id = ?", ["n1", "nodes/old-task"]);
    const second: Stmt[] = [];
    await migrate(recording(db, second));
    await backfillNodeIndexAssignee(db);
    // Then it builds nothing and the backfill does not run again
    expect(second.filter((s) => /\bCREATE\s+INDEX\b/i.test(s.sql) && new RegExp(`\\b${INDEX}\\b`).test(s.sql))).toEqual([]);
    expect((await indexState(db))?.valid).toBe(true);
    expect(await assigneeOf(db, "nodes/old-task")).toBeNull();
    expect(await db.all("SELECT id FROM schema_migrations WHERE id = ?", [BACKFILL])).toHaveLength(1);
  });
});
