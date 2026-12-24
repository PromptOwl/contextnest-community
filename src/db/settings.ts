import { getDb } from "./client.js";
import { insertOrReplace, nowExpr } from "./sql.js";
import {
  encryptSecret,
  isSecretSetting,
  tryDecryptSecret,
  MASTER_KEY_SETTING,
} from "../shared/secret-box.js";
import { EMAIL_GATE_SINCE_SETTING } from "../email-nest/schema-ddl.js";

/** Rows that share server_settings but are not settings: never loaded into
 *  process.env or the settings API, and not a sign of an existing install. */
const NOT_SETTINGS = new Set([MASTER_KEY_SETTING, EMAIL_GATE_SINCE_SETTING]);

/**
 * Durable, DB-backed store for runtime-mutable server settings — the values the
 * admin edits from the Settings page, plus the installed license key.
 *
 * Why not a .env file? The previous mechanism wrote these to a dotenv file under
 * DATA_ROOT. On Cloud Run the container filesystem is ephemeral, so every
 * rebuild/redeploy wiped the file; and even between rebuilds, horizontally
 * scaled instances each have their own filesystem, so a change made on one
 * instance never reached the others. The database (Cloud SQL in production) is
 * the one store that is both durable AND shared, so these settings live there.
 *
 * Precedence between the deploy environment and a stored UI edit is resolved
 * against a per-row baseline (`env_at_write` = the deploy-env value that was in
 * effect when the row was written):
 *   - deploy env CHANGED since that write → the operator re-deployed with a new
 *     value on purpose → the env wins and the row is re-synced to it.
 *   - deploy env UNCHANGED                → the stored UI edit wins.
 * So an operator can override any setting from the deploy config, while a UI
 * edit survives an identical rebuild.
 */

// Snapshot of the deploy environment (Cloud Run env + .env files), captured at
// boot BEFORE any DB value is overlaid onto process.env. Every write records
// this baseline and every reconcile compares against it. Re-captured on each
// loadServerSettings() call, so a fresh process (i.e. a redeploy) re-baselines.
let deployBaseline: Record<string, string | undefined> | null = null;

/** Treat undefined (unset env) and null (SQL NULL) as the same "absent". */
function norm(v: string | null | undefined): string | null {
  return v === undefined || v === null ? null : v;
}

function baseline(): Record<string, string | undefined> {
  // Lazily capture if a write happens before boot's loadServerSettings (e.g. a
  // unit test). In the real server loadServerSettings runs first at startup.
  if (!deployBaseline) deployBaseline = { ...process.env };
  return deployBaseline;
}

/**
 * Persist one setting durably. `value=null` writes a tombstone (the setting is
 * explicitly cleared and falls back to its code default) rather than deleting
 * the row — a deleted row would read as "never set" and let the deploy env
 * resurrect the value on the next boot.
 *
 * Records the deploy-env baseline for this key so a future reconcile can tell
 * whether a later redeploy changed the env.
 */
export async function persistSetting(
  name: string,
  value: string | null,
): Promise<void> {
  const db = getDb();
  const envAtWrite = norm(baseline()[name]);
  // A credential is encrypted in both columns: env_at_write holds the same
  // secret (the deploy-env value this write was baselined against), so
  // leaving it in the clear would defeat the point. It is only ever compared
  // after decryption, so a fresh IV per write is fine.
  const seal = async (v: string | null) =>
    v !== null && isSecretSetting(name) ? await encryptSecret(v) : v;
  const sealedValue = await seal(value);
  const sealedBaseline = await seal(envAtWrite);
  await db.run(
    insertOrReplace(
      db,
      `INSERT INTO server_settings (key, value, env_at_write, updated_at)
       VALUES (?, ?, ?, ${nowExpr(db)})`,
      ["key"],
      `value = excluded.value, env_at_write = excluded.env_at_write, updated_at = ${nowExpr(db)}`,
    ),
    [name, sealedValue, sealedBaseline],
  );
}

export class SettingPersistError extends Error {
  constructor(readonly setting: string, cause: unknown) {
    super(`Could not persist ${setting}: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
}

/** Persist each setting, then make it live, so a failed write never leaves an unsaved live value.
 *  Throws SettingPersistError on the first failure; earlier settings stay saved. */
export async function applySettings(pending: Array<{ name: string; value: string | null }>): Promise<void> {
  for (const { name, value } of pending) {
    try {
      await persistSetting(name, value);
    } catch (e) {
      throw new SettingPersistError(name, e);
    }
    if (value === null) delete process.env[name];
    else process.env[name] = value;
  }
}

/**
 * Boot step: overlay durable settings onto process.env so the config getters
 * (which read process.env) see them. MUST run after initDb() and BEFORE
 * anything reads config — in particular before validateLicense(), since the
 * installed license key is one of these settings.
 *
 * Re-captures the deploy baseline for this process, then reconciles each stored
 * row against it (see the precedence rule above). Returns the number of rows
 * applied.
 */
export async function loadServerSettings(): Promise<number> {
  // Re-capture the deploy baseline for THIS process/boot before overlaying.
  deployBaseline = { ...process.env };
  const base = deployBaseline;

  const db = getDb();
  const rows = (await db.all(
    "SELECT key, value, env_at_write FROM server_settings",
  )) as Array<{
    key: string;
    value: string | null;
    env_at_write: string | null;
  }>;

  let applied = 0;
  for (const row of rows) {
    // The encryption key shares this table but is not a setting: it must
    // never reach process.env or the settings API.
    if (NOT_SETTINGS.has(row.key)) continue;
    const envVal = norm(base[row.key]);
    // Credentials come out of the database sealed. One that can't be opened
    // (a lost or rotated SECRETS_KEY) is treated as absent — the setting
    // falls back to its deploy-env value or its default and the admin
    // re-enters it, rather than the whole boot failing over one row.
    if (isSecretSetting(row.key)) {
      row.value =
        row.value === null ? null : await tryDecryptSecret(row.value, row.key);
      row.env_at_write =
        row.env_at_write === null
          ? null
          : await tryDecryptSecret(row.env_at_write, `${row.key} (baseline)`);
    }
    if (envVal !== norm(row.env_at_write)) {
      // Deploy env changed since this row was written → operator intent wins.
      // Re-sync the row to the new env value (or a tombstone if the env var was
      // removed) so the baseline tracks forward.
      await persistSetting(row.key, envVal);
      if (envVal === null) delete process.env[row.key];
      else process.env[row.key] = envVal;
    } else {
      // Deploy env unchanged → the stored UI edit wins.
      if (row.value === null) delete process.env[row.key];
      else process.env[row.key] = row.value;
    }
    applied++;
  }
  return applied;
}

/**
 * Settings a NEW installation starts with, written as ordinary server_settings
 * rows — exactly what a superadmin's Settings toggle would write — so turning
 * one off later (a tombstone) and the deploy-env precedence rule work the same
 * as for any other setting. Groups are seeded all-or-nothing: a group is
 * skipped when the deploy env already sets any of its keys (the operator
 * decided), so an alias can't switch on what the env switched off.
 */
const NEW_INSTALL_DEFAULTS: Array<Record<string, string>> = [
  // Team chat (PO-1197) and its older alias, which reads the same switch.
  { TEAM_CHAT_ENABLED: "true", EXPERIMENTAL_AGENT_STREAM: "true" },
];

/**
 * Boot step, BEFORE loadServerSettings(): on a new installation — a database
 * with no users, no nests and no stored settings — seed NEW_INSTALL_DEFAULTS.
 * Any existing server (anything signed up, created or configured) is left
 * exactly as it is. Returns whether it seeded. Runs once: the rows it writes
 * make the next boot an existing server.
 */
export async function seedNewInstallDefaults(): Promise<boolean> {
  const db = getDb();
  const count = async (sql: string, params: string[] = []) =>
    Number(((await db.get(sql, params)) as { n: number | string } | undefined)?.n ?? 0);
  const existing =
    (await count("SELECT COUNT(*) AS n FROM users")) +
    (await count("SELECT COUNT(*) AS n FROM nests")) +
    (await count(`SELECT COUNT(*) AS n FROM server_settings WHERE key NOT IN (${[...NOT_SETTINGS].map(() => "?").join(", ")})`, [...NOT_SETTINGS]));
  if (existing > 0) return false;
  let seeded = false;
  for (const group of NEW_INSTALL_DEFAULTS) {
    if (Object.keys(group).some((k) => norm(process.env[k]) !== null)) continue;
    for (const [k, v] of Object.entries(group)) await persistSetting(k, v);
    seeded = true;
  }
  return seeded;
}
