/**
 * Personal DMs (PO-2195): one row per assignment, comment or mention DM, or
 * per burst summary, on any surface. The same shape as surface_approval_dms,
 * so services/dm-delivery.ts counts and folds bursts for both.
 *
 * - `item`: one inbox row sent to one linked account. The unique index is the
 *   send's idempotency.
 * - `summary`: one DM instead of a burst; one `sending`/`open` summary per
 *   person and workspace.
 *
 * The person's switches are columns on their identity link; the admin switch
 * is `surface_settings.personal_dm`, off by default. One DDL string for both
 * drivers (SQLite migration 137, Postgres parity).
 */
export function personalDmsDdl(now: string): string {
  return `
    CREATE TABLE IF NOT EXISTS surface_personal_dms (
      id TEXT PRIMARY KEY,
      install_id TEXT NOT NULL REFERENCES surface_installs(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('item', 'summary')),
      notification_id TEXT,
      community_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      surface_user_id TEXT NOT NULL,
      link_id TEXT NOT NULL,
      conversation_id TEXT,
      message_id TEXT,
      state TEXT NOT NULL DEFAULT 'sending' CHECK(state IN ('sending', 'open', 'sent', 'batched', 'failed')),
      error TEXT,
      created_at TEXT NOT NULL DEFAULT ${now},
      updated_at TEXT NOT NULL DEFAULT ${now}
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_surface_personal_dms_once
      ON surface_personal_dms(notification_id, link_id) WHERE kind = 'item';
    CREATE UNIQUE INDEX IF NOT EXISTS idx_surface_personal_dms_summary_once
      ON surface_personal_dms(community_user_id, install_id) WHERE kind = 'summary' AND state IN ('sending', 'open');
    CREATE INDEX IF NOT EXISTS idx_surface_personal_dms_user ON surface_personal_dms(community_user_id, install_id, kind, created_at);
  `;
}

export const PERSONAL_DM_COLUMNS: Array<[string, string, string]> = [
  ["surface_settings", "personal_dm", "INTEGER NOT NULL DEFAULT 0"],
  ["surface_identity_links", "dm_all_reviews", "INTEGER NOT NULL DEFAULT 0"],
  ["surface_identity_links", "dm_assigned", "INTEGER NOT NULL DEFAULT 1"],
  ["surface_identity_links", "dm_comments", "INTEGER NOT NULL DEFAULT 1"],
  ["surface_identity_links", "dm_mentions", "INTEGER NOT NULL DEFAULT 1"],
];
