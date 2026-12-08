/**
 * Connect Slack (PO-1762, PRD §D): a person links their own Slack account
 * with Sign in with Slack, from the Account page.
 *
 * - surface_identity_links.method takes `oauth` (D4), and each link carries
 *   the person's on/off switch for Slack DMs, `approvals_dm` (D1).
 * - surface_oauth_states.purpose tells the person's sign-in (`connect`) from
 *   an app install (NULL). A connect state also keeps the hash of its nonce
 *   and its PKCE verifier (cleared when the state is used).
 * - surface_installs.team_name: the workspace name the Account card shows.
 *
 * One DDL source for both drivers. SQLite can't alter a CHECK, so an older
 * links table is rebuilt (no other table references it); Postgres swaps the
 * constraint once.
 */
export const IDENTITY_LINK_METHODS = ["explicit", "auto_email", "one_time", "admin_review", "oauth"] as const;
const METHODS_SQL = IDENTITY_LINK_METHODS.map((m) => `'${m}'`).join(", ");
/** The newest method: a table whose CHECK lacks it is older than migration 111. */
export const IDENTITY_LINK_NEWEST_METHOD = "oauth";

export function identityLinksTableSql(now: string, name = "surface_identity_links"): string {
  return `
    CREATE TABLE IF NOT EXISTS ${name} (
      id TEXT PRIMARY KEY,
      org_id TEXT NOT NULL,
      install_id TEXT NOT NULL REFERENCES surface_installs(id) ON DELETE CASCADE,
      surface TEXT NOT NULL,
      surface_user_id TEXT NOT NULL,
      community_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      method TEXT NOT NULL CHECK(method IN (${METHODS_SQL})),
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'revoked')),
      first_use_confirmed_at TEXT,
      surface_email_at_link TEXT,
      auto_match_blocked INTEGER NOT NULL DEFAULT 0,
      approvals_dm INTEGER NOT NULL DEFAULT 1,
      revoked_at TEXT,
      revoked_by TEXT,
      revoke_reason TEXT,
      created_at TEXT NOT NULL DEFAULT ${now},
      updated_at TEXT NOT NULL DEFAULT ${now}
    );`;
}

export const IDENTITY_LINK_INDEXES_SQL = `
    CREATE UNIQUE INDEX IF NOT EXISTS idx_surface_links_active
      ON surface_identity_links(install_id, surface_user_id) WHERE status = 'active';
    CREATE INDEX IF NOT EXISTS idx_surface_links_user ON surface_identity_links(community_user_id);`;

const LINK_COLUMNS =
  "id, org_id, install_id, surface, surface_user_id, community_user_id, method, status, first_use_confirmed_at, surface_email_at_link, auto_match_blocked, revoked_at, revoked_by, revoke_reason, created_at, updated_at";

/** Migration 111 (SQLite): rebuild the links table with the wider method CHECK and approvals_dm. */
export function identityLinksRebuildSqlite(now: string): string {
  return `
    ${identityLinksTableSql(now, "surface_identity_links_new")}
    INSERT INTO surface_identity_links_new (${LINK_COLUMNS}) SELECT ${LINK_COLUMNS} FROM surface_identity_links;
    DROP TABLE surface_identity_links;
    ALTER TABLE surface_identity_links_new RENAME TO surface_identity_links;
    ${IDENTITY_LINK_INDEXES_SQL}
  `;
}

/** Migration 111 parity (Postgres): every step is idempotent, so it runs on each boot. */
export function connectSlackPostgres(): string {
  return `
    DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'surface_identity_links'::regclass
                  AND conname = 'surface_identity_links_method_check'
                  AND pg_get_constraintdef(oid) NOT LIKE '%''${IDENTITY_LINK_NEWEST_METHOD}''%') THEN
        ALTER TABLE surface_identity_links DROP CONSTRAINT surface_identity_links_method_check;
        ALTER TABLE surface_identity_links ADD CONSTRAINT surface_identity_links_method_check CHECK (method IN (${METHODS_SQL}));
      END IF;
    END $$;
    ALTER TABLE surface_identity_links ADD COLUMN IF NOT EXISTS approvals_dm INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE surface_oauth_states ADD COLUMN IF NOT EXISTS purpose TEXT;
    ALTER TABLE surface_oauth_states ADD COLUMN IF NOT EXISTS nonce_hash TEXT;
    ALTER TABLE surface_oauth_states ADD COLUMN IF NOT EXISTS pkce_verifier TEXT;
    ALTER TABLE surface_installs ADD COLUMN IF NOT EXISTS team_name TEXT;
  `;
}

/** The columns migration 111 adds with ALTER TABLE on SQLite: [table, column, type]. */
export const CONNECT_SLACK_SQLITE_COLUMNS: Array<[string, string, string]> = [
  ["surface_identity_links", "approvals_dm", "INTEGER NOT NULL DEFAULT 1"],
  ["surface_oauth_states", "purpose", "TEXT"],
  ["surface_oauth_states", "nonce_hash", "TEXT"],
  ["surface_oauth_states", "pkce_verifier", "TEXT"],
  ["surface_installs", "team_name", "TEXT"],
];
