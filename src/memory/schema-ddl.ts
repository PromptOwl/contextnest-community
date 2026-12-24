/**
 * Migration 127 (127_memory_rules): Memory rules (PRD "one Memory screen"). The same DDL for
 * SQLite and Postgres. Timestamps are written by the server (no SQL clock
 * defaults), so "today", "this week" and "this month" follow one clock.
 *
 *   memory_rules     one Forget rule: its agent document (node_id), the
 *                    approved config, an edit waiting for review, and its run
 *                    state (epoch, next looks, held verdicts, pause, autopilot,
 *                    the last scheduled slot). running_since is the run lock
 *                    (compare-and-set).
 *   memory_settings  a nest's weekly review budget and monthly cost cap.
 *   memory_events    the ledger the screen counts from: runs, costs,
 *                    decisions, retirements, restores, learn proposals and
 *                    the My Work notices Memory raises.
 *
 * A digest is a deletion request (target_type 'document_archive'); its lines
 * ride the new payload_json column (MEMORY_DELETION_COLUMNS).
 */
export const MEMORY_DDL = `
  CREATE TABLE IF NOT EXISTS memory_rules (
    id TEXT PRIMARY KEY,
    nest_id TEXT NOT NULL,
    node_id TEXT NOT NULL,
    name TEXT NOT NULL,
    author_id TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    config_json TEXT NOT NULL,
    pending_json TEXT,
    state_json TEXT NOT NULL,
    running_since TEXT,
    removed_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_memory_rules_nest ON memory_rules(nest_id);
  CREATE TABLE IF NOT EXISTS memory_settings (
    nest_id TEXT PRIMARY KEY,
    weekly_review_budget INTEGER NOT NULL,
    cost_cap_usd DOUBLE PRECISION NOT NULL,
    cap_hit_at TEXT
  );
  CREATE TABLE IF NOT EXISTS memory_events (
    id TEXT PRIMARY KEY,
    nest_id TEXT NOT NULL,
    rule_id TEXT,
    kind TEXT NOT NULL,
    at TEXT NOT NULL,
    user_id TEXT,
    data_json TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_memory_events_nest ON memory_events(nest_id, kind, at);
  CREATE INDEX IF NOT EXISTS idx_memory_events_user ON memory_events(user_id, kind);
`;

/** Migration 127: a digest's lines on its deletion request; a distill's source nest. */
export const MEMORY_COLUMNS: Array<[table: string, name: string, type: string]> = [
  ["deletion_requests", "payload_json", "TEXT"],
  ["distill_schedules", "source_nest_id", "TEXT"],
];
