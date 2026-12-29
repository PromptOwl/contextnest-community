import { getDb } from "../db/client.js";
import { isLicenseAdminUserId, isLicenseAdminEmail } from "../auth/license.js";
import { auditSealedRefusal, sealedNest } from "../surfaces/sealed.js";
import { isSuperAdmin } from "../governance/access-service.js";
import {
  resolveTeamRolesFromShared,
  parseSharedTeams,
} from "../governance/teams-service.js";
import { teamRoleToPermission } from "../governance/roles.js";
import { ANON_USER_ID } from "./constants.js";
import { isOAuthAppUser, requestAccessCache } from "./request-cache.js";
import { startPhase } from "./server-timing.js";
import { config } from "../config.js";
import { parseAgentPrincipalEmail } from "../agents/principals.js";

export type NestPermission = "none" | "read" | "write" | "admin" | "owner";

/**
 * The /admin/* operator gate: open mode (the anonymous admin), the license
 * admin, or a superadmin. One definition for REST (app.ts) and the MCP tools
 * that mirror admin settings (PO-1430).
 */
export async function serverAdminAllowed(userId: string | undefined): Promise<boolean> {
  return config.AUTH_MODE === "open" || (!!userId && (await isServerAdminUserId(userId)));
}

/**
 * Canonical server-admin check by user id: the license admin OR a superadmin
 * (access.yaml `super_admins` ∪ the DB-granted set). Use this for operator
 * surfaces (teammates, unsynced folders, /admin/*) so every gate resolves
 * the same way.
 */
export async function isServerAdminUserId(userId: string): Promise<boolean> {
  if (await isLicenseAdminUserId(userId)) return true;
  const row = (await getDb().get(
    "SELECT email FROM users WHERE id = ?",
    [userId],
  )) as { email?: string } | undefined;
  return !!row?.email && isSuperAdmin(row.email);
}

const PERMISSION_LEVELS: Record<NestPermission, number> = {
  none: 0,
  read: 1,
  write: 2,
  admin: 3,
  owner: 4,
};

/**
 * Resolve a user's effective permission on a nest.
 *
 * Resolution order:
 * 1. Nest owner -> 'owner'
 * 2. Anon-owned nest + caller is license-admin -> 'owner'
 *    (admin keeps full control over the ungoverned commons even after the
 *    nest is flipped to private — otherwise only the anon user could
 *    manage it and there's no login path for anon.)
 * 3. Server admin (license admin OR access.yaml super_admins) -> 'admin'
 *    on EVERY nest (visibility + collaborators), matching the documented
 *    "always allowed on every nest". Not 'owner': owner-only actions
 *    (delete/transfer) stay with the real owner.
 * 4. Direct user grant in nest_collaborators -> that permission
 * 5. Nest visibility = 'public' -> 'read'
 * 6. Otherwise -> 'none'
 */
/**
 * Every fact a permission decision needs about (nest, caller), plus the two
 * answers derived from them.
 *
 * `resolveNestPermission` and `isPublicReader` used to re-fetch the same rows
 * one query at a time — and both are called on the hot path (every node read,
 * every MCP tool call, every dashboard card). Between them they cost 6+T
 * queries twice over, where three of those were the SAME `SELECT email FROM
 * users` (the license-admin check does its own). One row now answers both.
 *
 * Teams stay out of the join: membership lives as JSON in `teams.members`, not
 * a table this can join to. `shared_teams` rides along on the nest row, so when
 * teams ARE shared onto the nest it costs one further query for all of them —
 * and only when the answer isn't already settled at admin/owner.
 */
export interface NestAccess {
  exists: boolean;
  ownerId: string | null;
  visibility: string | null;
  callerEmail: string | null;
  /** Raw `nest_collaborators.permission`, before any merge. */
  collaboratorPermission: NestPermission | null;
  /** An active steward row matches the caller's email. */
  isSteward: boolean;
  /** The caller holds at least one document/folder share grant here, or a
   *  document/tag-scoped steward row (which reads like a grant). */
  hasGrant: boolean;
  /** Merged, highest-wins nest permission — what routes gate on. Already
   *  capped at 'read' when the nest is archived. */
  permission: NestPermission;
  /** The same merge BEFORE the archived cap — i.e. what this caller would hold
   *  if the nest were live. Owner-only actions that must survive archiving
   *  (restore, delete, honouring an archive request) gate on this. */
  rawPermission: NestPermission;
  /** The nest is archived: readable, but nothing may be written to it. */
  archived: boolean;
  /** Reaches the nest ONLY because it is public (approved content only). */
  isPublicReader: boolean;
  /** po-1568: a member whose standing here is read only (viewer collaborator,
   *  team viewer, viewer steward, read share grantee). Served approved content
   *  wherever the working copy is an unpublished draft. Unlike isPublicReader
   *  it changes no outsider rule (chat, emails, watchers). */
  viewOnly?: boolean;
  /** The caller is a headless access key's service identity for this nest
   *  (CU-wdqcq0314u) — approved-content-only 'read' while the nest is
   *  published headless, nothing when it isn't. */
  isHeadlessReader: boolean;
  /**
   * The caller is an org contributor (CU-wdqcq05rz6): a person in the
   * organization who may create documents and propose edits here, always as
   * drafts that go to review. Deliberately NOT a permission level — the
   * caller stays at `permission: 'read'`, so no `>= write` gate anywhere
   * admits them. Only the create / propose paths read this flag, and they
   * also require a person's own full credential (see
   * governance/org-contribution.ts) — this row can't see the credential.
   */
  orgContributor: boolean;
  /** A server admin on a SEALED personal nest (Surfaces): no content access;
   *  may only see it exists, delete it and see quota. */
  sealedAdmin?: boolean;
  /** The caller is a hired agent's own identity (agents/principals.ts): its handle. */
  agentHandle?: string;
  /** The caller's access here comes ONLY from being a server admin (license
   *  owner or superadmin): not the owner, not a collaborator, steward or team
   *  member. Document and admin access are unchanged, but such a caller is
   *  not a chat member and gets no chat content (Misha 2026-11-28: "server
   *  admins should not see everyone's chat") — see isChatMember. */
  serverAdmin?: boolean;
  /** A server admin who was also ADDED to the nest: the rank that their own
   *  rows give them, capped for an archived nest. `permission` stays 'admin'. */
  memberPermission?: NestPermission;
}

/**
 * What this caller may do with the nest's CONTENT. Server admin is an operator
 * role, not a membership: alone it gives nothing here, and an admin who was
 * added holds the rank they were added with. A read-only credential reads.
 */
export function contentPermission(access: NestAccess, capability?: "read" | "write"): NestPermission {
  const held = access.serverAdmin ? "none" : (access.memberPermission ?? access.permission);
  return capability === "read" && PERMISSION_LEVELS[held] > PERMISSION_LEVELS.read ? "read" : held;
}

/**
 * Is this caller a person ADDED to the nest, for chat? Owner, collaborator,
 * steward or team member — never a visibility-only reader, and never a server
 * admin through the admin override alone.
 */
export function isChatMember(access: { permission: string; isPublicReader: boolean; serverAdmin?: boolean }): boolean {
  return access.permission !== "none" && !access.isPublicReader && !access.serverAdmin;
}

const higher = (
  a: NestPermission,
  b: NestPermission | null | undefined,
): NestPermission => (b && PERMISSION_LEVELS[b] > PERMISSION_LEVELS[a] ? b : a);

/** One round trip for the whole picture. See NestAccess. */
/**
 * Archiving caps what anyone may do here at 'read' — the owner included.
 * Enforcing it in this one wrapper is the whole read-only story: every REST
 * route, MCP tool and workflow gate resolves through resolveNestAccess or
 * resolveNestPermission, so none of them needs its own archived check.
 *
 * `ownerId` is deliberately left raw, so the routes that must still work on an
 * archived nest — restore, delete, honouring an archive request — gate on
 * ownership rather than on the capped permission (see nests/routes.ts).
 *
 * Memoised per request (request-cache.ts): a change made by another request
 * is seen from the next request, not mid-request.
 */
export async function resolveNestAccess(
  nestId: string,
  userId: string,
  opts: { asMember?: boolean } = {},
): Promise<NestAccess> {
  const asMember = opts.asMember ?? isOAuthAppUser(userId);
  const access = await cachedNestAccessRaw(nestId, userId, { asMember });
  return {
    ...access,
    rawPermission: access.permission,
    permission: capForArchive(access.permission, access.archived),
    ...(access.memberPermission ? { memberPermission: capForArchive(access.memberPermission, access.archived) } : {}),
  };
}

/**
 * Bare email domains from the stored `nests.org_domains` JSON. Anything that
 * isn't a JSON array of strings reads as no domains — which on a shared
 * deployment means nobody qualifies (fail closed), never everybody.
 */
export function parseOrgDomains(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((d): d is string => typeof d === "string" && d.length > 0)
      : [];
  } catch {
    return [];
  }
}

/** The domain of an email address: everything after the LAST '@', lowercased. */
export function emailDomain(email: string | null | undefined): string | null {
  if (!email) return null;
  const at = email.lastIndexOf("@");
  if (at < 1 || at === email.length - 1) return null;
  return email.slice(at + 1).trim().toLowerCase();
}

/**
 * Is this caller "in the organization" for an org nest's contribution setting?
 *
 * - Self-hosted with no domain list: any signed-in person — the same boundary
 *   `org` visibility already uses (the deployment IS the organization).
 * - A domain list (required on a shared deployment, optional otherwise): the
 *   caller's domain must EQUAL one entry — `evil-acme.com` and
 *   `eng.acme.com` are not `acme.com` — AND an identity provider must have
 *   vouched for the address (`users.email_verified_at`). A password sign-up is
 *   never verified here, so anyone could otherwise register as
 *   `whoever@acme.com` and claim the domain.
 * - Shared deployment with no domains: nobody. Every account on the server is
 *   every customer, so an empty list must not fall back to "everyone".
 */
function inOrgForContributions(params: {
  domains: string[];
  email: string | null;
  emailVerified: boolean;
}): boolean {
  if (params.domains.length === 0) return !config.SHARED_DEPLOYMENT;
  if (!params.emailVerified) return false;
  const domain = emailDomain(params.email);
  return !!domain && params.domains.includes(domain);
}

/**
 * Is this nest archived? One indexed lookup, for the callers that must know
 * without paying for the whole permission merge — open mode, which grants
 * "owner" outright and never resolves access at all.
 */
export async function isNestArchived(nestId: string): Promise<boolean> {
  const row = (await getDb().get(
    "SELECT archived_at FROM nests WHERE id = ?",
    [nestId],
  )) as { archived_at: string | null } | undefined;
  return !!row?.archived_at;
}

/** Archived nests are readable and nothing more, whoever is asking. */
export function capForArchive(
  permission: NestPermission,
  archived: boolean,
): NestPermission {
  if (!archived) return permission;
  return PERMISSION_LEVELS[permission] > PERMISSION_LEVELS.read
    ? "read"
    : permission;
}

/** Sealed-nest refusals that resolveNestAccessRaw audit-logged. */
const auditedRefusals = new WeakSet<object>();

/** resolveNestAccessRaw, once per (nest, user) within one request (PO-2025).
 *  An audited sealed refusal served from the memo is audited again, so every
 *  check, parallel ones included, still logs one refusal. */
async function cachedNestAccessRaw(
  nestId: string,
  userId: string,
  opts: { asMember?: boolean } = {},
): Promise<Omit<NestAccess, "rawPermission">> {
  const memo = requestAccessCache();
  if (!memo) return resolveNestAccessRaw(nestId, userId, opts);
  const key = `${nestId}\u0000${userId}\u0000${opts.asMember ? 1 : 0}`;
  const shared = memo.get(key) as Promise<Omit<NestAccess, "rawPermission">> | undefined;
  if (shared) {
    const a = await shared;
    if (auditedRefusals.has(a)) void auditSealedRefusal(nestId, userId);
    return a;
  }
  const resolved = startPhase("access");
  const fresh = resolveNestAccessRaw(nestId, userId, opts).finally(resolved);
  memo.set(key, fresh);
  fresh.catch(() => { if (memo.get(key) === fresh) memo.delete(key); });
  return fresh;
}

/** The merge itself. `rawPermission` is the wrapper's to add — it is the same
 *  value as `permission` here, before any cap. */
async function resolveNestAccessRaw(
  nestId: string,
  userId: string,
  opts: { asMember?: boolean },
): Promise<Omit<NestAccess, "rawPermission">> {
  const row = (await getDb().get(
    `SELECT n.user_id      AS owner_id,
            n.visibility   AS visibility,
            n.archived_at  AS archived_at,
            n.shared_teams AS shared_teams,
            u.email        AS caller_email,
            u.is_service   AS caller_is_service,
            nc.permission  AS collab_permission,
            (SELECT MAX(CASE WHEN s.scope = 'nest' THEN 2 ELSE 1 END)
               FROM stewards s
               WHERE s.nest_id = n.id AND s.is_active = 1
                 AND LOWER(s.user_email) = LOWER(u.email)) AS steward_hit,
            (SELECT 1 FROM grants g
               WHERE g.nest_id = n.id AND g.user_id = ?
               LIMIT 1) AS grant_hit,
            (SELECT 1 FROM stewards s
               WHERE s.nest_id = n.id AND s.is_active = 1 AND s.scope = 'nest'
                 AND s.role IN ('editor', 'reviewer')
                 AND LOWER(s.user_email) = LOWER(u.email)
               LIMIT 1) AS steward_edit_hit,
            n.headless     AS headless,
            n.org_contributions AS org_contributions,
            n.org_domains  AS org_domains,
            u.email_verified_at AS caller_email_verified_at,
            (SELECT 1 FROM headless_readers hr
               WHERE hr.nest_id = n.id AND hr.user_id = ?
               LIMIT 1) AS headless_hit,
            cn.parent_nest_id AS chat_parent,
            cn.container_id AS chat_container,
            cn.kind AS chat_kind
       FROM nests n
       LEFT JOIN container_nests cn ON cn.nest_id = n.id
       LEFT JOIN users u ON u.id = ?
       LEFT JOIN nest_collaborators nc
         ON nc.nest_id = n.id AND nc.user_id = ?
      WHERE n.id = ?`,
    [userId, userId, userId, userId, nestId],
  )) as
    | {
        owner_id: string;
        visibility: string | null;
        archived_at: string | null;
        shared_teams: string | null;
        caller_email: string | null;
        caller_is_service: number | null;
        collab_permission: NestPermission | null;
        /** 2 = a nest-scope row, 1 = document/tag rows only, null = none. */
        steward_hit: number | string | null;
        grant_hit: number | boolean | null;
        steward_edit_hit: number | boolean | null;
        headless: number | null;
        headless_hit: number | boolean | null;
        org_contributions: string | null;
        org_domains: string | null;
        caller_email_verified_at: string | null;
        chat_parent: string | null;
        chat_container: string | null;
        chat_kind: string | null;
      }
    | undefined;

  const absent: NestAccess = {
    exists: false,
    ownerId: null,
    visibility: null,
    callerEmail: null,
    collaboratorPermission: null,
    isSteward: false,
    hasGrant: false,
    permission: "none",
    rawPermission: "none",
    isPublicReader: false,
    isHeadlessReader: false,
    orgContributor: false,
    archived: false,
  };
  if (!row) return absent;

  const base = {
    exists: true,
    ownerId: row.owner_id,
    visibility: row.visibility,
    callerEmail: row.caller_email ?? null,
    collaboratorPermission: row.collab_permission ?? null,
    // Postgres returns integer 1, SQLite returns 1 — both truthy, neither a
    // boolean, so normalize rather than leaking the driver's shape.
    isSteward: !!row.steward_hit,
    // A document/tag steward reaches the nest like a share grantee: only the
    // nodes their rows cover (grants-service.ts folds those rows in).
    hasGrant: !!row.grant_hit || Number(row.steward_hit) === 1,
    archived: !!row.archived_at,
    isHeadlessReader: false,
    // Only ever set in the visibility branch at the bottom — every earlier
    // return (owner, admin, team member, collaborator above read) holds more.
    orgContributor: false,
  };

  // 00. A private channel's own nest (PO-1555): the channel's members and
  //     nobody else. Resolved before every other path, so no admin override,
  //     team, steward, share, visibility, headless key or agent opens it.
  if (row.chat_parent && row.chat_container) {
    return resolveChatNestAccess(base, row, userId);
  }

  // 0. A headless access key (CU-wdqcq0314u). Its service identity is never an
  //    owner, collaborator, steward or team member — the reader row is its
  //    only path in, and it reads what a visibility-only reader reads
  //    (approved content only). Publishing switched off pauses every key.
  if (row.headless_hit) {
    return {
      ...base,
      isHeadlessReader: true,
      permission: row.headless ? "read" : "none",
      isPublicReader: !!row.headless,
    };
  }

  // 0b. An agent principal (agents/principals.ts): a hired agent's own
  //     identity. It reaches its HOME nest only, through its collaborator
  //     row, and never above 'write' — not as owner (even if a nest were
  //     handed to it), not through a team, a steward row or visibility, and
  //     nothing at all on any other nest, whatever rows say.
  const agent = row.caller_is_service ? parseAgentPrincipalEmail(row.caller_email) : null;
  if (agent) {
    const home = agent.nestId === String(nestId).toLowerCase();
    const permission: NestPermission = !home || !row.collab_permission ? "none" : row.collab_permission === "read" ? "read" : "write";
    return { ...base, isSteward: false, hasGrant: home && base.hasGrant, permission, isPublicReader: false, agentHandle: agent.handle };
  }

  // 1. The owner.
  if (row.owner_id === userId) {
    return { ...base, permission: "owner", isPublicReader: false };
  }

  // The caller's email answers BOTH admin checks with no further queries —
  // isLicenseAdminEmail and isSuperAdmin are pure. The old code paid a users
  // lookup for each.
  // A service identity (a named system, CU-wdqcq0538g, or any other) never
  // takes the admin paths below: its synthetic email can't be a license
  // owner, and must not be promotable to superadmin by naming that address.
  const email = row.caller_is_service ? null : (row.caller_email ?? null);
  const licenseAdmin = isLicenseAdminEmail(email);

  // 2. The ungoverned commons: the license admin keeps full control of an
  //    anon-owned nest even once it is private — anon has no login path.
  //    `asMember` (an app signed in with OAuth, PO-1969 SF-10): the admin
  //    overrides in steps 2 and 3 never apply; the caller resolves as the
  //    person they are in this nest (step 4 on). The sealed refusal and its
  //    audit still do.
  if (row.owner_id === ANON_USER_ID && licenseAdmin && !opts.asMember) {
    return { ...base, permission: "owner", isPublicReader: false };
  }

  // 3. Server admins administer every nest, but stay below the owner tier so
  //    delete/transfer remain the real owner's.
  //    EXCEPT a sealed personal nest (Surfaces, Misha 2026-11-01): there a
  //    server admin who isn't the owner (the owner returned at step 1) gets no
  //    content access at all — `none`, flagged `sealedAdmin` — and every such
  //    resolution is audit-logged (counts only). Nothing below step 3 changes,
  //    and non-sealed nests are exactly as before.
  const serverAdmin = licenseAdmin || (!!email && isSuperAdmin(email));
  if (serverAdmin && (await sealedNest(nestId))) {
    void auditSealedRefusal(nestId, userId);
    const refused = { ...base, permission: "none" as NestPermission, isPublicReader: false, sealedAdmin: true };
    auditedRefusals.add(refused);
    return refused;
  }
  if (serverAdmin && !opts.asMember) {
    // Admin through the override alone, or also added to the nest? Only the
    // first is flagged: an admin who is a collaborator, steward or team member
    // is a chat member like anyone else added. Only a NEST steward counts.
    const { best, viaTeam } = await collaboratorOrTeamRank(row, userId);
    const steward = Number(row.steward_hit) === 2;
    const added = !!row.collab_permission || steward || viaTeam;
    return {
      ...base,
      permission: "admin",
      isPublicReader: false,
      ...(added ? { memberPermission: steward ? higher(best, "read") : best } : { serverAdmin: true }),
    };
  }

  // 4. Below owner/admin several sources can grant access at once (direct
  //    collaborator, team membership, steward, public visibility). They
  //    combine highest-wins, not first-match: a 'read' collaborator who is
  //    also an 'admin'-role member of a shared team resolves to 'admin'.
  const joined = await collaboratorOrTeamRank(row, userId);
  let best = joined.best;
  // Reaching the nest through a team is a membership path, not public
  // visibility — such a caller sees drafts like any collaborator.
  if (joined.viaTeam) {
    return { ...base, permission: best, isPublicReader: false, viewOnly: viewOnlyAt(best, row) };
  }
  if (best === "admin") {
    return { ...base, permission: best, isPublicReader: false };
  }

  // Only a NEST-scope steward gets nest-level read (po-1569). A document/tag
  // steward reaches just its covered nodes, through hasGrant above.
  if (Number(row.steward_hit) === 2) best = higher(best, "read");

  // Read conferred by visibility alone. 'public' is world-readable. 'org' is
  // every authenticated user of THIS deployment: Community has no tenant
  // model, and a self-hosted install already IS one organization, so
  // deployment membership is the org boundary. Anonymous callers are not
  // members — the public-path gate in app.ts hands unauthenticated GETs the
  // anon user id, and that must not satisfy 'org'.
  const visibilityRead =
    row.visibility === "public" ||
    (row.visibility === "org" && userId !== ANON_USER_ID);
  if (visibilityRead) best = higher(best, "read");

  // Visibility-only reader = the nest's visibility is the ONLY thing that let
  // them in. A share grant is deliberately not in this list: it scopes which
  // nodes they reach, it doesn't change that their nest-level standing came
  // from visibility. These callers see approved content only.
  const isPublicReader =
    visibilityRead && !row.collab_permission && !base.isSteward;

  // Org contributor (CU-wdqcq05rz6): someone in the organization, on an org
  // nest that opted in, who holds nothing above read. That includes a read
  // collaborator / viewer steward / team viewer, on purpose: the setting says
  // "anyone in the organization", and a viewer is in it. (They already see
  // drafts; the review queue just doesn't label them "not a collaborator".) Every condition fails
  // closed: a service identity (system, headless key, agent persona) is never
  // a person in the org, an archived nest takes no writes, and the setting is
  // inert unless the nest is 'org' right now — flipping it private or public
  // leaves the stored value but admits nobody.
  const orgContributor =
    best === "read" &&
    row.visibility === "org" &&
    row.org_contributions === "drafts" &&
    userId !== ANON_USER_ID &&
    !row.caller_is_service &&
    !row.archived_at &&
    inOrgForContributions({
      domains: parseOrgDomains(row.org_domains),
      email: row.caller_email ?? null,
      emailVerified: !!row.caller_email_verified_at,
    });

  return { ...base, permission: best, isPublicReader, orgContributor, viewOnly: !isPublicReader && viewOnlyAt(best, row) };
}

/** The higher of a collaborator row and the caller's team roles on the nest. */
async function collaboratorOrTeamRank(
  row: { collab_permission: NestPermission | null; shared_teams: string | null },
  userId: string,
): Promise<{ best: NestPermission; viaTeam: boolean }> {
  let best: NestPermission = higher("none", row.collab_permission);
  // 'admin' is the ceiling below owner, so nothing left can raise it — skip
  // the team query entirely.
  if (best === "admin") return { best, viaTeam: false };
  const teamRoles = await resolveTeamRolesFromShared(parseSharedTeams(row.shared_teams), userId);
  for (const role of teamRoles) best = higher(best, teamRoleToPermission(role) as NestPermission);
  return { best, viaTeam: teamRoles.length > 0 };
}

/** po-1568: read at most, before the archive cap, and no nest-scope editor or
 *  reviewer steward row (which may see drafts while holding only read). */
function viewOnlyAt(best: NestPermission, row: { steward_edit_hit: number | boolean | null }): boolean {
  return config.AUTH_MODE !== "open" && PERMISSION_LEVELS[best] <= PERMISSION_LEVELS.read && !row.steward_edit_hit;
}

/**
 * A channel nest (chat/chat-nests.ts): the stored row (owner, or a
 * collaborator row the channel sync keeps) AND, live, the channel's member
 * grant held by a person added to the parent nest, on a channel that still
 * exists and is still private. Capped at the caller's parent tier (write or
 * read) and read-only while the channel or the parent nest is archived.
 * Every miss is `none`; a server admin who misses is flagged `sealedAdmin`
 * (name and size only, D-N1) so the sealed-nest delete path applies.
 */
async function resolveChatNestAccess(
  base: Omit<NestAccess, "rawPermission" | "permission" | "isPublicReader">,
  row: {
    owner_id: string;
    caller_email: string | null;
    caller_is_service: number | null;
    collab_permission: NestPermission | null;
    chat_parent: string | null;
    chat_container: string | null;
    chat_kind?: string | null;
  },
  userId: string,
): Promise<Omit<NestAccess, "rawPermission">> {
  const closed = { ...base, isSteward: false, hasGrant: false, permission: "none" as NestPermission, isPublicReader: false };
  const stored: NestPermission = row.caller_is_service
    ? "none"
    : row.owner_id === userId
      ? "owner"
      : row.collab_permission === "admin"
        ? "write"
        : (row.collab_permission ?? "none");
  const email = row.caller_is_service ? null : row.caller_email;
  const serverAdmin = isLicenseAdminEmail(email) || (!!email && isSuperAdmin(email));
  const refuse = () => (serverAdmin ? { ...closed, sealedAdmin: true } : closed);
  if (stored === "none") return refuse();

  // The live half. The parent is never itself a channel nest (refused at
  // creation), so this recursion is one level deep.
  const parent = await resolveNestAccess(row.chat_parent!, userId);
  if (!parent.exists || !isChatMember(parent)) return refuse();
  const live = (await getDb().get(
    `SELECT (SELECT 1 FROM grants g WHERE g.nest_id = ? AND g.user_id = ? AND g.target_type = 'document' AND g.target = ? LIMIT 1) AS member,
            (SELECT 1 FROM node_tag_index t WHERE t.nest_id = ? AND t.node_id = ? AND t.tag_name = 'private' LIMIT 1) AS priv,
            (SELECT 1 FROM node_tag_index t WHERE t.nest_id = ? AND t.node_id = ? AND t.tag_name = 'archived' LIMIT 1) AS archived`,
    [row.chat_parent, userId, row.chat_container, row.chat_parent, row.chat_container, row.chat_parent, row.chat_container],
  )) as { member: number | null; priv: number | null; archived: number | null } | undefined;
  if (!live?.member || !live.priv) return refuse();

  let tier: NestPermission = PERMISSION_LEVELS[parent.rawPermission] >= PERMISSION_LEVELS.write ? "write" : "read";
  // A one-on-one's nest (PO-1556): written only while both people agree and
  // both are still here. Stopped (EX-4) or the other person gone (EX-7): the
  // one who remains reads what was saved, and nothing new is saved.
  if (row.chat_kind === "dm") {
    // One read for the consent, the member count and the other person. The
    // other's parent access is resolved only while the nest is on.
    const pair = (await getDb().get(
      `SELECT (SELECT status FROM container_nest_consents c WHERE c.parent_nest_id = ? AND c.container_id = ?) AS status,
              (SELECT COUNT(*) FROM grants g WHERE g.nest_id = ? AND g.target_type = 'document' AND g.target = ?) AS members,
              (SELECT g.user_id FROM grants g WHERE g.nest_id = ? AND g.target_type = 'document' AND g.target = ? AND g.user_id <> ? LIMIT 1) AS other`,
      [row.chat_parent, row.chat_container, row.chat_parent, row.chat_container, row.chat_parent, row.chat_container, userId],
    )) as { status: string | null; members: number; other: string | null } | undefined;
    const writable =
      pair?.status === "on" &&
      Number(pair.members) === 2 &&
      !!pair.other &&
      isChatMember(await resolveNestAccess(row.chat_parent!, pair.other));
    if (!writable) tier = "read";
  }
  // The owner too is capped at the tier: a viewer there (or a one-on-one
  // without both people's yes) only reads here.
  const permission: NestPermission = stored === "owner" && tier === "write" ? "owner" : PERMISSION_LEVELS[stored] <= PERMISSION_LEVELS[tier] ? stored : tier;
  return {
    ...closed,
    permission,
    archived: base.archived || parent.archived || !!live.archived,
  };
}

export async function resolveNestPermission(
  nestId: string,
  userId: string,
): Promise<NestPermission> {
  return (await resolveNestAccess(nestId, userId)).permission;
}

export function permissionLevel(p: NestPermission): number {
  return PERMISSION_LEVELS[p] ?? 0;
}

/**
 * True when the caller's only access path is the nest's visibility — i.e. not
 * the owner, not a direct collaborator, but reaches the nest because it is
 * visibility='public' (anyone) or visibility='org' (any authenticated user of
 * this deployment). These callers see approved content only; drafts and
 * pending versions stay private to collaborators/stewards.
 *
 * The name predates the 'org' tier and is kept so the ~6 call sites that gate
 * on it stay untouched; read it as "visibility-only reader".
 */
export async function isPublicReader(nestId: string, userId: string): Promise<boolean> {
  return (await resolveNestAccess(nestId, userId)).isPublicReader;
}

/** po-1568: never served a draft at nest level — a visibility-only reader or a
 *  view-only member. For whole-nest choices (the bundle's includeDrafts). */
export async function readsApprovedOnly(nestId: string, userId: string): Promise<boolean> {
  const a = await resolveNestAccess(nestId, userId);
  return a.isPublicReader || !!a.viewOnly;
}
