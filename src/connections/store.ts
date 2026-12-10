/** The connection store: one row for each person and provider. */
import { randomUUID } from "crypto";
import { getDb } from "../db/client.js";
import { decryptSecret, encryptSecret } from "../shared/secret-box.js";

/** A private read needs a check that is younger than this. */
export const CHECK_MAX_AGE_MS = 24 * 60 * 60_000;

export interface Connection<Data = unknown> {
  provider: string;
  account_label: string;
  data: Data;
  status: "active" | "error";
  error: string | null;
  verified_at: string;
  /** A token is kept, so the server can renew the check with nobody present. */
  renewable: boolean;
}

const iso = () => new Date().toISOString();

export async function getConnection<Data = unknown>(userId: string, provider: string): Promise<Connection<Data> | null> {
  const r = (await getDb().get(
    "SELECT provider, account_label, data_json, status, error, verified_at, secret_enc IS NOT NULL AS renewable FROM source_connections WHERE user_id = ? AND provider = ?",
    [userId, provider],
  )) as (Omit<Connection, "data" | "renewable"> & { data_json: string; renewable: unknown }) | undefined;
  if (!r) return null;
  const { data_json, renewable, ...rest } = r;
  const row = { ...rest, renewable: !!renewable };
  let data: unknown = {};
  try {
    data = JSON.parse(data_json);
  } catch {
    /* a corrupt snapshot reads as empty: the person connects again */
  }
  return { ...row, data: data as Data };
}

/** The last check is too old for a private read. */
export function isStale(c: Connection): boolean {
  return !(Date.now() - Date.parse(c.verified_at) <= CHECK_MAX_AGE_MS);
}

export async function saveConnection(
  userId: string,
  provider: string,
  c: { accountId: string; accountLabel: string; data: unknown; secret?: string },
): Promise<void> {
  const now = iso();
  await getDb().run(
    `INSERT INTO source_connections (id, user_id, provider, account_id, account_label, data_json, secret_enc, status, error, verified_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'active', NULL, ?, ?, ?)
     ON CONFLICT (user_id, provider) DO UPDATE SET
       account_id = excluded.account_id, account_label = excluded.account_label, data_json = excluded.data_json,
       secret_enc = excluded.secret_enc, status = 'active', error = NULL, verified_at = excluded.verified_at, updated_at = excluded.updated_at`,
    [randomUUID(), userId, provider, c.accountId, c.accountLabel, JSON.stringify(c.data), c.secret ? await encryptSecret(c.secret) : null, now, now, now],
  );
}

/** The stored secret of a connection (a refresh token), or null when it has none. */
export async function getConnectionSecret(userId: string, provider: string): Promise<string | null> {
  const r = (await getDb().get("SELECT secret_enc FROM source_connections WHERE user_id = ? AND provider = ?", [userId, provider])) as
    | { secret_enc: string | null }
    | undefined;
  return r?.secret_enc ? decryptSecret(r.secret_enc) : null;
}

/** Replaces the kept secret. A rotating refresh token is saved at once, before anything else can fail. */
export async function setConnectionSecret(userId: string, provider: string, secret: string): Promise<void> {
  await getDb().run("UPDATE source_connections SET secret_enc = ?, updated_at = ? WHERE user_id = ? AND provider = ?", [await encryptSecret(secret), iso(), userId, provider]);
}

/** The provider accepted the connection again just now. */
export async function markConnectionChecked(userId: string, provider: string): Promise<void> {
  await getDb().run("UPDATE source_connections SET verified_at = ?, updated_at = ? WHERE user_id = ? AND provider = ?", [iso(), iso(), userId, provider]);
}

export async function markConnectionError(userId: string, provider: string, error: string): Promise<void> {
  await getDb().run("UPDATE source_connections SET status = 'error', error = ?, updated_at = ? WHERE user_id = ? AND provider = ?", [error, iso(), userId, provider]);
}

export async function deleteConnection(userId: string, provider: string): Promise<boolean> {
  const r = await getDb().run("DELETE FROM source_connections WHERE user_id = ? AND provider = ?", [userId, provider]);
  return r.changes > 0;
}
