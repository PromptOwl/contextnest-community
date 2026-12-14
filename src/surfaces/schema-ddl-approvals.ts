/**
 * Approvals in a DM (PO-1762, PRD §A–C, E): one row per DM the Nest app
 * sends a person about a review, on any surface (the install says which).
 *
 * - `review`: a review request with Approve / Request changes / Reject
 *   (A1). `version` is the version its buttons act on (B2);
 *   `conversation_id` and `message_id` (Slack: the IM channel and the
 *   message ts; Teams: the conversation and activity id) let every copy be
 *   updated in place when the review is decided anywhere (C1). One per (review, workspace, person): the unique
 *   index is the send's idempotency.
 * - `summary`: one DM instead of a burst of requests (C3). `open` while its
 *   burst lasts, then `sent`; one `sending`/`open` summary per person and
 *   workspace (unique index), so concurrent requests post one.
 * - `verdict`: the submitter hears the decision (C2). One per (review, link):
 *   a review is decided once, and a repeated event finds the claim taken.
 *
 * The burst count reads these rows, not memory, so several server instances
 * count the same (C3). A decision made from a DM is recorded on its row with
 * the surface's user id (B5).
 *
 * `surface_settings.approvals_dm` is the admin switch "Send approvals to
 * people in Slack" (E1), on by default.
 *
 * One DDL string for both drivers (SQLite migration 121, Postgres parity).
 * It ran as 118_surface_approval_dms on preview builds of its PR. Every
 * statement is IF NOT EXISTS, so a re-run under 121 changes nothing.
 */
export const APPROVAL_DM_KINDS = ["review", "summary", "verdict"] as const;
export const APPROVAL_DM_STATES = ["sending", "open", "sent", "batched", "closed", "failed"] as const;

const list = (xs: readonly string[]) => xs.map((x) => `'${x}'`).join(", ");

export function approvalDmsDdl(now: string): string {
  return `
    CREATE TABLE IF NOT EXISTS surface_approval_dms (
      id TEXT PRIMARY KEY,
      install_id TEXT NOT NULL REFERENCES surface_installs(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN (${list(APPROVAL_DM_KINDS)})),
      review_id TEXT,
      nest_id TEXT,
      node_id TEXT,
      version INTEGER,
      community_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      surface_user_id TEXT NOT NULL,
      link_id TEXT NOT NULL,
      conversation_id TEXT,
      message_id TEXT,
      state TEXT NOT NULL DEFAULT 'sending' CHECK(state IN (${list(APPROVAL_DM_STATES)})),
      outcome TEXT,
      decided_by_user_id TEXT,
      decided_by_surface_user_id TEXT,
      decided_action TEXT,
      decided_at TEXT,
      escalated_at TEXT,
      error TEXT,
      created_at TEXT NOT NULL DEFAULT ${now},
      updated_at TEXT NOT NULL DEFAULT ${now}
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_surface_approval_dms_once
      ON surface_approval_dms(review_id, install_id, community_user_id) WHERE kind = 'review';
    CREATE UNIQUE INDEX IF NOT EXISTS idx_surface_approval_dms_summary_once
      ON surface_approval_dms(community_user_id, install_id) WHERE kind = 'summary' AND state IN ('sending', 'open');
    CREATE UNIQUE INDEX IF NOT EXISTS idx_surface_approval_dms_verdict_once
      ON surface_approval_dms(review_id, link_id) WHERE kind = 'verdict';
    CREATE INDEX IF NOT EXISTS idx_surface_approval_dms_review ON surface_approval_dms(review_id, state);
    CREATE INDEX IF NOT EXISTS idx_surface_approval_dms_user ON surface_approval_dms(community_user_id, kind, created_at);
    CREATE INDEX IF NOT EXISTS idx_surface_approval_dms_link ON surface_approval_dms(link_id, state);
  `;
}

/** The admin switch (E1): [table, column, type]. */
export const APPROVAL_DM_SETTINGS_COLUMN: [string, string, string] = ["surface_settings", "approvals_dm", "INTEGER NOT NULL DEFAULT 1"];

/** Migration 121 parity (Postgres): idempotent, runs on each boot. */
export function approvalDmsPostgres(now: string): string {
  const [t, c, ty] = APPROVAL_DM_SETTINGS_COLUMN;
  return `${approvalDmsDdl(now)}\n    ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS ${c} ${ty};`;
}
