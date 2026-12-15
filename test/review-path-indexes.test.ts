/**
 * Migration 116 (was 113): the inbox, the approve clear-out and the stream use indexes.
 *
 * Every notifications query matches the person with LOWER(user_email), which
 * the old raw-column index could not serve; approve clears a review's inbox
 * rows by subject_id inside the node write lock, with no index at all; and the
 * document stream pages node_versions newest-first with no created_at index.
 * Each was a full table scan that grows with the server's history.
 *
 * The plans are read from SQLite here; the Postgres DDL carries the same three
 * indexes (migration-parity covers the id, the Postgres CI job the DDL).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setupTestEnv, createTestApp } from "./helpers.js";
import { getDb } from "../src/db/client.js";

let env: ReturnType<typeof setupTestEnv>;

beforeAll(async () => {
  env = setupTestEnv();
  await createTestApp("key");
});
afterAll(() => env.cleanup());

async function plan(sql: string, params: unknown[]): Promise<string> {
  const rows = (await getDb().all(`EXPLAIN QUERY PLAN ${sql}`, params as any[])) as Array<{ detail: string }>;
  return rows.map((r) => r.detail).join("\n");
}

describe("migration 116_review_path_indexes", () => {
  it("EX-1: a person's unread inbox is read through the LOWER(user_email) index", async () => {
    const p = await plan(
      `SELECT id FROM notifications n WHERE LOWER(n.user_email) = LOWER(?) AND n.read_at IS NULL ORDER BY n.created_at DESC LIMIT 200`,
      ["Someone@Example.com"],
    );
    expect(p).toContain("USING INDEX idx_notifications_user_lower");
  });

  it("EX-1: mark-all-read uses the same index", async () => {
    const p = await plan(
      "UPDATE notifications SET read_at = ? WHERE LOWER(user_email) = LOWER(?) AND read_at IS NULL",
      ["now", "someone@example.com"],
    );
    expect(p).toContain("idx_notifications_user_lower");
  });

  it("EX-2: approve's clear-out of a review's inbox rows uses the subject index", async () => {
    const p = await plan(
      "UPDATE notifications SET read_at = ? WHERE subject_id = ? AND kind = ? AND read_at IS NULL",
      ["now", "review-1", "review_requested"],
    );
    expect(p).toContain("idx_notifications_subject");
  });

  it("EX-3: the stream's newest-first page walks the created_at index", async () => {
    const p = await plan(
      // Unfiltered newest-first. With a nest filter and no statistics,
      // SQLite's planner prefers idx_versions_node and sorts; Postgres walks
      // idx_versions_created backwards on the real query (audit EXPLAIN).
      `SELECT v.id FROM node_versions v JOIN node_index ni ON ni.nest_id = v.nest_id AND ni.node_id = v.node_id
        ORDER BY v.created_at DESC, v.id DESC LIMIT 20`,
      [],
    );
    expect(p).toContain("idx_versions_created");
    expect(p).not.toContain("USE TEMP B-TREE FOR ORDER BY");
  });

  it("EX-4: the old raw-column index is gone and the migration is recorded once", async () => {
    const names = ((await getDb().all(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name IN ('notifications', 'node_versions')",
      [],
    )) as Array<{ name: string }>).map((r) => r.name);
    expect(names).not.toContain("idx_notifications_user");
    expect(names).toEqual(expect.arrayContaining(["idx_notifications_user_lower", "idx_notifications_subject", "idx_versions_created"]));
    const recorded = (await getDb().all("SELECT id FROM schema_migrations WHERE id = '116_review_path_indexes'", [])) as unknown[];
    expect(recorded).toHaveLength(1);
  });

  it("EX-4: Postgres carries the same indexes and drops the old one, never in the boot transaction", () => {
    const pg = readFileSync(join(__dirname, "..", "src", "db", "migrations.postgres.ts"), "utf8");
    for (const name of ["idx_notifications_user_lower", "idx_notifications_subject", "idx_versions_created"]) {
      expect(pg).toContain(name);
      // A plain build takes a write-blocking lock for the whole build; these
      // tables can be large, so the builds go through the online list
      // (behaviour proven on Postgres in migration-online-indexes.test.ts).
      expect(pg).not.toMatch(new RegExp(`CREATE INDEX IF NOT EXISTS ${name}\\b`));
    }
    expect(pg).toMatch(/replaces: "idx_notifications_user"/);
    expect(pg).not.toMatch(/DROP INDEX IF EXISTS idx_notifications_user\b/);
    expect(pg).not.toMatch(/CREATE INDEX IF NOT EXISTS idx_notifications_user\s/);
  });
});
