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

/**
 * Migration 125 (Email a nest, rollup 2: PRD §8 rollup 2, prd-s4 §8). Shared
 * by SQLite and Postgres. Columns are added by the caller (each dialect
 * checks for the column first); this is the tables and indexes, all
 * IF NOT EXISTS.
 *
 * - nest_email_addresses: one active reply address per (nest, person).
 * - email_prefs: a person's email mode, account-wide (nest_id '') or per nest.
 *   The account row is never 'inherit'. Replaces rollup 1's
 *   nest_email_optouts: an opt-out is a nest row 'off' (C4).
 * - email_batches: one row per gated email (a digest slot or a "needs you"
 *   window). The unique digest slot and the single open window are the races'
 *   guards (prd-s4 §8 Races).
 * - email_days: gated emails sent per person per local day (the cap).
 */
export function emailNestR2Ddl(): string {
  return `
    CREATE TABLE IF NOT EXISTS nest_email_addresses (
      id TEXT PRIMARY KEY,
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      last_used_at TEXT,
      revoked_at TEXT,
      revoked_reason TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_nest_email_addresses_active ON nest_email_addresses(nest_id, user_id) WHERE revoked_at IS NULL;
    CREATE TABLE IF NOT EXISTS email_prefs (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      nest_id TEXT NOT NULL DEFAULT '',
      mode TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, nest_id)
    );
    CREATE TABLE IF NOT EXISTS email_batches (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      local_day TEXT NOT NULL,
      slot INTEGER,
      window_start TEXT,
      due_at TEXT NOT NULL,
      status TEXT NOT NULL,
      skip_reason TEXT,
      claimed_at TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      policy_hash TEXT,
      item_count INTEGER,
      nest_count INTEGER,
      message_id TEXT,
      created_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_email_batches_slot ON email_batches(user_id, kind, local_day, slot) WHERE kind = 'digest';
    CREATE UNIQUE INDEX IF NOT EXISTS idx_email_batches_open_window ON email_batches(user_id) WHERE kind = 'now' AND status = 'open';
    CREATE INDEX IF NOT EXISTS idx_email_batches_due ON email_batches(status, due_at);
    CREATE TABLE IF NOT EXISTS email_days (
      user_id TEXT NOT NULL,
      local_day TEXT NOT NULL,
      sent INTEGER NOT NULL,
      PRIMARY KEY (user_id, local_day)
    );
    CREATE INDEX IF NOT EXISTS idx_notifications_email_state ON notifications(email_state, user_email, created_at);
    CREATE INDEX IF NOT EXISTS idx_sessions_last_active ON sessions(user_id, last_active_at);
  `;
}

/** Columns migration 125 adds: [table, column, type]. */
export const EMAIL_NEST_R2_COLUMNS: Array<[string, string, string]> = [
  ["notifications", "actor_email", "TEXT"],
  ["notifications", "email_class", "TEXT NOT NULL DEFAULT 'none'"],
  ["notifications", "email_state", "TEXT NOT NULL DEFAULT 'none'"],
  ["notifications", "email_batch_id", "TEXT"],
  ["notifications", "emailed_at", "TEXT"],
  ["users", "time_zone", "TEXT"],
  ["users", "time_zone_source", "TEXT"],
  ["sessions", "last_active_at", "TEXT"],
  ["nests", "email_replies", "INTEGER NOT NULL DEFAULT 1"],
];

/** The server setting that holds when the gate started: rows older than it are never emailed (prd-s4 §8). */
export const EMAIL_GATE_SINCE_SETTING = "EMAIL_GATE_SINCE";

/**
 * Data steps of migration 125, both dialects, idempotent: record when the
 * gate started (once), and move rollup 1's opt-outs into email_prefs as
 * per-nest 'off' rows (C4), so there is one store for a person's email
 * choices.
 */
export function emailNestR2Data(nowIso: string): Array<{ sql: string; params: unknown[] }> {
  return [
    {
      sql: "INSERT INTO server_settings (key, value, env_at_write, updated_at) VALUES (?, ?, NULL, ?) ON CONFLICT (key) DO NOTHING",
      params: [EMAIL_GATE_SINCE_SETTING, nowIso, nowIso],
    },
    {
      sql: `INSERT INTO email_prefs (user_id, nest_id, mode, updated_at)
              SELECT user_id, nest_id, 'off', created_at FROM nest_email_optouts WHERE 1 = 1
              ON CONFLICT (user_id, nest_id) DO NOTHING`,
      params: [],
    },
    // Only rows now held in email_prefs: an opt-out written after the copy stays for the next boot (N-9).
    {
      sql: `DELETE FROM nest_email_optouts WHERE EXISTS (
              SELECT 1 FROM email_prefs p WHERE p.user_id = nest_email_optouts.user_id AND p.nest_id = nest_email_optouts.nest_id)`,
      params: [],
    },
  ];
}

/** The service desk's tables (migration 131): purged with their nest. */
export const SERVICE_DESK_TABLES = ["service_request_assets", "service_request_messages", "service_requests", "service_desk_held", "service_desks"];

/**
 * The email rows that go with a deleted nest or person (SF-4): inbound
 * questions and answers, reply addresses, email choices, and the gate's
 * batches and day counts. Run inside the delete's own transaction.
 */
export async function purgeEmailRows(
  tx: { run: (sql: string, params: string[]) => Promise<unknown> },
  of: { nestId: string } | { userId: string },
): Promise<void> {
  if ("nestId" in of) {
    for (const t of ["nest_email_log", "nest_email_addresses", "email_prefs", ...SERVICE_DESK_TABLES]) await tx.run(`DELETE FROM ${t} WHERE nest_id = ?`, [of.nestId]);
    return;
  }
  for (const t of ["nest_email_log", "nest_email_addresses", "email_prefs", "email_batches", "email_days"]) await tx.run(`DELETE FROM ${t} WHERE user_id = ?`, [of.userId]);
}

/**
 * Migration 131 (Service desk back end). Shared by SQLite and Postgres:
 * every statement is IF NOT EXISTS and portable. The request itself is a task
 * node (`nodes/requests/sr-<n>`) on the "Service requests" board; these
 * tables hold what the node doesn't: the mail side.
 *
 * - service_desks: one row per nest that has turned the desk on (or set it
 *   up): the intake address (`help@<intake_slug>.<domain>`, the slug unique
 *   server-wide), who may email it, whether email text is stored (D1), the
 *   auto-acknowledgement, the two response targets, and the board it made.
 * - service_requests: SR-<n> → its node, requester, subject, and the SLA
 *   clock (kind first|next, due, minutes left while paused).
 * - service_request_messages: the thread — customer mail, the
 *   acknowledgement, team replies, internal notes, and events. The mail's
 *   Message-ID is what a later reply threads on. `body` is null when the
 *   nest doesn't store email text.
 * - service_desk_held: mail from a sender outside the domain list, or that
 *   failed DMARC: never a request until a person accepts it, never dropped
 *   silently.
 */
export function serviceDeskDdl(): string {
  return `
    CREATE TABLE IF NOT EXISTS service_desks (
      nest_id TEXT PRIMARY KEY REFERENCES nests(id) ON DELETE CASCADE,
      enabled INTEGER NOT NULL DEFAULT 0,
      intake_slug TEXT NOT NULL,
      senders TEXT NOT NULL DEFAULT 'any',
      domains_json TEXT NOT NULL DEFAULT '[]',
      store_text INTEGER NOT NULL DEFAULT 1,
      auto_ack INTEGER NOT NULL DEFAULT 1,
      first_reply_minutes INTEGER NOT NULL DEFAULT 240,
      next_reply_minutes INTEGER NOT NULL DEFAULT 540,
      board_id TEXT,
      updated_by TEXT,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_service_desks_slug ON service_desks(intake_slug);
    CREATE TABLE IF NOT EXISTS service_requests (
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      number INTEGER NOT NULL,
      node_id TEXT NOT NULL,
      requester_email TEXT NOT NULL,
      requester_name TEXT,
      subject TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      first_reply_at TEXT,
      last_customer_at TEXT,
      sla_kind TEXT,
      sla_due_at TEXT,
      sla_paused_minutes INTEGER,
      PRIMARY KEY (nest_id, number)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_service_requests_node ON service_requests(nest_id, node_id);
    CREATE TABLE IF NOT EXISTS service_request_messages (
      id TEXT PRIMARY KEY,
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      number INTEGER NOT NULL,
      kind TEXT NOT NULL,
      author TEXT,
      body TEXT,
      meta_json TEXT,
      message_id TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_sr_messages_thread ON service_request_messages(nest_id, number, created_at);
    CREATE INDEX IF NOT EXISTS idx_sr_messages_mid ON service_request_messages(nest_id, message_id);
    CREATE TABLE IF NOT EXISTS service_desk_held (
      id TEXT PRIMARY KEY,
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      from_email TEXT NOT NULL,
      from_name TEXT,
      subject TEXT,
      body TEXT,
      meta_json TEXT,
      message_id TEXT,
      refs TEXT,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'held',
      request_number INTEGER,
      decided_by TEXT,
      decided_at TEXT,
      received_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_service_desk_held_nest ON service_desk_held(nest_id, status, received_at);
    -- Images kept from a request's email: served only to people added to the nest.
    CREATE TABLE IF NOT EXISTS service_request_assets (
      nest_id TEXT NOT NULL REFERENCES nests(id) ON DELETE CASCADE,
      asset_name TEXT NOT NULL,
      number INTEGER NOT NULL,
      PRIMARY KEY (nest_id, asset_name)
    );
    -- One held row per message: a redelivered mail is not held twice.
    CREATE UNIQUE INDEX IF NOT EXISTS idx_service_desk_held_mid ON service_desk_held(nest_id, message_id);
    CREATE INDEX IF NOT EXISTS idx_service_desk_held_sender ON service_desk_held(nest_id, from_email, received_at);
  `;
}
