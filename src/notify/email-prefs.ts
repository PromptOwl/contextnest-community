/**
 * A person's email choices (prd-s4 §3.7, §6): one store, `email_prefs`.
 *
 * - The account mode (nest_id ''): digest (default, from the policy file),
 *   digest_twice, now or off. Never 'inherit'.
 * - A per-nest override: the same four, or 'inherit' (no row). A nest set to
 *   'off' is also rollup 1's opt-out ("Stop emails about this nest"), so the
 *   unsubscribe link, the Connect modal and context_nest_email all write here.
 * - The time zone on `users` (time_zone, time_zone_source browser|manual),
 *   stored under its canonical IANA name; none → the policy's default zone.
 */
import { getDb } from "../db/client.js";
import { insertOrReplace } from "../db/sql.js";
import { isTimeZone } from "../workflow/schedule-time.js";
import { emailPolicy, EMAIL_MODES, type EmailMode } from "./email-policy.js";

export type NestEmailMode = EmailMode | "inherit";
export const NEST_EMAIL_MODES: readonly NestEmailMode[] = [...EMAIL_MODES, "inherit"];

export const MODE_REFUSAL = `mode must be one of ${EMAIL_MODES.join(", ")}`;
export const NEST_MODE_REFUSAL = `mode must be one of ${NEST_EMAIL_MODES.join(", ")}`;
export const ZONE_REFUSAL = "time_zone must be an IANA zone such as America/New_York";

export const isEmailMode = (v: unknown): v is EmailMode => typeof v === "string" && (EMAIL_MODES as readonly string[]).includes(v);
export const isNestEmailMode = (v: unknown): v is NestEmailMode => typeof v === "string" && (NEST_EMAIL_MODES as readonly string[]).includes(v);

/** Every stored row of a person: '' → the account mode, else nest id → override. */
export async function prefsOf(userId: string): Promise<Map<string, EmailMode>> {
  const rows = (await getDb().all("SELECT nest_id, mode FROM email_prefs WHERE user_id = ?", [userId])) as Array<{ nest_id: string; mode: string }>;
  return new Map(rows.filter((r) => isEmailMode(r.mode)).map((r) => [r.nest_id, r.mode as EmailMode]));
}

export async function accountMode(userId: string): Promise<EmailMode> {
  return (await prefsOf(userId)).get("") ?? emailPolicy().default_mode;
}

export async function nestMode(userId: string, nestId: string): Promise<NestEmailMode> {
  return (await prefsOf(userId)).get(nestId) ?? "inherit";
}

/** The mode that applies to a row about `nestId` (null: an account notice), from a person's prefs. */
export function effectiveModeFrom(prefs: Map<string, EmailMode>, nestId: string | null): EmailMode {
  return (nestId ? prefs.get(nestId) : undefined) ?? prefs.get("") ?? emailPolicy().default_mode;
}

export async function setAccountMode(userId: string, mode: EmailMode): Promise<void> {
  await upsertPref(userId, "", mode);
}

/** A nest override; 'inherit' removes it. */
export async function setNestMode(userId: string, nestId: string, mode: NestEmailMode): Promise<void> {
  if (mode === "inherit") {
    await getDb().run("DELETE FROM email_prefs WHERE user_id = ? AND nest_id = ?", [userId, nestId]);
    return;
  }
  await upsertPref(userId, nestId, mode);
}

async function upsertPref(userId: string, nestId: string, mode: EmailMode): Promise<void> {
  const db = getDb();
  await db.run(
    insertOrReplace(db, "INSERT INTO email_prefs (user_id, nest_id, mode, updated_at) VALUES (?, ?, ?, ?)", ["user_id", "nest_id"], "mode = excluded.mode, updated_at = excluded.updated_at"),
    [userId, nestId, mode, new Date().toISOString()],
  );
}

/** Rollup 1's switch, kept as the shorthand it always was: opted out = this nest is 'off'. */
export async function isOptedOut(nestId: string, userId: string): Promise<boolean> {
  return (await nestMode(userId, nestId)) === "off";
}

/** `subscribed` false → the nest is 'off'; true → back to the account setting. */
export async function setOptOut(nestId: string, userId: string, optedOut: boolean): Promise<void> {
  await setNestMode(userId, nestId, optedOut ? "off" : "inherit");
}

/** The canonical IANA name of a zone (Asia/Calcutta → Asia/Kolkata), or null when it isn't one. */
/**
 * IANA renames that Node's ICU still reports under the old name
 * (resolvedOptions() says "Asia/Calcutta"). Stored zones use the current
 * IANA name; Intl accepts both, so the gate's time math is unchanged.
 */
const RENAMED_ZONES: Record<string, string> = {
  "Asia/Calcutta": "Asia/Kolkata",
  "Asia/Saigon": "Asia/Ho_Chi_Minh",
  "Asia/Katmandu": "Asia/Kathmandu",
  "Asia/Rangoon": "Asia/Yangon",
  "Asia/Dacca": "Asia/Dhaka",
  "Asia/Thimbu": "Asia/Thimphu",
  "Asia/Ulan_Bator": "Asia/Ulaanbaatar",
  "Asia/Macao": "Asia/Macau",
  "Asia/Ujung_Pandang": "Asia/Makassar",
  "Europe/Kiev": "Europe/Kyiv",
  "Atlantic/Faeroe": "Atlantic/Faroe",
  "America/Godthab": "America/Nuuk",
  "Pacific/Enderbury": "Pacific/Kanton",
  "Pacific/Truk": "Pacific/Chuuk",
  "Pacific/Ponape": "Pacific/Pohnpei",
  "America/Buenos_Aires": "America/Argentina/Buenos_Aires",
  "America/Catamarca": "America/Argentina/Catamarca",
  "America/Cordoba": "America/Argentina/Cordoba",
  "America/Jujuy": "America/Argentina/Jujuy",
  "America/Mendoza": "America/Argentina/Mendoza",
  "America/Indianapolis": "America/Indiana/Indianapolis",
  "America/Louisville": "America/Kentucky/Louisville",
};

/** The zone's canonical IANA name (aliases resolved), or null when it isn't a zone. */
export function canonicalZone(tz: unknown): string | null {
  if (typeof tz !== "string" || !tz.trim() || !isTimeZone(tz.trim())) return null;
  try {
    const resolved = new Intl.DateTimeFormat("en-US", { timeZone: tz.trim() }).resolvedOptions().timeZone;
    return RENAMED_ZONES[resolved] ?? resolved;
  } catch {
    return null;
  }
}

export interface ZoneInfo {
  time_zone: string | null;
  time_zone_source: "browser" | "manual" | null;
  /** What the gate uses: the stored zone, else the policy's default_time_zone. */
  effective_zone: string;
}

export async function zoneOf(userId: string): Promise<ZoneInfo> {
  const row = (await getDb().get("SELECT time_zone, time_zone_source FROM users WHERE id = ?", [userId])) as
    | { time_zone: string | null; time_zone_source: string | null }
    | undefined;
  const tz = row?.time_zone && isTimeZone(row.time_zone) ? row.time_zone : null;
  const source = row?.time_zone_source === "browser" || row?.time_zone_source === "manual" ? row.time_zone_source : null;
  return { time_zone: tz, time_zone_source: tz ? source : null, effective_zone: tz ?? emailPolicy().default_time_zone };
}

/** Store a zone (already canonical) and where it came from. The app sends a browser zone only when the stored one isn't manual (prd-s4 §6). */
export async function setZone(userId: string, zone: string, source: "browser" | "manual"): Promise<void> {
  await getDb().run("UPDATE users SET time_zone = ?, time_zone_source = ? WHERE id = ?", [zone, source, userId]);
}
