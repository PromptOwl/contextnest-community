/**
 * PO-2058 item 1 on Postgres: the document list and context_list show the
 * same rows, and migration 128_node_versions_read_index builds
 * idx_versions_read online and drops idx_versions_node.
 *
 * GATED: runs only when TEST_DATABASE_URL points at a reachable PostgreSQL
 * (the CI "Unit tests (Postgres)" job finds this file by that name). The app
 * runs in its own schema through the TEST_SUITE_PG_URL switch in helpers.ts;
 * the migration tests boot into schemas of their own. Without the variable
 * every test skips.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { DatabaseAdapter, Querier } from "../src/db/adapter.js";
import { setupTestEnv, createTestApp } from "./helpers.js";
import { buildFixture, listRows, contextList, listLine, DOC_A, DOC_B, DOC_C, MAIL, type Fixture } from "./node-versions-read-index-fixture.js";

const PG_URL = process.env.TEST_DATABASE_URL;
const d = PG_URL ? describe : describe.skip;

const MIGRATION = "128_node_versions_read_index";
const NEW_INDEX = "idx_versions_read";
const OLD_INDEX = "idx_versions_node";
const touches128 = (sql: string) => [NEW_INDEX, OLD_INDEX].some((n) => new RegExp(`\\b${n}\\b`).test(sql));

d("PO-2058 on Postgres: the document list and context_list", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;
  let fx: Fixture;

  beforeAll(async () => {
    process.env.TEST_SUITE_PG_URL = PG_URL;
    env = setupTestEnv();
    app = await createTestApp("key", { ownerEmail: MAIL.owner });
    fx = await buildFixture(app);
  }, 120_000);

  afterAll(async () => {
    await env?.cleanup();
    delete process.env.TEST_SUITE_PG_URL;
  });

  it("EX-1 on Postgres the document list shows the same status, author, collaborators and last editor for each row", async () => {
    const { getDb } = await import("../src/db/client.js");
    expect(getDb().dialect).toBe("postgres");
    // Given the nest; When a person opens the document list
    const rows = await listRows(app, fx);
    // Then each row shows what it showed before the change
    expect(rows[DOC_A]).toMatchObject({
      status: "pending_review",
      author: MAIL.alice,
      collaborators: [MAIL.bob, MAIL.carol, MAIL.owner],
      version: 5,
      approvedVersion: 4,
      last_edit: { version: 5, edited_by: MAIL.carol },
    });
    expect(rows[DOC_B]).toMatchObject({
      status: "published",
      author: MAIL.alice,
      collaborators: [MAIL.owner],
      approvedVersion: 2,
      last_edit: { version: 2, edited_by: MAIL.owner },
    });
    expect(rows[DOC_C]).toMatchObject({
      status: "draft",
      author: MAIL.alice,
      collaborators: [MAIL.bob, MAIL.dave],
      approvedVersion: null,
      last_edit: { version: 2, edited_by: MAIL.bob },
    });
    for (const id of [DOC_A, DOC_B, DOC_C]) expect(JSON.stringify(rows[id].collaborators)).not.toContain("system:");
  });

  it("EX-2 on Postgres context_list returns the same last_edit for each document", async () => {
    // Given the same nest; When an agent calls context_list
    const text = await contextList(app, fx);
    // Then each document names the writer of its approved version
    expect(listLine(text, "Doc A")).toMatch(new RegExp(`· edited by ${MAIL.owner} via test, \\d{4}-\\d{2}-\\d{2}$`));
    expect(listLine(text, "Doc B")).toMatch(new RegExp(`· edited by ${MAIL.owner} via test, \\d{4}-\\d{2}-\\d{2}$`));
    expect(listLine(text, "Doc C")).not.toContain("edited by");
    expect(text).not.toContain(MAIL.carol);
    expect(text).not.toContain("system:");
  });
});

interface Stmt { sql: string; inTx: boolean }

d("PO-2058 migration 128 on Postgres", { timeout: 90_000 }, () => {
  const cleanups: Array<() => Promise<void>> = [];
  let n = 0;

  async function freshSchema() {
    const { Pool } = await import("pg");
    const { PostgresAdapter } = await import("../src/db/adapter.postgres.js");
    const schema = `cnst_po2058_${process.pid}_${Date.now()}_${n++}`;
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

  async function indexes(db: DatabaseAdapter): Promise<Record<string, { valid: boolean; def: string }>> {
    const rows = await db.all<{ name: string; valid: boolean; def: string }>(
      `SELECT c.relname AS name, i.indisvalid AS valid, pg_get_indexdef(i.indexrelid) AS def
         FROM pg_index i
         JOIN pg_class c ON c.oid = i.indexrelid
         JOIN pg_namespace ns ON ns.oid = c.relnamespace
        WHERE ns.nspname = current_schema() AND c.relname LIKE 'idx_versions_%'`,
    );
    return Object.fromEntries(rows.map((r) => [r.name, { valid: r.valid, def: r.def }]));
  }

  /** Put a migrated schema back to how it looked before migration 128. */
  async function rewindTo127(db: DatabaseAdapter) {
    await db.exec(`DROP INDEX IF EXISTS ${NEW_INDEX}`);
    await db.exec(`CREATE INDEX IF NOT EXISTS ${OLD_INDEX} ON node_versions(nest_id, node_id)`);
    await db.run("DELETE FROM schema_migrations WHERE id = ?", [MIGRATION]);
  }

  afterAll(async () => {
    for (const c of cleanups) await c();
  });

  it("EX-3 on Postgres a database rewound to before 128 boots with idx_versions_read valid and idx_versions_node gone, and a second boot builds and drops nothing", async () => {
    // Given a database as it was before migration 128
    const db = await freshSchema();
    await migrate(db);
    await rewindTo127(db);
    expect((await indexes(db))[OLD_INDEX]?.valid).toBe(true);

    // When the server starts
    const first: Stmt[] = [];
    await migrate(recording(db, first));

    // Then idx_versions_read is valid on the five columns and idx_versions_node is gone,
    // built and dropped online: outside any transaction, one statement each
    const got = await indexes(db);
    expect(got[NEW_INDEX]?.valid, NEW_INDEX).toBe(true);
    expect(got[NEW_INDEX].def).toMatch(/\(nest_id, node_id, version, author, status\)/);
    expect(got[OLD_INDEX]).toBeUndefined();
    const ddl = first.filter((s) => touches128(s.sql) && /\b(CREATE|DROP)\s+INDEX\b/i.test(s.sql));
    expect(ddl.length).toBeGreaterThanOrEqual(2);
    for (const s of ddl) {
      expect(s.inTx, s.sql).toBe(false);
      expect(s.sql, s.sql).toMatch(/^\s*(CREATE|DROP) INDEX CONCURRENTLY IF (NOT )?EXISTS \w+[^;]*;?\s*$/);
    }
    const created = first.findIndex((s) => /CREATE INDEX CONCURRENTLY[^;]*\bidx_versions_read\b/.test(s.sql));
    const dropped = first.findIndex((s) => /DROP INDEX CONCURRENTLY[^;]*\bidx_versions_node\b/.test(s.sql));
    expect(created).toBeGreaterThanOrEqual(0);
    expect(dropped).toBeGreaterThan(created);
    expect(await db.all("SELECT id FROM schema_migrations WHERE id = ?", [MIGRATION])).toHaveLength(1);

    // And a second boot builds and drops nothing
    const second: Stmt[] = [];
    await migrate(recording(db, second));
    expect(second.filter((s) => /\b(CREATE|DROP)\s+INDEX\b/i.test(s.sql) && touches128(s.sql))).toEqual([]);
    expect((await indexes(db))[NEW_INDEX]?.valid).toBe(true);
  });
});
