/**
 * Reading and changing a person's email settings: one implementation for the
 * REST routes (`/me/email-settings`, `/nests/:id/email/me`) and MCP
 * (`context_email_settings`, `context_nest_email`), so the two can't drift.
 */
import { emailPolicy, type EmailMode } from "./email-policy.js";
import {
  canonicalZone,
  isEmailMode,
  isNestEmailMode,
  MODE_REFUSAL,
  NEST_MODE_REFUSAL,
  prefsOf,
  setAccountMode,
  setNestMode,
  setZone,
  zoneOf,
  ZONE_REFUSAL,
  type NestEmailMode,
} from "./email-prefs.js";

export interface NestEmailSetting {
  nest: string;
  name: string;
  mode: NestEmailMode;
  effective: EmailMode;
}

export interface EmailSettingsView {
  mode: EmailMode;
  time_zone: string | null;
  time_zone_source: "browser" | "manual" | null;
  effective_zone: string;
  /** The policy file's numbers, so the UI and agents say what the gate does. */
  times: string[];
  twice_times: string[];
  quiet_hours: { start: string; end: string };
  per_person_per_day: number;
  group_minutes: number;
  nests: NestEmailSetting[];
}

/** The person's nests (where they're a member), or only `onlyNestId` (a nest-scoped key, or the per-nest tool). */
async function memberNests(userId: string, onlyNestId: string | null): Promise<Array<{ id: string; name: string }>> {
  const { listNests, listSharedNests } = await import("../nests/service.js");
  const seen = new Set<string>();
  const all: Array<{ id: string; name: string }> = [];
  for (const n of [...(await listNests(userId).catch(() => [])), ...(await listSharedNests(userId).catch(() => []))]) {
    if (!n?.id || seen.has(n.id)) continue;
    seen.add(n.id);
    all.push({ id: n.id, name: n.name });
  }
  const { mayManageNestEmail } = await import("../email-nest/member.js");
  // Only nests the person was added to: not one they read through its
  // visibility or a server admin's override (prd.md §21 A4, prd-s4 §11).
  const mine: Array<{ id: string; name: string }> = [];
  for (const n of onlyNestId ? all.filter((x) => x.id === onlyNestId) : all) if (await mayManageNestEmail(n.id, userId)) mine.push(n);
  return mine;
}

export async function emailSettingsView(userId: string, onlyNestId: string | null): Promise<EmailSettingsView> {
  const policy = emailPolicy();
  const prefs = await prefsOf(userId);
  const mode = prefs.get("") ?? policy.default_mode;
  const zone = await zoneOf(userId);
  const nests = (await memberNests(userId, onlyNestId)).map((n) => {
    const own = prefs.get(n.id);
    return { nest: n.id, name: n.name, mode: (own ?? "inherit") as NestEmailMode, effective: own ?? mode };
  });
  return {
    mode,
    ...zone,
    times: policy.digest.times,
    twice_times: policy.digest.twice_times,
    quiet_hours: policy.quiet_hours,
    per_person_per_day: policy.caps.per_person_per_day,
    group_minutes: policy.now.group_minutes,
    nests,
  };
}

/** Validate everything first, then write: a bad zone never leaves a half-applied mode. */
/** SF-2 / prd-s4 §11: a nest-scoped key sets its own nest's mode only. */
export const SCOPED_KEY_ACCOUNT_REFUSAL = "This key is scoped to one nest; account email settings need an account key.";

export async function updateEmailSettings(
  userId: string,
  body: { mode?: unknown; time_zone?: unknown; source?: "browser" | "manual"; nest?: string | null; nest_mode?: unknown },
): Promise<{ ok: true } | { error: string }> {
  if (body.mode !== undefined && !isEmailMode(body.mode)) return { error: MODE_REFUSAL };
  let zone: string | null = null;
  if (body.time_zone !== undefined) {
    zone = canonicalZone(body.time_zone);
    if (!zone) return { error: ZONE_REFUSAL };
  }
  if (body.nest_mode !== undefined && !isNestEmailMode(body.nest_mode)) return { error: NEST_MODE_REFUSAL };
  if (body.mode !== undefined) await setAccountMode(userId, body.mode as EmailMode);
  if (zone) await setZone(userId, zone, body.source ?? "manual");
  if (body.nest && body.nest_mode !== undefined) await setNestMode(userId, body.nest, body.nest_mode as NestEmailMode);
  return { ok: true };
}

const MODE_WORDS: Record<EmailMode, (p: ReturnType<typeof emailPolicy>) => string> = {
  digest: (p) => `morning digest (${p.digest.times.join(", ")}`,
  digest_twice: (p) => `morning and afternoon digests (${p.digest.twice_times.join(" and ")}`,
  now: (p) => `as things need you, grouped every ${p.now.group_minutes} minutes (morning digest ${p.digest.times[0]}`,
  off: () => "off (in-app inbox only",
};

/** One line an agent can repeat: "Email: morning digest (08:00 America/New_York). Q1 launch: off." */
export function emailSettingsText(v: EmailSettingsView): string {
  const p = emailPolicy();
  const head = `Email: ${MODE_WORDS[v.mode](p)}${v.mode === "off" ? ")" : ` ${v.effective_zone})`}.`;
  const overrides = v.nests.filter((n) => n.mode !== "inherit").map((n) => `${n.name}: ${n.mode}.`);
  return [head, ...overrides].join(" ");
}

/** Read a nest's id by id or name, among the person's own nests. */
export async function findMemberNest(userId: string, ref: string, onlyNestId: string | null): Promise<{ id: string; name: string } | null> {
  const nests = await memberNests(userId, onlyNestId);
  const r = ref.trim().toLowerCase();
  return nests.find((n) => n.id === ref.trim()) ?? nests.find((n) => n.name.trim().toLowerCase() === r) ?? null;
}

