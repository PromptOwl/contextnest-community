/**
 * Identity linking (PRD §4.11, M6, HR3): surface user ↔ Community user.
 *
 * - Explicit: the installing admin (OAuth callback, S2a) — no first-use confirm.
 * - Auto-match: created lazily on the user's first commit-class action, only
 *   when all six §4.11 conditions hold; computing it for the guard creates
 *   nothing.
 * - One-time link: 32 random bytes, stored as sha256, 15 min, single use,
 *   bound to (install, surface user). A mismatched email is refused and
 *   queued for an admin. Linking never runs the pending action.
 * - First-use confirm on the first commit-class action through an auto or
 *   one-time link; "That's not me" revokes and blocks auto-match.
 *
 * One active link per (install, surface user) and per (install, Community user).
 */
import { createHash, randomBytes } from "crypto";
import { v4 as uuid } from "uuid";
import { getDb } from "../../db/client.js";
import { config } from "../../config.js";
import { parseOrgDomains, emailDomain, resolveNestPermission } from "../../shared/access.js";
import { addCollaborator } from "../../nests/sharing-service.js";
import { surfacesPersonalOwner } from "../draft-visibility.js";

import { AppError, ConflictError, NotFoundError, ValidationError } from "../../shared/errors.js";
import { SurfaceRateLimited, type SurfaceUserProfile } from "../contract.js";
import { track } from "./work.js";
import { autoMatchVerdict, firstUsePrompt, COMMIT_VERBS, type AutoMatchCandidate, type AutoMatchVerdict, type CommitVerb } from "../core/identity-rules.js";
import { getConnector } from "../registry.js";
import { invalidateInstallGuards, invalidateUserGuards } from "../invalidate.js";
import { getInstall, homeTenant, installRef, type InstallRow } from "./install-store.js";
import { recordNotice } from "./notices.js";
import { ORG_ID } from "../flags.js";
import { logCaught } from "../log.js";

export const LINK_TOKEN_TTL_MS = 15 * 60_000;
/** At most this many one-time links per (install, surface user) per TTL window (L4). */
export const LINK_TOKENS_PER_WINDOW = 5;
/** At most this many admin link reviews per (install, surface user) per day (L4). */
export const LINK_REVIEWS_PER_DAY = 3;
export const USER_CACHE_TTL_MS = 24 * 60 * 60_000;

/** `oauth`: the person signed in to Slack from their Account page (Connect Slack, PO-1762). */
export type LinkMethod = "explicit" | "auto_email" | "one_time" | "admin_review" | "oauth";

export interface LinkRow {
  id: string;
  org_id: string;
  install_id: string;
  surface: string;
  surface_user_id: string;
  community_user_id: string;
  method: LinkMethod;
  status: "active" | "revoked";
  first_use_confirmed_at: string | null;
  surface_email_at_link: string | null;
  auto_match_blocked: number;
  /** 1 = Slack DMs for approvals are on for this person (PO-1762 D1). */
  approvals_dm: number;
  revoked_at: string | null;
  revoked_by: string | null;
  revoke_reason: string | null;
  created_at: string;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const nowIso = (now?: number) => new Date(now ?? Date.now()).toISOString();

async function installOrThrow(installId: string): Promise<InstallRow> {
  const i = await getInstall(installId);
  if (!i) throw new NotFoundError("Install not found");
  return i;
}

export async function activeLink(installId: string, surfaceUserId: string): Promise<LinkRow | null> {
  return (
    ((await getDb().get("SELECT * FROM surface_identity_links WHERE install_id = ? AND surface_user_id = ? AND status = 'active'", [
      installId,
      surfaceUserId,
    ])) as LinkRow | undefined) ?? null
  );
}

export async function activeLinkForUser(installId: string, communityUserId: string): Promise<LinkRow | null> {
  return (
    ((await getDb().get("SELECT * FROM surface_identity_links WHERE install_id = ? AND community_user_id = ? AND status = 'active'", [
      installId,
      communityUserId,
    ])) as LinkRow | undefined) ?? null
  );
}

async function isBlocked(installId: string, surfaceUserId: string): Promise<boolean> {
  const row = await getDb().get(
    "SELECT 1 AS hit FROM surface_identity_links WHERE install_id = ? AND surface_user_id = ? AND auto_match_blocked = 1 LIMIT 1",
    [installId, surfaceUserId],
  );
  return !!row;
}

// ─── surface user cache ────────────────────────────────────────────────────

function rowToProfile(r: any): SurfaceUserProfile {
  return {
    surface_user_id: r.surface_user_id,
    home_team_id: r.home_team_id ?? null,
    enterprise_id: r.enterprise_id ?? null,
    email: r.email ?? null,
    email_confirmed: r.email_confirmed === null || r.email_confirmed === undefined ? null : !!r.email_confirmed,
    is_restricted: !!r.is_restricted,
    is_ultra_restricted: !!r.is_ultra_restricted,
    is_stranger: !!r.is_stranger,
    is_bot: !!r.is_bot,
    deleted: !!r.deleted,
    user_role: r.user_role ?? null,
    display_name: r.display_name ?? null,
  };
}

async function upsertProfile(installId: string, p: SurfaceUserProfile): Promise<void> {
  const db = getDb();
  const now = nowIso();
  const vals = [
    p.home_team_id,
    p.enterprise_id,
    p.email,
    p.email_confirmed === null ? null : p.email_confirmed ? 1 : 0,
    p.is_restricted ? 1 : 0,
    p.is_ultra_restricted ? 1 : 0,
    p.is_stranger ? 1 : 0,
    p.is_bot ? 1 : 0,
    p.deleted ? 1 : 0,
    p.user_role,
    p.display_name,
    now,
  ];
  const updated = await db.run(
    `UPDATE surface_users_cache SET home_team_id = ?, enterprise_id = ?, email = ?, email_confirmed = ?, is_restricted = ?,
       is_ultra_restricted = ?, is_stranger = ?, is_bot = ?, deleted = ?, user_role = ?, display_name = ?, fetched_at = ?
     WHERE install_id = ? AND surface_user_id = ?`,
    [...vals, installId, p.surface_user_id],
  );
  if (updated.changes === 0) {
    await db.run(
      `INSERT INTO surface_users_cache (home_team_id, enterprise_id, email, email_confirmed, is_restricted, is_ultra_restricted,
         is_stranger, is_bot, deleted, user_role, display_name, fetched_at, install_id, surface_user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [...vals, installId, p.surface_user_id],
    );
  }
}

/** Write profiles a connector already read (a Teams roster page) into the cache. Re-checks nothing. */
export async function cacheProfiles(installId: string, profiles: SurfaceUserProfile[]): Promise<void> {
  for (const p of profiles) await upsertProfile(installId, p);
}

/**
 * Cached profile (≤ 24h), else fetched through the connector and cached.
 * `noStale`: a failed fetch gives null, never the expired row (the guard's member read).
 */
export async function getProfile(
  installId: string,
  surfaceUserId: string,
  opts: { refresh?: boolean; noStale?: boolean; cacheOnly?: boolean } = {},
): Promise<SurfaceUserProfile | null> {
  const row = (await getDb().get("SELECT * FROM surface_users_cache WHERE install_id = ? AND surface_user_id = ?", [
    installId,
    surfaceUserId,
  ])) as any;
  if (row && !opts.refresh && Date.now() - Date.parse(row.fetched_at) < USER_CACHE_TTL_MS) return rowToProfile(row);
  if (opts.cacheOnly) return null;
  // A forced refresh is strict: if the surface can't answer now, there is no
  // profile — never a stale cached one (re-review M6).
  const fallback = opts.refresh || opts.noStale ? null : row ? rowToProfile(row) : null;
  const install = await getInstall(installId);
  const connector = install ? getConnector(install.surface) : null;
  if (!install || !connector) return fallback;
  let fetched: SurfaceUserProfile | null = null;
  try {
    fetched = await connector.userProfile(installRef(install), surfaceUserId);
  } catch (err) {
    logCaught("identity", err, { install: installId, call: "user_profile" }, "warn");
    fetched = null;
  }
  if (!fetched) return fallback;
  await upsertProfile(installId, fetched);
  return fetched;
}

/** Bulk fill keeps every cached profile inside the 24 h TTL, so member reads stay off users.info. */
export const PROFILE_WARM_EVERY_MS = 12 * 60 * 60_000;
const MAX_WARM_PAGES = 500; // 100k profiles
const MAX_WARM_WAITS = 10; // Retry-After waits per fill
const MAX_WARM_WAIT_SEC = 120; // cap on one Retry-After wait
export const WARM_RETRY_MS = 5 * 60_000; // a failed fill is retried this soon
// ponytail: per-server memory; each server fills once per 12 h. A DB timestamp when that is too many calls.
const lastWarm = new Map<string, number>();

/** Fill `surface_users_cache` from the connector's bulk list (Slack users.list). Returns profiles written. */
export async function warmProfiles(installId: string): Promise<number> {
  const install = await getInstall(installId);
  const connector = install ? getConnector(install.surface) : null;
  if (!install || install.status !== "active" || !connector?.listProfiles) return 0;
  let cursor = "";
  let written = 0;
  let waits = 0;
  for (let page = 0; page < MAX_WARM_PAGES; ) {
    let r: { profiles: SurfaceUserProfile[]; next: string };
    try {
      r = await connector.listProfiles(installRef(install), cursor);
    } catch (err) {
      if (err instanceof SurfaceRateLimited && waits++ < MAX_WARM_WAITS) {
        await new Promise((ok) => setTimeout(ok, Math.min(err.retryAfterSec, MAX_WARM_WAIT_SEC) * 1000));
        continue; // same page again
      }
      logCaught("identity", err, { install: installId, call: "users_list" }, "warn");
      // Failed fill: the guard round tries again in 5 min, not 12 h.
      lastWarm.set(installId, Date.now() - PROFILE_WARM_EVERY_MS + WARM_RETRY_MS);
      return written;
    }
    for (const p of r.profiles) await upsertProfile(installId, p);
    written += r.profiles.length;
    page++;
    if (!r.next) break;
    cursor = r.next;
  }
  return written;
}

/** Start a background fill for every active install not filled in the last 12 h (rides the guard round). */
export async function warmDueProfiles(now: number = Date.now()): Promise<void> {
  const installs = (await getDb().all("SELECT id FROM surface_installs WHERE status = 'active'")) as Array<{ id: string }>;
  for (const { id } of installs) warmNow(id, now);
}

const warming = new Set<string>();

/** Is a member-profile fill running for this install now? Starts nothing (po-1810). */
export function profilesWarming(installId: string): boolean {
  return warming.has(installId);
}

/** Start the fill if due (also a cold member read, not only the guard round). True while a fill runs. */
export function warmNow(installId: string, now: number = Date.now()): boolean {
  if (warming.has(installId)) return true;
  if (now - (lastWarm.get(installId) ?? -Infinity) < PROFILE_WARM_EVERY_MS) return false;
  lastWarm.set(installId, now);
  warming.add(installId);
  track(warmProfiles(installId).finally(() => warming.delete(installId)), "profile_warm");
  return true;
}

/**
 * `user_change` (AC-IDN-08): refresh the cache only. A changed email never
 * re-points or revokes an existing link. Guest/restricted changes can move
 * the guard, so the bindings this person is a member of are re-checked.
 */
export async function recordUserChange(installId: string, p: SurfaceUserProfile): Promise<void> {
  await upsertProfile(installId, p);
  await invalidateUserGuards(installId, p.surface_user_id);
}

// ─── auto-match ────────────────────────────────────────────────────────────

/** Verified domains: the deployment's OIDC sign-in allowlist, when set (V14). */
function verifiedDomains(): string[] {
  return config.OIDC_ALLOWED_DOMAINS;
}

/**
 * Community users in the install's owning org with this email
 * (case-insensitive). Self-hosted: the deployment is the org. Shared
 * deployment: the home nest's org domains bound it, and none → nobody.
 */
async function candidatesFor(install: InstallRow, email: string): Promise<{ list: AutoMatchCandidate[]; outsideOrg: boolean }> {
  const rows = (await getDb().all(
    "SELECT id, email, email_verified_at FROM users WHERE LOWER(email) = ? AND COALESCE(is_service, 0) = 0",
    [email.trim().toLowerCase()],
  )) as Array<{ id: string; email: string; email_verified_at: string | null }>;
  let inOrg = rows;
  if (config.SHARED_DEPLOYMENT) {
    const nest = install.home_nest_id
      ? ((await getDb().get("SELECT org_domains FROM nests WHERE id = ?", [install.home_nest_id])) as { org_domains: string | null } | undefined)
      : undefined;
    const domains = parseOrgDomains(nest?.org_domains ?? null).map((d) => d.toLowerCase());
    inOrg = rows.filter((r) => {
      const d = emailDomain(r.email);
      return !!d && domains.includes(d);
    });
  }
  return {
    list: inOrg.map((r) => ({ id: r.id, email: r.email, email_verified: !!r.email_verified_at })),
    outsideOrg: rows.length > 0 && inOrg.length === 0,
  };
}

async function verdictFor(install: InstallRow, surfaceUserId: string, profile: SurfaceUserProfile | null): Promise<AutoMatchVerdict> {
  const blocked = await isBlocked(install.id, surfaceUserId);
  const { list: candidates, outsideOrg } = profile?.email ? await candidatesFor(install, profile.email) : { list: [], outsideOrg: false };
  const v = autoMatchVerdict({
    profile,
    install: { surface: install.surface, home_team_id: homeTenant(install), enterprise_id: install.enterprise_id },
    candidates,
    verifiedDomains: verifiedDomains(),
    blocked,
  });
  if (!v.ok) return v.reason === "no_match" && outsideOrg ? { ok: false, reason: "org_domain" } : v;
  // One link per (install, Community user): someone already linked under a
  // different surface id is not auto-matched again.
  const existing = await activeLinkForUser(install.id, v.userId);
  if (existing && existing.surface_user_id !== surfaceUserId) return { ok: false, reason: "ambiguous" };
  return v;
}

/** `explain`: when Slack only lacks email confirmation, report the next rule that fails instead. */
export async function evaluateAutoMatch(installId: string, surfaceUserId: string, opts: { explain?: boolean } = {}): Promise<AutoMatchVerdict> {
  const install = await installOrThrow(installId);
  const p = await getProfile(installId, surfaceUserId);
  const v = await verdictFor(install, surfaceUserId, p);
  if (!opts.explain || v.ok || v.reason !== "email_unconfirmed" || !p?.email) return v;
  const next = await verdictFor(install, surfaceUserId, { ...p, email_confirmed: true });
  return next.ok ? v : next;
}

/**
 * The user an unlinked member would auto-match if Slack had confirmed their
 * email (an invited member, say). Capture presence only: never a link or a reader.
 */
export async function unconfirmedEmailMatch(install: InstallRow, surfaceUserId: string): Promise<string | null> {
  // Cached profile read; confirmed or email-less members stop here, before any match query.
  const p = await getProfile(install.id, surfaceUserId);
  if (!p?.email || p.email_confirmed === true) return null;
  const v = await verdictFor(install, surfaceUserId, { ...p, email_confirmed: true });
  return v.ok ? v.userId : null;
}

/**
 * The Community user a surface user maps to, for the guard and the
 * connector contract's resolveIdentity: active link, else a passing
 * auto-match. Creates nothing.
 */
export async function resolveIdentity(installId: string, surfaceUserId: string): Promise<string | null> {
  const link = await activeLink(installId, surfaceUserId);
  if (link) return link.community_user_id;
  const install = await getInstall(installId);
  if (!install) return null;
  const v = await verdictFor(install, surfaceUserId, await getProfile(installId, surfaceUserId));
  return v.ok ? v.userId : null;
}

// ─── link creation ─────────────────────────────────────────────────────────

const LINK_HOW: Partial<Record<LinkMethod, string>> = {
  auto_email: "matched by your verified email",
  oauth: "when you signed in to Slack from your Account page",
};

async function createLink(input: {
  install: InstallRow;
  surfaceUserId: string;
  communityUserId: string;
  method: LinkMethod;
  confirmed: boolean;
  surfaceEmail?: string | null;
}): Promise<LinkRow> {
  const id = uuid();
  const now = nowIso();
  try {
    await getDb().run(
      `INSERT INTO surface_identity_links (id, org_id, install_id, surface, surface_user_id, community_user_id, method, status,
         first_use_confirmed_at, surface_email_at_link, auto_match_blocked, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, 0, ?, ?)`,
      [
        id,
        ORG_ID,
        input.install.id,
        input.install.surface,
        input.surfaceUserId,
        input.communityUserId,
        input.method,
        input.confirmed ? now : null,
        input.surfaceEmail ?? null,
        now,
        now,
      ],
    );
  } catch (err) {
    // Usually the unique index (already linked); the line says if it was not.
    logCaught("identity", err, { install: input.install.id, call: "insert_link" }, "warn");
    throw new ConflictError("That surface user is already linked.");
  }
  await invalidateInstallGuards(input.install.id);
  if (input.method !== "explicit") {
    await recordNotice({
      kind: "link_created",
      audience: "user",
      recipientUserId: input.communityUserId,
      detail: { channel: "email", method: input.method, surface: input.install.surface },
      subject: "Your account was linked to a chat identity",
      text: `Your ContextNest account was linked to a ${input.install.surface} user in a connected workspace (${LINK_HOW[input.method] ?? "through a sign-in link"}). Not you? Revoke it from the Surfaces page or ask your administrator.`,
    });
  }
  return (await getDb().get("SELECT * FROM surface_identity_links WHERE id = ?", [id])) as LinkRow;
}

/** Explicit admin self-link (and admin-created links). No first-use confirm. */
export async function linkExplicit(input: { installId: string; surfaceUserId: string; communityUserId: string }): Promise<LinkRow> {
  const install = await installOrThrow(input.installId);
  const existing = await activeLink(install.id, input.surfaceUserId);
  if (existing) {
    if (existing.community_user_id === input.communityUserId) return existing;
    throw new ConflictError("That surface user is already linked to another account.");
  }
  const other = await activeLinkForUser(install.id, input.communityUserId);
  if (other) throw new ConflictError("That account is already linked to another user in this workspace.");
  return createLink({ install, surfaceUserId: input.surfaceUserId, communityUserId: input.communityUserId, method: "explicit", confirmed: true });
}

/**
 * The Slack OAuth callback's last step (S2a calls this after verifying
 * `state` and ownership): the installer's `authed_user.id` → the admin whose
 * session minted the state (AC-IDN-01).
 */
export function completeInstallerLink(input: { installId: string; authedUserId: string; communityUserId: string }): Promise<LinkRow> {
  return linkExplicit({ installId: input.installId, surfaceUserId: input.authedUserId, communityUserId: input.communityUserId });
}

/** Why Connect Slack refused to link (PO-1762 D3). */
export class ConnectRefused extends ConflictError {
  constructor(
    public readonly code: "linked_to_someone_else" | "already_connected",
    message: string,
    public readonly existing: LinkRow,
  ) {
    super(message);
  }
}

/**
 * Connect Slack (PO-1762 D3, D4): the person signed in to both accounts, so
 * the link needs no email match and is confirmed at once. The caller has
 * already checked the Slack account is a full member of the workspace.
 *
 * - The Slack user linked to someone else: refused ("ask an administrator").
 * - This person linked to a different Slack user there: refused ("disconnect first").
 * - The same pair again: the existing link, unchanged.
 *
 * Two returns at the same moment can both pass these checks. The unique
 * indexes on active links (one per Slack user, one per person) stop the second
 * insert, and the loser gets the same answer as if it had come second.
 */
export async function linkByOAuth(input: {
  installId: string;
  surfaceUserId: string;
  communityUserId: string;
  surfaceEmail: string | null;
}): Promise<{ link: LinkRow; created: boolean }> {
  const install = await installOrThrow(input.installId);
  const settled = await oauthLinkVerdict(install.id, input);
  if (settled) return settled;
  try {
    const link = await createLink({
      install,
      surfaceUserId: input.surfaceUserId,
      communityUserId: input.communityUserId,
      method: "oauth",
      confirmed: true,
      surfaceEmail: input.surfaceEmail,
    });
    return { link, created: true };
  } catch (err) {
    if (!(err instanceof ConflictError)) throw err;
    const raced = await oauthLinkVerdict(install.id, input);
    if (raced) return raced;
    throw err;
  }
}

/** linkByOAuth's checks: the existing link for the same pair, a refusal, or null when the link may be made. */
async function oauthLinkVerdict(
  installId: string,
  input: { surfaceUserId: string; communityUserId: string },
): Promise<{ link: LinkRow; created: false } | null> {
  const existing = await activeLink(installId, input.surfaceUserId);
  if (existing) {
    if (existing.community_user_id === input.communityUserId) return { link: existing, created: false };
    throw new ConnectRefused("linked_to_someone_else", "That Slack account is already linked to another ContextNest account. Ask an administrator to remove that link first.", existing);
  }
  const other = await activeLinkForUser(installId, input.communityUserId);
  if (other) throw new ConnectRefused("already_connected", "You're already connected to another Slack account in this workspace. Disconnect first.", other);
  return null;
}

/** The person's own switch for Slack DMs on one link (PO-1762 D1). */
export async function setApprovalsDm(linkId: string, on: boolean): Promise<LinkRow> {
  const r = await getDb().run("UPDATE surface_identity_links SET approvals_dm = ?, updated_at = ? WHERE id = ? AND status = 'active'", [on ? 1 : 0, nowIso(), linkId]);
  // Revoked between the caller's lookup and this update: say so, rather than answer with the old value.
  if (!r.changes) throw new NotFoundError("You're not connected to Slack in that workspace.");
  const link = await getLink(linkId);
  if (!link) throw new NotFoundError("Link not found");
  return link;
}

/** The person's newest link in a workspace, whatever its status (the Account card's Reconnect state). */
export async function latestLinkForUser(installId: string, communityUserId: string): Promise<LinkRow | null> {
  return (
    ((await getDb().get(
      "SELECT * FROM surface_identity_links WHERE install_id = ? AND community_user_id = ? ORDER BY CASE WHEN status = 'active' THEN 0 ELSE 1 END, created_at DESC LIMIT 1",
      [installId, communityUserId],
    )) as LinkRow | undefined) ?? null
  );
}

// ─── one-time link tokens ──────────────────────────────────────────────────

export async function issueLinkToken(input: { installId: string; surfaceUserId: string; nestId?: string | null; now?: number }): Promise<string> {
  await installOrThrow(input.installId);
  const now = input.now ?? Date.now();
  const recent = (await getDb().get(
    "SELECT COUNT(*) AS n FROM surface_link_tokens WHERE install_id = ? AND surface_user_id = ? AND purpose = 'link' AND created_at > ?",
    [input.installId, input.surfaceUserId, nowIso(now - LINK_TOKEN_TTL_MS)],
  )) as { n: number | string } | undefined;
  if (Number(recent?.n ?? 0) >= LINK_TOKENS_PER_WINDOW) {
    throw new AppError(429, "Too many sign-in links were requested. Try again in a few minutes.");
  }
  const token = randomBytes(32).toString("base64url");
  await getDb().run(
    `INSERT INTO surface_link_tokens (token_hash, purpose, install_id, surface_user_id, nest_id, expires_at, created_at)
     VALUES (?, 'link', ?, ?, ?, ?, ?)`,
    [sha256(token), input.installId, input.surfaceUserId, input.nestId ?? null, nowIso((input.now ?? Date.now()) + LINK_TOKEN_TTL_MS), nowIso(input.now)],
  );
  return token;
}

export function linkUrl(token: string): string {
  const base = (config.PUBLIC_BASE_URL || "").replace(/\/$/, "");
  return `${base}/link/${token}`;
}

async function tokenRow(token: string) {
  return (await getDb().get("SELECT * FROM surface_link_tokens WHERE token_hash = ? AND purpose = 'link'", [sha256(token)])) as
    | { token_hash: string; install_id: string; surface_user_id: string; nest_id: string | null; expires_at: string; used_at: string | null }
    | undefined;
}

/** What the link page shows: both identities, so a forwarded link is obvious. Signed out → `userId` null. */
export async function describeLinkToken(
  token: string,
  userId: string | null,
  now = Date.now(),
): Promise<{ ok: true; surface_identity: string; community_identity: string } | { ok: false; reason: "invalid" | "expired" | "used" }> {
  const row = await tokenRow(token);
  if (!row) return { ok: false, reason: "invalid" };
  if (row.used_at) return { ok: false, reason: "used" };
  if (Date.parse(row.expires_at) <= now) return { ok: false, reason: "expired" };
  const install = await getInstall(row.install_id);
  const p = await getProfile(row.install_id, row.surface_user_id);
  const u = userId ? ((await getDb().get("SELECT email FROM users WHERE id = ?", [userId])) as { email?: string } | undefined) : undefined;
  const surfaceName = p?.display_name ? `@${p.display_name}` : row.surface_user_id;
  return {
    ok: true,
    surface_identity: `${install?.surface === "teams" ? "Teams" : "Slack"} user ${surfaceName} (${p?.email ?? "email unknown"})`,
    community_identity: userId ? `signed in as ${u?.email ?? "unknown"}` : "not signed in",
  };
}

export type RedeemResult =
  | { ok: true; linked: true; executed: false; message: string; linkId: string }
  | { ok: false; reason: "invalid" | "expired" | "used" | "mismatch" | "already_linked"; review_id?: string; message: string };

export const CLICK_AGAIN = "Linked. Nothing was approved or rejected yet: go back and click the button again.";

export async function redeemLinkToken(input: { token: string; userId: string; now?: number }): Promise<RedeemResult> {
  const now = input.now ?? Date.now();
  const row = await tokenRow(input.token);
  if (!row) return { ok: false, reason: "invalid", message: "This link isn't valid." };
  if (row.used_at) return { ok: false, reason: "used", message: "This link was already used." };
  if (Date.parse(row.expires_at) <= now) return { ok: false, reason: "expired", message: "This link has expired. Click the button again for a new one." };
  // Single use: claim it before anything else (compare-and-set).
  const claimed = await getDb().run("UPDATE surface_link_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL", [
    nowIso(now),
    row.token_hash,
  ]);
  if (claimed.changes === 0) return { ok: false, reason: "used", message: "This link was already used." };

  const install = await installOrThrow(row.install_id);
  const finish = (outcome: string, userId: string | null = input.userId) =>
    getDb().run("UPDATE surface_link_tokens SET outcome = ?, community_user_id = ? WHERE token_hash = ?", [outcome, userId, row.token_hash]);

  // Fresh from the surface, never the 24h cache: the email must be one the
  // surface itself has confirmed (M6), exactly as auto-match requires.
  const p = await getProfile(install.id, row.surface_user_id, { refresh: true });
  const u = (await getDb().get("SELECT email, email_verified_at FROM users WHERE id = ?", [input.userId])) as
    | { email: string; email_verified_at: string | null }
    | undefined;
  const surfaceEmail = p?.email_confirmed === true ? (p.email?.trim().toLowerCase() ?? null) : null;
  const userEmail = u?.email?.trim().toLowerCase() ?? null;
  const matches = !!surfaceEmail && !!userEmail && !!u?.email_verified_at && surfaceEmail === userEmail;
  if (!matches) {
    let reviewId: string | undefined;
    const today = (await getDb().get(
      "SELECT COUNT(*) AS n FROM surface_link_reviews WHERE install_id = ? AND surface_user_id = ? AND created_at > ?",
      [install.id, row.surface_user_id, nowIso(now - 24 * 60 * 60_000)],
    )) as { n: number | string } | undefined;
    if (Number(today?.n ?? 0) < LINK_REVIEWS_PER_DAY) {
      reviewId = uuid();
      await getDb().run(
        `INSERT INTO surface_link_reviews (id, install_id, surface_user_id, surface_email, community_user_id, community_email, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
        [reviewId, install.id, row.surface_user_id, p?.email ?? null, input.userId, u?.email ?? null, nowIso(now), nowIso(now)],
      );
    }
    await finish("refused_review");
    return {
      ok: false,
      reason: "mismatch",
      review_id: reviewId,
      message: "These accounts couldn't be matched, so they were not linked. An administrator has been asked to review it.",
    };
  }
  if ((await activeLink(install.id, row.surface_user_id)) || (await activeLinkForUser(install.id, input.userId))) {
    await finish("refused_already_linked");
    return { ok: false, reason: "already_linked", message: "One of these accounts is already linked." };
  }
  const link = await createLink({
    install,
    surfaceUserId: row.surface_user_id,
    communityUserId: input.userId,
    method: "one_time",
    confirmed: false,
    surfaceEmail: p?.email ?? null,
  });
  await finish("linked");
  // An account with no address can't file an ask an owner could answer:
  // say the plain message rather than "the owners were asked" (review).
  const access = !row.nest_id ? "member" : u?.email ? await applyLinkAccess(row.nest_id, input.userId, u.email) : "neutral";
  return { ok: true, linked: true, executed: false, message: LINK_ACCESS_MESSAGE[access], linkId: link.id };
}

/** What a link did to the person's access to the card's nest (PO-1624). */
export type LinkAccessOutcome = "member" | "granted" | "requested" | "none" | "neutral";

export const LINK_ACCESS_MESSAGE: Record<LinkAccessOutcome, string> = {
  member: CLICK_AGAIN,
  granted: CLICK_AGAIN,
  requested:
    "Linked. You do not have access to this nest yet, so we asked the owners of the nest to give you view access. You get a notice when they decide.",
  none: "Linked. You do not have access to this nest. Ask an owner to share it with you.",
  // A nest a link never opens (sealed DM, a channel's own nest) or a fault
  // before we knew: say nothing about access, as before PO-1624.
  neutral: CLICK_AGAIN,
};

/**
 * A private channel's own nest (PO-1555 container nest). Its people come from
 * the channel only, so a link never adds anyone. Fails CLOSED: only a database
 * without the table means "not a channel nest".
 */
async function isContainerNest(nestId: string): Promise<boolean> {
  try {
    return !!(await getDb().get("SELECT 1 AS x FROM container_nests WHERE nest_id = ? LIMIT 1", [nestId]));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/no such table:\s*container_nests\b|relation "container_nests" does not exist/i.test(msg)) return false;
    logCaught("identity", err, { nest: nestId, call: "container_nest" }, "warn");
    return true;
  }
}

/**
 * What a Slack account link does to access on the nest the click came from,
 * as the nest's owner chose (`slack_link_access`, PO-1624, decided by Misha
 * 2026-12-04): ask_owner files an access request for view access that the
 * owner and admins decide; automatic adds a reader at once (the PO-1576
 * behaviour); off does nothing. A sealed personal (DM) nest or a channel's
 * own nest never grants and never asks, in any mode. Never fails the link.
 */
async function applyLinkAccess(nestId: string, userId: string, email: string): Promise<LinkAccessOutcome> {
  try {
    if ((await resolveNestPermission(nestId, userId)) !== "none") return "member";
    if (await surfacesPersonalOwner(nestId)) return "neutral";
    const { sealedNest } = await import("../sealed.js");
    if (await sealedNest(nestId)) return "neutral";
    if (await isContainerNest(nestId)) return "neutral";
    const { nestSlackLinkAccess } = await import("../../nests/service.js");
    const mode = await nestSlackLinkAccess(nestId);
    if (mode === "off") return "none";
    if (mode === "automatic") {
      await addCollaborator({ nestId, userId, permission: "read" });
      return "granted";
    }
    const { createAccessRequest } = await import("../../governance/access-request-service.js");
    await createAccessRequest({
      nestId,
      requesterId: userId,
      requesterEmail: email,
      targetType: "nest",
      level: "read",
      note: "Linked their Slack account from a card in this nest.",
      viaSurfaceLink: true,
      baseUrl: config.PUBLIC_BASE_URL || undefined,
    });
    return "requested";
  } catch (err) {
    // A denial cooldown (429), the pending cap or an archived nest: the link
    // stands, and the person is told to ask an owner. Any other fault says
    // nothing about access (review of #692): we may not know they lack it.
    logCaught("identity", err, { nest: nestId, call: "link_access" }, "warn");
    return err instanceof AppError ? "none" : "neutral";
  }
}

// ─── the actor behind a commit-class click ─────────────────────────────────

export type ActorResolution =
  | { status: "rate_limited"; message: string }
  | { status: "ok"; userId: string; linkId: string }
  | { status: "confirm"; linkId: string; userId: string; verb: CommitVerb; prompt: string }
  | { status: "needs_link"; token: string; url: string; reason: string };

async function confirmPrompt(link: LinkRow, verb: CommitVerb) {
  const u = (await getDb().get("SELECT name, email FROM users WHERE id = ?", [link.community_user_id])) as { name: string | null; email: string };
  return firstUsePrompt(verb, { name: u?.name ?? null, email: u?.email ?? "" });
}

function assertVerb(action: string): CommitVerb {
  if (!(COMMIT_VERBS as readonly string[]).includes(action)) throw new ValidationError(`Unknown action: ${action}`);
  return action as CommitVerb;
}

/**
 * Who is acting when a surface user clicks a commit-class action. An active
 * link → that user (first-use confirm pending for auto/one-time links). No
 * link → auto-match (creating the auto_email link, with confirm) → otherwise
 * a one-time link.
 */
export async function resolveActor(input: { installId: string; surfaceUserId: string; action: string; nestId?: string | null; now?: number }): Promise<ActorResolution> {
  const verb = assertVerb(input.action);
  const install = await installOrThrow(input.installId);
  let link = await activeLink(install.id, input.surfaceUserId);
  if (!link) {
    const profile = await getProfile(install.id, input.surfaceUserId);
    const v = await verdictFor(install, input.surfaceUserId, profile);
    if (v.ok) {
      try {
        link = await createLink({
          install,
          surfaceUserId: input.surfaceUserId,
          communityUserId: v.userId,
          method: "auto_email",
          confirmed: false,
          surfaceEmail: profile?.email ?? null,
        });
      } catch (err) {
        logCaught("identity", err, { install: install.id, call: "auto_link" }, "warn");
        link = await activeLink(install.id, input.surfaceUserId); // a concurrent click linked it
      }
    }
    if (!link) {
      let token: string;
      try {
        token = await issueLinkToken({ installId: install.id, surfaceUserId: input.surfaceUserId, nestId: input.nestId, now: input.now });
      } catch (err) {
        if (err instanceof AppError && err.statusCode === 429) return { status: "rate_limited", message: err.message };
        throw err;
      }
      return { status: "needs_link", token, url: linkUrl(token), reason: v.ok ? "conflict" : v.reason };
    }
  }
  const needsConfirm = (link.method === "auto_email" || link.method === "one_time") && !link.first_use_confirmed_at;
  if (needsConfirm) {
    return { status: "confirm", linkId: link.id, userId: link.community_user_id, verb, prompt: await confirmPrompt(link, verb) };
  }
  return { status: "ok", userId: link.community_user_id, linkId: link.id };
}

/**
 * The first-use confirm's answer (N3). "yes" confirms the link and hands
 * back the ORIGINAL action — the caller continues exactly that flow (a Reject
 * goes to the reason step, never to approve). "not_me" executes nothing,
 * revokes the link, blocks auto-match and tells the org admins.
 */
export async function confirmFirstUse(input: {
  linkId: string;
  action: string;
  answer: "yes" | "not_me";
}): Promise<{ status: "continue"; action: CommitVerb; userId: string } | { status: "revoked"; executed: false }> {
  const verb = assertVerb(input.action);
  const link = (await getDb().get("SELECT * FROM surface_identity_links WHERE id = ?", [input.linkId])) as LinkRow | undefined;
  if (!link || link.status !== "active") throw new NotFoundError("Link not found");
  if (input.answer === "yes") {
    await getDb().run("UPDATE surface_identity_links SET first_use_confirmed_at = ?, updated_at = ? WHERE id = ? AND first_use_confirmed_at IS NULL", [
      nowIso(),
      nowIso(),
      link.id,
    ]);
    return { status: "continue", action: verb, userId: link.community_user_id };
  }
  await revokeLink({ linkId: link.id, byUserId: null, reason: "not_me" });
  await recordNotice({
    kind: "link_disowned",
    audience: "admins",
    detail: { surface: link.surface, method: link.method },
    subject: "A linked chat identity was disowned",
    text: "Someone who was matched to a ContextNest account answered \"That's not me\". The link was revoked and automatic matching is blocked for that chat user until an administrator clears it on the Surfaces page.",
  });
  return { status: "revoked", executed: false };
}

// ─── admin surface ─────────────────────────────────────────────────────────

/** Revoke (immediate). Any revoke blocks auto-match for the pair until an admin clears it. */
export async function revokeLink(input: { linkId: string; byUserId: string | null; reason?: string | null }): Promise<LinkRow> {
  const link = (await getDb().get("SELECT * FROM surface_identity_links WHERE id = ?", [input.linkId])) as LinkRow | undefined;
  if (!link) throw new NotFoundError("Link not found");
  if (link.status === "active") {
    // Round 9 (R5-L1): someone else (an admin) removing a sealed-nest owner's
    // link removes their Slack alert channel — tell them first, while it works.
    if (input.byUserId && input.byUserId !== link.community_user_id) {
      const { alertSealedOwnerSlackRemoval } = await import("../signin-alerts.js");
      await alertSealedOwnerSlackRemoval(link.community_user_id, link.install_id, "link");
    }
    await getDb().run(
      `UPDATE surface_identity_links SET status = 'revoked', auto_match_blocked = 1, revoked_at = ?, revoked_by = ?, revoke_reason = ?, updated_at = ?
       WHERE id = ?`,
      [nowIso(), input.byUserId, input.reason ?? null, nowIso(), link.id],
    );
    await invalidateInstallGuards(link.install_id);
    // Approvals in Slack (PO-1762 D8): review DMs sent under this link say
    // "No longer connected" at once. Background; never fails the revoke.
    track(import("./approval-dm-service.js").then((m) => m.disconnectLinkDms(link.id)), "approval dm disconnect");
  }
  return (await getDb().get("SELECT * FROM surface_identity_links WHERE id = ?", [link.id])) as LinkRow;
}

export async function clearAutoMatchBlock(installId: string, surfaceUserId: string): Promise<number> {
  const r = await getDb().run(
    "UPDATE surface_identity_links SET auto_match_blocked = 0, updated_at = ? WHERE install_id = ? AND surface_user_id = ? AND auto_match_blocked = 1",
    [nowIso(), installId, surfaceUserId],
  );
  await invalidateInstallGuards(installId);
  return r.changes;
}

export async function getLink(id: string): Promise<LinkRow | null> {
  return ((await getDb().get("SELECT * FROM surface_identity_links WHERE id = ?", [id])) as LinkRow | undefined) ?? null;
}

/** A link with the names a person recognises; each is null when unknown. */
export interface LinkListRow extends LinkRow {
  community_email: string | null;
  community_name: string | null;
  slack_name: string | null;
  team_id: string | null;
  team_name: string | null;
}

export async function listLinks(filter: { communityUserId?: string } = {}): Promise<LinkListRow[]> {
  return (await getDb().all(
    `SELECT l.*, u.email AS community_email, u.name AS community_name, p.display_name AS slack_name, i.team_id, i.team_name
       FROM surface_identity_links l
       LEFT JOIN users u ON u.id = l.community_user_id
       LEFT JOIN surface_installs i ON i.id = l.install_id
       LEFT JOIN surface_users_cache p ON p.install_id = l.install_id AND p.surface_user_id = l.surface_user_id
      ${filter.communityUserId ? "WHERE l.community_user_id = ?" : ""}
      ORDER BY l.created_at DESC`,
    filter.communityUserId ? [filter.communityUserId] : [],
  )) as LinkListRow[];
}

export async function listLinkReviews(status: string | null = "pending") {
  return status
    ? await getDb().all("SELECT * FROM surface_link_reviews WHERE status = ? ORDER BY created_at DESC", [status])
    : await getDb().all("SELECT * FROM surface_link_reviews ORDER BY created_at DESC");
}

export async function decideLinkReview(input: { reviewId: string; decision: "approve" | "deny"; byUserId: string }) {
  const r = (await getDb().get("SELECT * FROM surface_link_reviews WHERE id = ?", [input.reviewId])) as any;
  if (!r) throw new NotFoundError("Link review not found");
  if (r.status !== "pending") throw new ConflictError("This review was already decided.");
  if (input.decision !== "approve" && input.decision !== "deny") throw new ValidationError("decision must be approve or deny");
  // Conflict check before the claim, so a 409 leaves the review pending (deniable).
  const install = input.decision === "approve" ? await installOrThrow(r.install_id) : null;
  if (install && ((await activeLink(install.id, r.surface_user_id)) || (await activeLinkForUser(install.id, r.community_user_id)))) {
    throw new ConflictError("One of these accounts is already linked.");
  }
  const claimed = await getDb().run(
    "UPDATE surface_link_reviews SET status = ?, decided_by = ?, decided_at = ?, updated_at = ? WHERE id = ? AND status = 'pending'",
    [input.decision === "approve" ? "approved" : "denied", input.byUserId, nowIso(), nowIso(), r.id],
  );
  if (claimed.changes === 0) throw new ConflictError("This review was already decided.");
  let link: LinkRow | null = null;
  if (install) {
    link = await createLink({
      install,
      surfaceUserId: r.surface_user_id,
      communityUserId: r.community_user_id,
      method: "admin_review",
      confirmed: false,
      surfaceEmail: r.surface_email,
    });
  }
  return { review: await getDb().get("SELECT * FROM surface_link_reviews WHERE id = ?", [r.id]), link };
}

/**
 * Retention for one-time links and link reviews (L4), run from the existing
 * hourly retention sweep: tokens expired for more than a day, and decided
 * reviews older than 90 days.
 */
export async function purgeLinkArtifacts(now = Date.now()): Promise<{ tokens: number; reviews: number }> {
  const tokens = await getDb().run("DELETE FROM surface_link_tokens WHERE expires_at < ?", [nowIso(now - 24 * 60 * 60_000)]);
  const reviews = await getDb().run("DELETE FROM surface_link_reviews WHERE status <> 'pending' AND decided_at < ?", [
    nowIso(now - 90 * 24 * 60 * 60_000),
  ]);
  return { tokens: tokens.changes, reviews: reviews.changes };
}
