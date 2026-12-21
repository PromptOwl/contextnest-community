/**
 * Migration 113 on Postgres: the review-path indexes are built online.
 *
 * Red-team finding on PO-1685: the three index builds and the DROP INDEX ran
 * inside the boot's multi-statement transaction, which held ACCESS EXCLUSIVE
 * on `notifications` and SHARE on `node_versions` for the whole build (about
 * 42 s on 2M + 1M rows). They now run as single statements, CONCURRENTLY,
 * outside any transaction.
 *
 * GATED on TEST_DATABASE_URL like db-postgres.test.ts (the CI Postgres job
 * finds this file by that name). Each test boots into its own schema.
 */
import { describe, it, expect, afterAll } from "vitest";
import type { DatabaseAdapter, Querier } from "../src/db/adapter.js";

const URL = process.env.TEST_DATABASE_URL;
const d = URL ? describe : describe.skip;

const NEW_INDEXES = ["idx_versions_created", "idx_notifications_user_lower", "idx_notifications_subject"];
const OLD_INDEX = "idx_notifications_user";
const touches113 = (sql: string) => [...NEW_INDEXES, OLD_INDEX].some((n) => new RegExp(`\\b${n}\\b`).test(sql));

interface Stmt { sql: string; inTx: boolean }

d("migration 113 builds its indexes online (Postgres)", { timeout: 90_000 }, () => {
  const cleanups: Array<() => Promise<void>> = [];
  let n = 0;

  async function freshSchema(extraOptions = "") {
    const { Pool } = await import("pg");
    const { PostgresAdapter } = await import("../src/db/adapter.postgres.js");
    const schema = `cnst_online_${process.pid}_${Date.now()}_${n++}`;
    const admin = new Pool({ connectionString: URL });
    await admin.query(`CREATE SCHEMA ${schema}`);
    await admin.end();
    const pool = new Pool({ connectionString: URL, options: `-c search_path=${schema} ${extraOptions}`.trim() });
    const adapter = new PostgresAdapter(pool);
    cleanups.push(async () => {
      await pool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await adapter.close();
    });
    return adapter;
  }

  /** Every statement the migration sends, and whether it went through a transaction. */
  function recording(inner: DatabaseAdapter, log: Stmt[], failOn?: (sql: string) => boolean): DatabaseAdapter {
    const wrap = (q: Querier, inTx: boolean): Querier => {
      const note = (sql: string) => {
        log.push({ sql, inTx });
        if (failOn?.(sql)) throw new Error("injected failure");
      };
      return {
        get: (sql, p) => (note(sql), q.get(sql, p)),
        all: (sql, p) => (note(sql), q.all(sql, p)),
        run: (sql, p) => (note(sql), q.run(sql, p)),
        exec: (sql) => (note(sql), q.exec(sql)),
      } as Querier;
    };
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

  async function indexes(db: DatabaseAdapter): Promise<Record<string, { valid: boolean; unique: boolean }>> {
    const rows = await db.all<{ name: string; valid: boolean; uniq: boolean }>(
      `SELECT c.relname AS name, i.indisvalid AS valid, i.indisunique AS uniq
         FROM pg_index i
         JOIN pg_class c ON c.oid = i.indexrelid
         JOIN pg_namespace ns ON ns.oid = c.relnamespace
        WHERE ns.nspname = current_schema() AND c.relname LIKE 'idx_%'`,
    );
    return Object.fromEntries(rows.map((r) => [r.name, { valid: r.valid, unique: r.uniq }]));
  }

  /** Put a migrated schema back to how it looked before migration 113. */
  async function rewindTo112(db: DatabaseAdapter) {
    for (const name of NEW_INDEXES) await db.exec(`DROP INDEX IF EXISTS ${name}`);
    await db.exec(`CREATE INDEX IF NOT EXISTS ${OLD_INDEX} ON notifications(user_email, read_at, created_at)`);
  }

  afterAll(async () => {
    for (const c of cleanups) await c();
  });

  it("EX-5: no 113 index statement runs in a transaction or shares a round trip with another statement", async () => {
    const db = await freshSchema();
    const log: Stmt[] = [];
    await migrate(recording(db, log));

    const stmts = log.filter((s) => touches113(s.sql) && /\b(CREATE|DROP)\s+INDEX\b/i.test(s.sql));
    expect(stmts.length).toBeGreaterThanOrEqual(NEW_INDEXES.length);
    for (const s of stmts) {
      expect(s.inTx, s.sql).toBe(false);
      expect(s.sql, s.sql).toMatch(/^\s*(CREATE|DROP) INDEX CONCURRENTLY IF (NOT )?EXISTS \w+[^;]*;?\s*$/);
    }
    const got = await indexes(db);
    for (const name of NEW_INDEXES) expect(got[name]?.valid, name).toBe(true);
    expect(got[OLD_INDEX]).toBeUndefined();
  });

  it("EX-6: an INVALID index left by an interrupted build is dropped and rebuilt", async () => {
    const db = await freshSchema();
    await migrate(db);
    // A failed concurrent build leaves an INVALID index behind under the same
    // name. A unique build over duplicate rows is the repeatable way to get one.
    await db.run("INSERT INTO users (id, email, password_hash) VALUES ('u1', 'a@example.com', 'h')");
    await db.run("INSERT INTO nests (id, user_id, name, slug) VALUES ('n1', 'u1', 'N', 'n')");
    for (const id of ["a", "b"]) {
      await db.run(
        "INSERT INTO notifications (id, nest_id, user_email, kind, subject_id, message, created_at) VALUES (?, 'n1', 'a@example.com', 'k', 'same', 'm', 'now')",
        [id],
      );
    }
    await db.exec("DROP INDEX idx_notifications_subject");
    await expect(db.exec("CREATE UNIQUE INDEX CONCURRENTLY idx_notifications_subject ON notifications(subject_id)")).rejects.toThrow();
    expect((await indexes(db)).idx_notifications_subject).toEqual({ valid: false, unique: true });

    await migrate(db);

    expect((await indexes(db)).idx_notifications_subject).toEqual({ valid: true, unique: false });
  });

  it("EX-7: the old index is dropped only after its replacement is valid", async () => {
    const db = await freshSchema();
    await migrate(db);
    await rewindTo112(db);

    // The replacement fails to build: the old index must still be there.
    const failed: Stmt[] = [];
    await expect(
      migrate(recording(db, failed, (sql) => /CREATE INDEX CONCURRENTLY[^;]*idx_notifications_user_lower/.test(sql))),
    ).rejects.toThrow("injected failure");
    expect((await indexes(db))[OLD_INDEX]?.valid).toBe(true);
    expect(failed.some((s) => /DROP INDEX[^;]*\bidx_notifications_user\b/.test(s.sql))).toBe(false);

    // The next boot finishes the job, in order.
    const log: Stmt[] = [];
    await migrate(recording(db, log));
    const created = log.findIndex((s) => /CREATE INDEX CONCURRENTLY[^;]*idx_notifications_user_lower/.test(s.sql));
    const dropped = log.findIndex((s) => /DROP INDEX CONCURRENTLY[^;]*\bidx_notifications_user\b/.test(s.sql));
    expect(created).toBeGreaterThanOrEqual(0);
    expect(dropped).toBeGreaterThan(created);
    const got = await indexes(db);
    expect(got.idx_notifications_user_lower?.valid).toBe(true);
    expect(got[OLD_INDEX]).toBeUndefined();
  });

  it("EX-8: a boot on an up-to-date database builds and drops nothing", async () => {
    const db = await freshSchema();
    await migrate(db);
    const log: Stmt[] = [];
    await migrate(recording(db, log));
    expect(log.filter((s) => /\b(CREATE|DROP)\s+INDEX\b/i.test(s.sql) && touches113(s.sql))).toEqual([]);
  });

  it("EX-9: two instances booting at once both come up with valid indexes", async () => {
    const db = await freshSchema();
    await migrate(db);
    await rewindTo112(db);
    await Promise.all([migrate(db), migrate(db)]);
    const got = await indexes(db);
    for (const name of NEW_INDEXES) expect(got[name]?.valid, name).toBe(true);
    expect(got[OLD_INDEX]).toBeUndefined();
  });

  // Rollup 3 G2 check: the lock's transaction sits idle while the migration
  // works on other connections. A server-side idle-in-transaction timeout
  // used to kill it mid-boot, failing the boot after the work was done.
  it("EX-10: a boot survives idle_in_transaction_session_timeout shorter than the migration", async () => {
    const db = await freshSchema("-c idle_in_transaction_session_timeout=300");
    await migrate(db);
    const got = await indexes(db);
    for (const name of NEW_INDEXES) expect(got[name]?.valid, name).toBe(true);
  });
});

// Not gated: a pool of one deadlocks the boot (the lock holds the only
// connection), so the setting is refused with a clear message instead.
describe("DB_POOL_MAX", () => {
  it("below 2 is refused at startup, with the reason", async () => {
    const { config } = await import("../src/config.js");
    const prev = process.env.DB_POOL_MAX;
    try {
      process.env.DB_POOL_MAX = "1";
      expect(() => config.DB_POOL_MAX).toThrow(/at least 2/);
      process.env.DB_POOL_MAX = "2";
      expect(config.DB_POOL_MAX).toBe(2);
    } finally {
      if (prev === undefined) delete process.env.DB_POOL_MAX;
      else process.env.DB_POOL_MAX = prev;
    }
  });
});
