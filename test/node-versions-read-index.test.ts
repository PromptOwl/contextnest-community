/**
 * PO-2058 item 1: migration 128_node_versions_read_index replaces
 * idx_versions_node with idx_versions_read ON node_versions(nest_id, node_id,
 * version, author, status), so the document list's display-status, last-editor
 * and authorship reads are served from the index alone.
 *
 * EX-1 and EX-2 pin what the list and context_list show today: they pass
 * before and after the change. EX-3 and the plan row fail until it lands.
 * The Postgres twin is node-versions-read-index-postgres.test.ts.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setupTestEnv, createTestApp, jsonRequest } from "./helpers.js";
import { getDb } from "../src/db/client.js";
import { runMigrations } from "../src/db/migrations.js";
import { buildFixture, listRows, contextList, listLine, DOC_A, DOC_B, DOC_C, MAIL, type Fixture } from "./node-versions-read-index-fixture.js";

const MIGRATION = "128_node_versions_read_index";
const READ_COLUMNS = ["nest_id", "node_id", "version", "author", "status"];

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let fx: Fixture;

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key", { ownerEmail: MAIL.owner });
  fx = await buildFixture(app);
}, 120_000);
afterAll(() => env.cleanup());

describe("PO-2058 node_versions read index: the document list and context_list", () => {
  it("EX-1 the document list shows the same status, author, collaborators and last editor for each row", async () => {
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
    // And the single-document read agrees with its row
    for (const id of [DOC_A, DOC_C]) {
      const one = await jsonRequest(app, "GET", `/nests/${fx.nestId}/nodes/${id}`, undefined, fx.owner.apiKey);
      expect(one.status).toBe(200);
      const node = one.data.node ?? one.data;
      expect({ author: node.author, collaborators: node.collaborators }).toEqual({
        author: rows[id].author,
        collaborators: rows[id].collaborators,
      });
    }
  });

  it("EX-2 context_list returns the same last_edit for each document", async () => {
    // Given the same nest; When an agent calls context_list
    const text = await contextList(app, fx);
    // Then each document names the writer of the version it is served (the
    // approved one), never the pending draft, the bump row or a hidden draft
    expect(listLine(text, "Doc A")).toMatch(new RegExp(`· edited by ${MAIL.owner} via test, \\d{4}-\\d{2}-\\d{2}$`));
    expect(listLine(text, "Doc B")).toMatch(new RegExp(`· edited by ${MAIL.owner} via test, \\d{4}-\\d{2}-\\d{2}$`));
    expect(listLine(text, "Doc C")).not.toContain("edited by");
    expect(text).not.toContain(MAIL.carol);
    expect(text).not.toContain("system:");
  });
});

describe("PO-2058 migration 128_node_versions_read_index", () => {
  const indexNames = (db: Database.Database) =>
    (db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'node_versions'").all() as Array<{ name: string }>).map((r) => r.name);
  const indexColumns = (db: Database.Database, name: string) =>
    (db.prepare(`PRAGMA index_info(${name})`).all() as Array<{ name: string }>).map((c) => c.name);
  const recorded = (db: Database.Database) =>
    db.prepare("SELECT id FROM schema_migrations WHERE id = ?").all(MIGRATION);

  it("EX-3 a database before the migration gets idx_versions_read and loses idx_versions_node, and 128 is recorded once", () => {
    // Given a database as it was before migration 128
    const db = new Database(":memory:");
    runMigrations(db);
    db.exec("DROP INDEX IF EXISTS idx_versions_read");
    db.exec("CREATE INDEX IF NOT EXISTS idx_versions_node ON node_versions(nest_id, node_id)");
    db.prepare("DELETE FROM schema_migrations WHERE id = ?").run(MIGRATION);
    // When the server starts (twice: the second boot must change nothing)
    runMigrations(db);
    runMigrations(db);
    // Then the read index exists with its columns, the old one is gone, and 128 is recorded once
    const names = indexNames(db);
    expect(names).toContain("idx_versions_read");
    expect(names).not.toContain("idx_versions_node");
    expect(indexColumns(db, "idx_versions_read")).toEqual(READ_COLUMNS);
    expect(recorded(db)).toHaveLength(1);
    db.close();
  });

  it("EX-3 a fresh database has idx_versions_read and no idx_versions_node", () => {
    const db = new Database(":memory:");
    runMigrations(db);
    expect(indexNames(db)).toContain("idx_versions_read");
    expect(indexNames(db)).not.toContain("idx_versions_node");
    expect(recorded(db)).toHaveLength(1);
    db.close();
  });

  it("EX-3 Postgres builds idx_versions_read online, replaces idx_versions_node, and never creates idx_versions_node in the DDL", () => {
    const pg = readFileSync(join(__dirname, "..", "src", "db", "migrations.postgres.ts"), "utf8");
    // The ONLINE_INDEXES entry: built CONCURRENTLY, and the old index dropped only once it is valid
    const entry = pg.match(/\{[^{}]*name:\s*"idx_versions_read"[^{}]*\}/)?.[0];
    expect(entry, "ONLINE_INDEXES has an idx_versions_read entry").toBeTruthy();
    expect(entry).toMatch(/on:\s*"node_versions\(nest_id, node_id, version, author, status\)"/);
    expect(entry).toMatch(/replaces:\s*"idx_versions_node"/);
    // Never a plain build in the boot transaction, and no DDL that brings the old index back
    expect(pg).not.toMatch(/CREATE INDEX (IF NOT EXISTS )?idx_versions_read\b/);
    expect(pg).not.toMatch(/CREATE INDEX (IF NOT EXISTS )?idx_versions_node\b/);
    // The id is seeded as historical, like every SQLite id the DDL already covers
    const historical = pg.match(/HISTORICAL_MIGRATIONS\s*=\s*\[([\s\S]*?)\]/)?.[1] ?? "";
    expect(historical).toContain(`"${MIGRATION}"`);
  });
});

/** SQLite's plan for `sql`, one step per line. */
async function plan(sql: string, params: unknown[]): Promise<string> {
  const rows = (await getDb().all(`EXPLAIN QUERY PLAN ${sql}`, params as any[])) as Array<{ detail: string }>;
  return rows.map((r) => r.detail).join("\n");
}

function expectReadIndex(p: string) {
  expect(p).toContain("COVERING INDEX idx_versions_read");
  expect(p).not.toContain("idx_versions_node");
  // No full table scan of node_versions under either name it goes by.
  expect(p).not.toMatch(/\bSCAN (node_versions|nv)\b(?! USING)/);
}

// Copies of the list's three reads (version-service getDisplayState and
// getLatestVersionAttributions, nodes/service resolveAuthorship). The change
// keeps their text; the plan is what moves.
describe("PO-2058 the list reads use idx_versions_read", () => {
  it("EX-1 the display-status, last-editor and authorship reads use the covering index idx_versions_read", async () => {
    const nest = fx.nestId;
    // getDisplayState: the latest version and its status per node
    expectReadIndex(
      await plan(
        `SELECT nv.node_id, nv.version, nv.status
           FROM node_versions nv
           JOIN (SELECT node_id, MAX(version) AS max_version
                   FROM node_versions WHERE nest_id = ? GROUP BY node_id) latest
             ON latest.node_id = nv.node_id AND latest.max_version = nv.version
          WHERE nv.nest_id = ?`,
        [nest, nest],
      ),
    );
    // getLatestVersionAttributions: the latest real edit per node
    expectReadIndex(
      await plan(
        `SELECT nv.node_id, nv.version, nv.author, nv.created_at, nv.change_note, nv.status,
                nv.client_json, sa.name AS system_name
           FROM node_versions nv
           JOIN (SELECT node_id, MAX(version) AS v
                   FROM node_versions
                  WHERE nest_id = ? AND node_id IN (?, ?, ?)
                    AND author NOT LIKE ? ESCAPE '\\'
                  GROUP BY node_id) latest
             ON latest.node_id = nv.node_id AND latest.v = nv.version
           LEFT JOIN users u ON u.email = nv.author
           LEFT JOIN system_accounts sa ON sa.user_id = u.id
          WHERE nv.nest_id = ?`,
        [nest, DOC_A, DOC_B, DOC_C, "system:auto-publish:%", nest],
      ),
    );
    // resolveAuthorship: the list path and the single-node path
    expectReadIndex(
      await plan(
        `SELECT node_id, author, MIN(version) AS first_version
           FROM node_versions
          WHERE nest_id = ?
            AND author IS NOT NULL AND author NOT LIKE 'system:%'
          GROUP BY node_id, author`,
        [nest],
      ),
    );
    expectReadIndex(
      await plan(
        `SELECT node_id, author, MIN(version) AS first_version
           FROM node_versions
          WHERE nest_id = ? AND node_id = ?
            AND author IS NOT NULL AND author NOT LIKE 'system:%'
          GROUP BY node_id, author`,
        [nest, DOC_A],
      ),
    );
  });
});
