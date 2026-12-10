/**
 * Migration 111: source connections. The same DDL for SQLite and Postgres.
 *
 * source_connections — one row for each person and provider. It gives a read
 *   to that person only. `secret_enc` is a secret-box value: the kept token
 *   that renews the check with nobody present (GitHub: JSON with a refresh
 *   token or a token; Google: a refresh token). `data_json` is the
 *   provider's own snapshot.
 * oauth_states — one row for each connect round: bound to the browser session,
 *   single use. `step` stops a redirect loop.
 */
export const CONNECTIONS_DDL = `
  CREATE TABLE IF NOT EXISTS source_connections (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    account_id TEXT NOT NULL,
    account_label TEXT NOT NULL,
    data_json TEXT NOT NULL DEFAULT '{}',
    secret_enc TEXT,
    status TEXT NOT NULL DEFAULT 'active',
    error TEXT,
    verified_at TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE (user_id, provider)
  );

  CREATE TABLE IF NOT EXISTS oauth_states (
    state_hash TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    user_id TEXT NOT NULL,
    session_hash TEXT NOT NULL,
    return_to TEXT,
    step TEXT,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    created_at TEXT NOT NULL
  );
`;
