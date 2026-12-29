/**
 * po-1223: migration 132 rebuilds message_reactions on SQLite. It keeps every
 * row, and a stop halfway leaves the old table, so the next start finishes it.
 */
import { expect, it } from "vitest";
import Database from "better-sqlite3";
import { runMigrations } from "../src/db/migrations.js";

const ID = "132_message_reactions_doc_targets";

it("migration 132 stopped halfway loses no reaction, and the next start completes it", () => {
  const db = new Database(":memory:");
  runMigrations(db);
  // Back to the table as migration 132 finds it, with one reaction.
  db.pragma("foreign_keys = OFF");
  db.exec(`
    DROP TABLE message_reactions;
    CREATE TABLE message_reactions (
      nest_id TEXT NOT NULL, node_id TEXT NOT NULL, thread_id TEXT NOT NULL, comment_id TEXT NOT NULL,
      emoji TEXT NOT NULL, user_id TEXT NOT NULL, author TEXT NOT NULL, client_json TEXT, created_at TEXT NOT NULL,
      PRIMARY KEY (comment_id, emoji, user_id)
    );
    INSERT INTO message_reactions VALUES ('n', 'nodes/channels/ops', 't', 'c', '👍', 'u', 'u@x.test', NULL, '2026-12-01');
    DELETE FROM schema_migrations WHERE id = '${ID}';
  `);
  const applied = () => !!db.prepare("SELECT 1 FROM schema_migrations WHERE id = ?").get(ID);
  const rows = () => db.prepare("SELECT comment_id, emoji, user_id FROM message_reactions").all();
  const reaction = [{ comment_id: "c", emoji: "👍", user_id: "u" }];

  // Stop after the old table is dropped, before the new one takes its name.
  const exec = db.exec.bind(db);
  db.exec = (sql: string) => {
    const [before, rename] = sql.split("ALTER TABLE message_reactions_new");
    exec(before);
    if (rename) throw new Error("stopped");
    return db;
  };
  expect(() => runMigrations(db)).toThrow("stopped");
  db.exec = exec;
  expect(applied()).toBe(false);
  expect(rows()).toEqual(reaction);

  runMigrations(db);
  expect(applied()).toBe(true);
  expect(rows()).toEqual(reaction);
  expect(db.prepare("SELECT name FROM pragma_table_info('message_reactions') WHERE name = 'version'").all()).toHaveLength(1);
  db.close();
});
