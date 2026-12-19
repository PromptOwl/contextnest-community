/**
 * Migration 124 (Email a nest, rollup 1; PRD §8). Shared by SQLite and
 * Postgres: every statement is IF NOT EXISTS and portable.
 *
 * - nest_email_optouts: a person stopped emails about one nest (unsubscribe,
 *   the Connect modal, context_nest_email).
 * - nest_summaries: the welcome email's summary, per audience (the readable
 *   candidate set), so two people who read the same documents share one.
 * - hootie_asks: one row per counted ask (MCP, REST, the welcome summary). No
 *   text. The durable daily caps (§5.4) count these.
 * - nest_email_log: rollup 1 writes `welcome` rows (the sharer cap and the
 *   send verdict); rollup 2 adds inbound mail, answers and refusals.
 *
 * created_at is written by the code as an ISO timestamp (UTC), so "today"
 * is `created_at >= 'YYYY-MM-DD'` on both databases.
 */
export function emailNestDdl(): string {
  return `
    CREATE TABLE IF NOT EXISTS nest_email_optouts (
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      PRIMARY KEY (nest_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS nest_summaries (
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      audience_key TEXT NOT NULL,
      text TEXT NOT NULL,
      source TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (nest_id, audience_key)
    );
    CREATE TABLE IF NOT EXISTS hootie_asks (
      id TEXT PRIMARY KEY,
      surface TEXT NOT NULL,
      user_id TEXT,
      counted_user_id TEXT,
      nest_id TEXT,
      model TEXT,
      input_tokens INTEGER,
      output_tokens INTEGER,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_hootie_asks_counted ON hootie_asks(counted_user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_hootie_asks_nest ON hootie_asks(nest_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_hootie_asks_created ON hootie_asks(created_at);
    CREATE TABLE IF NOT EXISTS nest_email_log (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      ses_message_id TEXT UNIQUE,
      nest_id TEXT,
      user_id TEXT,
      sharer_id TEXT,
      address_id TEXT,
      thread_root TEXT,
      message_id TEXT,
      subject_sent TEXT,
      verdict TEXT,
      reason TEXT,
      question_text TEXT,
      answer_text TEXT,
      cited_json TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_nest_email_log_sharer ON nest_email_log(sharer_id, kind, created_at);
    CREATE INDEX IF NOT EXISTS idx_nest_email_log_thread ON nest_email_log(address_id, thread_root, created_at);
    CREATE INDEX IF NOT EXISTS idx_nest_email_log_nest ON nest_email_log(nest_id, created_at);
  `;
}

/** Today (UTC) as `YYYY-MM-DD`: the lower bound of "created today" for ISO created_at. */
export function utcDayStart(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}
