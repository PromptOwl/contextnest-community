/**
 * A migration renumbered when its rollup was stacked on development (ids are
 * matched by their full string) must not run again on a database that already
 * applied it under its old id when a re-run is unsafe: 117 adds a column
 * (SQLite has no ADD COLUMN IF NOT EXISTS) and its backfill must run once, or
 * a nest an owner set to ask_owner since would flip back to automatic.
 */
import { describe, it, expect } from "vitest";
import Database from "better-sqlite3";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runMigrations, RENUMBERED_MIGRATIONS } from "../src/db/migrations.js";

const ids = (db: Database.Database) =>
  (db.prepare("SELECT id FROM schema_migrations").all() as Array<{ id: string }>).map((r) => r.id);

describe("renumbered migrations", () => {
  it("117_nest_slack_link_access names the ids it ran under before (109 on its own PR, then 114)", () => {
    expect(RENUMBERED_MIGRATIONS["117_nest_slack_link_access"]).toEqual(["109_nest_slack_link_access", "114_nest_slack_link_access"]);
  });

  for (const old of ["109_nest_slack_link_access", "114_nest_slack_link_access"]) {
    it(`a database that ran it as ${old.slice(0, 3)} boots again without adding the column twice`, () => {
      const db = new Database(":memory:");
      runMigrations(db);
      db.prepare("DELETE FROM schema_migrations WHERE id = '117_nest_slack_link_access'").run();
      db.prepare("INSERT INTO schema_migrations (id) VALUES (?)").run(old);
      expect(() => runMigrations(db)).not.toThrow();
      db.close();
    });
  }

  it("records the new id too, so the status page's migration head is not left behind", () => {
    const db = new Database(":memory:");
    runMigrations(db);
    db.prepare("DELETE FROM schema_migrations WHERE id = '117_nest_slack_link_access'").run();
    db.prepare("INSERT INTO schema_migrations (id) VALUES ('114_nest_slack_link_access')").run();
    runMigrations(db);
    expect(ids(db)).toContain("117_nest_slack_link_access");
    db.close();
  });

  it("a fresh database runs it under the new id", () => {
    const db = new Database(":memory:");
    runMigrations(db);
    expect(ids(db)).toContain("117_nest_slack_link_access");
    expect(ids(db)).not.toContain("114_nest_slack_link_access");
    db.close();
  });

  // 123 needs no RENUMBERED_MIGRATIONS entry: its tables and indexes are IF NOT
  // EXISTS and its column is checked before it is added, so it can run again.
  it("a database that ran the Slack approvals migration as 118 boots again on 123", () => {
    const db = new Database(":memory:");
    runMigrations(db);
    db.prepare("DELETE FROM schema_migrations WHERE id = '123_surface_approval_dms'").run();
    db.prepare("INSERT INTO schema_migrations (id) VALUES ('118_surface_approval_dms')").run();
    expect(() => runMigrations(db)).not.toThrow();
    expect(ids(db)).toContain("123_surface_approval_dms");
    const cols = db.prepare("PRAGMA table_info(surface_settings)").all() as Array<{ name: string }>;
    expect(cols.filter((c) => c.name === "approvals_dm")).toHaveLength(1);
    db.close();
  });

  it("Postgres treats a one-time backfill that ran under an old id as done", () => {
    const pg = readFileSync(join(__dirname, "..", "src", "db", "migrations.postgres.ts"), "utf8");
    expect(pg).toMatch(/Object\.entries\(RENUMBERED_MIGRATIONS\)/);
  });
});
