/**
 * Hootie's migration ids were renumbered (108_hootie_batches -> 111 -> 116 -> 118_hootie_batches)
 * so they sit after the ids development and the rollups below take. A fresh database must
 * get the table under the new id, and a preview database that already ran the
 * migration under the OLD id must migrate again without error or data loss.
 */
import { describe, it, expect } from "vitest";
import Database from "better-sqlite3";
import { runMigrations } from "../src/db/migrations";

const ids = (db: Database.Database) =>
  (db.prepare("SELECT id FROM schema_migrations").all() as Array<{ id: string }>).map((r) => r.id);

describe("Hootie migration ids", () => {
  it("a fresh database records 118_hootie_batches and has the table", () => {
    const db = new Database(":memory:");
    runMigrations(db);
    expect(ids(db)).toContain("118_hootie_batches");
    expect(ids(db)).not.toContain("108_hootie_batches");
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='hootie_batches'").get()).toBeTruthy();
    db.close();
  });

  it("a preview database that ran 108_hootie_batches migrates again and keeps its batches", () => {
    const db = new Database(":memory:");
    runMigrations(db);
    // Make it look like a preview build: the old id recorded, the new one not.
    db.prepare("DELETE FROM schema_migrations WHERE id = '118_hootie_batches'").run();
    db.prepare("INSERT INTO schema_migrations (id) VALUES ('108_hootie_batches')").run();
    db.prepare("INSERT INTO hootie_batches (id, user_id, expires_at, items_json) VALUES ('b1', 'u1', 1, '[]')").run();

    expect(() => runMigrations(db)).not.toThrow();
    expect(ids(db)).toContain("118_hootie_batches");
    expect(db.prepare("SELECT id FROM hootie_batches").all()).toEqual([{ id: "b1" }]);
    db.close();
  });
});
