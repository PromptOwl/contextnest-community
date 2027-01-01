/**
 * Teams service — a reusable, owner-managed group primitive. A team is one row
 * with an INLINE member roster (JSON), each member carrying a role that applies
 * on every nest the team is shared to. Sharing is recorded on
 * `nests.shared_teams` (see shareTeamWithNest / listNestTeams), not a join
 * table. The access resolvers (resolveNestPermission / resolveUserRoles) read
 * both sides to grant each member their role on shared nests.
 *
 * Ownership is enforced here: management ops take the caller and require
 * team ownership (server admins are allowed through by the route layer, which
 * passes `allowAdmin`). Placeholder-user minting for unregistered member emails
 * mirrors the collaborator/steward invite flow.
 */
import { v4 as uuid } from "uuid";
import { getDb } from "../db/client.js";
import type { Querier } from "../db/adapter.js";
import { normalizeEmail } from "../shared/email.js";
import { config, isEmailish } from "../config.js";
import { sendTeamShareEmails, welcomeTold, type ShareEmail } from "../email-nest/share.js";
import { nestName } from "./title-resolver.js";
import { notifyNestInvite } from "./notify-service.js";
import { collabPermToRole, teamRoleToPermission } from "./roles.js";
import { assertCanGrant, paidNestOf, permissionClass, type GrantChange } from "../auth/seats.js";
import { settleGainedAccess, settleGainedTeamAccess, settleLostTeamAccess } from "../nests/lost-access.js";

/** Check hosted custom membership and any access granted through shared Nests. */
async function assertTeamRolesFit(
  teamId: string,
  members: Array<{ userId?: string | null; email?: string | null; role: string; directInviteBy?: string }>,
  force = false,
  /** The nest a share puts the team on (PO-1868: on a private nest every member is a seat). */
  shareNestId?: string,
): Promise<void> {
  // A member's role already on this team is where their change starts — never
  // their seat elsewhere on the server (PO-1637). A share (force) is new to the
  // nest, so everyone starts as a viewer there.
  const current = new Map<string, string>();
  const hosted = config.SHARED_DEPLOYMENT && config.OFFICIAL_COMMUNITY_SSO_SECRET;
  let teamOwnerEmail: string | undefined;
  if (!force) {
    const row = await getDb().get<{ members: string; owner_email: string | null }>(
      `SELECT t.members, u.email AS owner_email FROM teams t
       LEFT JOIN users u ON u.id = t.owner_id AND t.source IS NULL WHERE t.id = ?`, [teamId],
    );
    if (hosted && row?.owner_email) teamOwnerEmail = row.owner_email.toLowerCase();
    for (const m of parseMembers(row?.members)) current.set(m.userId, m.role);
  }
  // Hosted limits belong to each Nest owner. A new share affects only its
  // target, while a roster change affects every Nest already sharing the Team.
  const nestIds = hosted && shareNestId ? [shareNestId] : await nestsSharingTeam(teamId);
  if (!force && !nestIds.length && !teamOwnerEmail) return;
  const targets = hosted ? nestIds : [(await paidNestOf([shareNestId, ...nestIds])) ?? undefined];
  const changes: GrantChange[] = [];
  for (const m of members) {
    let userId = m.userId ?? null;
    if (!userId && m.email) {
      const u = (await getDb().get("SELECT id FROM users WHERE LOWER(email) = LOWER(?)", [
        m.email,
      ])) as { id: string } | undefined;
      userId = u?.id ?? null;
    }
    const was = userId ? current.get(userId) : undefined;
    if (teamOwnerEmail && !was) {
      changes.push({ userId, email: m.email, next: "user", teamOwnerEmail, directInviteBy: m.directInviteBy });
    }
    for (const nestId of targets) changes.push({
      userId,
      next: permissionClass(teamRoleToPermission(m.role)),
      email: m.email ?? undefined,
      from: was ? permissionClass(teamRoleToPermission(was)) : undefined,
      nestId,
    });
  }
  await assertCanGrant(changes);
}
import {
  ValidationError,
  NotFoundError,
  ConflictError,
  ForbiddenError,
} from "../shared/errors.js";
import type {
  Team,
  TeamMember,
  TeamMemberRole,
  SharedTeamRef,
} from "../shared/types.js";

const VALID_TEAM_ROLES: TeamMemberRole[] = ["admin", "editor", "viewer"];

interface TeamRow {
  id: string;
  name: string;
  owner_id: string;
  members: string;
  source?: string | null;
  external_id?: string | null;
  created_at: string;
  updated_at: string;
}

function parseMembers(json: string | null | undefined): TeamMember[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? (parsed as TeamMember[]) : [];
  } catch {
    return [];
  }
}

function rowToTeam(row: TeamRow): Team {
  return {
    id: row.id,
    name: row.name,
    owner_id: row.owner_id,
    members: parseMembers(row.members),
    source: row.source ?? null,
    external_id: row.external_id ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/**
 * Enrich a team for the client: resolve the owner's email. Members carry no
 * `registered` flag here: whether an address has an account is not a team
 * owner's to learn (a shared server holds several organizations, PO-1638).
 * Only a server admin's view adds it, through withRegistered.
 */
async function enrichTeam(team: Team): Promise<Team> {
  const owner = (await getDb().get("SELECT email FROM users WHERE id = ?", [
    team.owner_id,
  ])) as { email?: string } | undefined;
  return { ...team, owner_email: owner?.email };
}

/**
 * A server admin's view of a roster: each member flagged `registered` (a real
 * account) vs an invited placeholder. Server admins administer the accounts
 * and see the whole directory anyway; nobody else gets the flag, so adding an
 * address to a team answers the same whether or not it has an account
 * (PO-1638). One batched user lookup.
 */
export async function withRegistered<T extends { members: TeamMember[] }>(
  team: T,
  isServerAdmin: boolean,
): Promise<T> {
  if (!isServerAdmin) return team;
  const ids = team.members.map((m) => m.userId);
  const invited = new Map<string, number>();
  if (ids.length) {
    const rows = (await getDb().all(
      `SELECT id, is_invited FROM users WHERE id IN (${ids.map(() => "?").join(",")})`,
      ids,
    )) as Array<{ id: string; is_invited: number }>;
    for (const r of rows) invited.set(r.id, Number(r.is_invited));
  }
  return {
    ...team,
    // Unknown id (deleted user) → treat as not registered.
    members: team.members.map((m) => ({ ...m, registered: (invited.get(m.userId) ?? 1) === 0 })),
  };
}

function assertValidRole(role: string): asserts role is TeamMemberRole {
  if (!VALID_TEAM_ROLES.includes(role as TeamMemberRole)) {
    throw new ValidationError(
      "role must be admin, editor, or viewer",
    );
  }
}

/** Load a team row, or throw NotFound. */
async function loadTeamRow(teamId: string): Promise<TeamRow> {
  const db = getDb();
  const row = (await db.get("SELECT * FROM teams WHERE id = ?", [
    teamId,
  ])) as TeamRow | undefined;
  if (!row) throw new NotFoundError("Team not found");
  return row;
}

const ROLE_RANK: Record<string, number> = {
  viewer: 1,
  editor: 2,
  admin: 3,
};
// Owner / server admin outrank every member role.
const OWNER_RANK = 4;

/**
 * The caller's management rank on a team. The owner and a server admin
 * (route-resolved `allowAdmin`) outrank every member; otherwise it's the
 * caller's own member-role rank, or 0 when they aren't on the team. Drives who
 * can add people (editor+), manage the roster/rename (admin+), and delete
 * (owner only). Members can never grant a role above their own (escalation cap).
 */
function managementRank(
  row: TeamRow,
  callerUserId: string,
  allowAdmin: boolean,
): number {
  if (row.owner_id === callerUserId || allowAdmin) return OWNER_RANK;
  const m = parseMembers(row.members).find((x) => x.userId === callerUserId);
  return m ? ROLE_RANK[m.role] ?? 0 : 0;
}

/**
 * Refuse a name another team already has (any case), among the teams its owner
 * can see: on a shared deployment another organization's team name is free to
 * reuse, and is not revealed.
 */
async function assertTeamNameFree(name: string, ownerId: string, exceptId?: string): Promise<void> {
  const taken = (await getDb().all("SELECT id, name, owner_id, members FROM teams WHERE LOWER(TRIM(name)) = LOWER(?)", [
    name,
  ])) as Array<Pick<TeamRow, "id" | "name" | "owner_id" | "members">>;
  const clash = taken.some(
    (t) =>
      t.id !== exceptId &&
      (teamsAreServerWide() ||
        t.owner_id === ownerId ||
        parseMembers(t.members).some((m) => m.userId === ownerId)),
  );
  if (clash) throw new ConflictError("A team with this name already exists.");
}

/**
 * Create a team owned by `ownerId`. `source`/`externalId` mark it as imported
 * from another system and are the key a re-import matches on
 * (findTeamByExternalId); both stay null for a team created here by hand.
 */
export async function createTeam(params: {
  name: string;
  ownerId: string;
  source?: string;
  externalId?: string;
}): Promise<Team> {
  const name = params.name?.trim();
  if (!name) throw new ValidationError("Team name is required");
  // An import keeps its upstream name, whatever it is called there.
  if (!params.externalId) await assertTeamNameFree(name, params.ownerId);
  const db = getDb();
  const now = new Date().toISOString();
  const id = uuid();
  await db.run(
    "INSERT INTO teams (id, name, owner_id, members, source, external_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    [
      id,
      name,
      params.ownerId,
      "[]",
      params.source ?? null,
      params.externalId ?? null,
      now,
      now,
    ],
  );
  return enrichTeam(rowToTeam(await loadTeamRow(id)));
}

/**
 * The caller's local copy of an upstream team, or null if they've never
 * imported it. Scoped to the owner: two people importing the same upstream team
 * each get their own local team, and neither can be steered onto the other's
 * row.
 */
export async function findTeamByExternalId(params: {
  ownerId: string;
  source: string;
  externalId: string;
}): Promise<Team | null> {
  const db = getDb();
  const row = (await db.get(
    "SELECT * FROM teams WHERE owner_id = ? AND source = ? AND external_id = ?",
    [params.ownerId, params.source, params.externalId],
  )) as TeamRow | undefined;
  return row ? enrichTeam(rowToTeam(row)) : null;
}

/**
 * Teams the caller can see: ones they own OR are a member of, so a member sees
 * where they've been added and can act per their role. The `members LIKE`
 * prefilter is a cheap index-free narrow (member ids are uuids, no false
 * collisions in practice); the JS check confirms actual membership.
 */
export async function listTeamsForUser(userId: string): Promise<Team[]> {
  const db = getDb();
  const rows = (await db.all(
    "SELECT * FROM teams WHERE owner_id = ? OR members LIKE ? ORDER BY created_at",
    [userId, `%${userId}%`],
  )) as TeamRow[];
  const mine = rows.filter(
    (r) =>
      r.owner_id === userId ||
      parseMembers(r.members).some((m) => m.userId === userId),
  );
  return Promise.all(mine.map((r) => enrichTeam(rowToTeam(r))));
}

/**
 * Whether every team on this server is visible to every signed-in user. True
 * on a single-organization server (SHARED_DEPLOYMENT off: self-hosted, where
 * the server IS the company). False on a shared deployment (the
 * PromptOwl-hosted server), where teams belong to many organizations and a
 * user sees only the teams they own or are on. Read per call: the setting is
 * a runtime superadmin toggle.
 */
export function teamsAreServerWide(): boolean {
  return !config.SHARED_DEPLOYMENT;
}

/**
 * The teams a user can see and share: every team on a single-organization
 * server, or only the teams they own or are a member of on a shared one.
 * Seeing a team never grants managing it — rename, members and roles stay
 * rank-gated (managementRank) everywhere.
 */
export async function listVisibleTeams(userId: string): Promise<Team[]> {
  if (!teamsAreServerWide()) return listTeamsForUser(userId);
  const rows = (await getDb().all("SELECT * FROM teams ORDER BY created_at")) as TeamRow[];
  return Promise.all(rows.map((r) => enrichTeam(rowToTeam(r))));
}

export async function getTeam(teamId: string): Promise<Team> {
  return enrichTeam(rowToTeam(await loadTeamRow(teamId)));
}

export async function renameTeam(params: {
  teamId: string;
  name: string;
  callerUserId: string;
  allowAdmin?: boolean;
  /** A re-import following its upstream name: a taken name is allowed. */
  fromImport?: boolean;
}): Promise<Team> {
  const name = params.name?.trim();
  if (!name) throw new ValidationError("Team name is required");
  const row = await loadTeamRow(params.teamId);
  if (managementRank(row, params.callerUserId, !!params.allowAdmin) < ROLE_RANK.admin) {
    throw new ForbiddenError("Only a team admin or the owner can rename this team.");
  }
  if (!params.fromImport) await assertTeamNameFree(name, row.owner_id, row.id);

  const db = getDb();
  // Rename + cached-name refresh land together, so the roster can't be left
  // advertising the old name on some nests and the new one on others.
  await db.transaction(async (tx) => {
    await tx.run("UPDATE teams SET name = ?, updated_at = ? WHERE id = ?", [
      name,
      new Date().toISOString(),
      params.teamId,
    ]);
    // Keep the cached teamName in every nest's shared_teams consistent.
    await refreshTeamNameRefs(tx, params.teamId, name);
  });
  return enrichTeam(rowToTeam(await loadTeamRow(params.teamId)));
}

export async function deleteTeam(params: {
  teamId: string;
  callerUserId: string;
  allowAdmin?: boolean;
}): Promise<void> {
  const row = await loadTeamRow(params.teamId);
  if (managementRank(row, params.callerUserId, !!params.allowAdmin) < OWNER_RANK) {
    throw new ForbiddenError("Only the team owner can delete this team.");
  }
  const db = getDb();
  const nests = await nestsSharingTeam(params.teamId);
  // Delete + ref cleanup are one unit: shared_teams is a JSON blob with no FK,
  // so a crash between them would strand a {teamId, teamName} ref pointing at a
  // row that no longer exists, with nothing left to self-heal from.
  await db.transaction(async (tx) => {
    await tx.run("DELETE FROM teams WHERE id = ?", [params.teamId]);
    await removeTeamRefs(tx, params.teamId);
  });
  await settleLostTeamAccess(nests, memberIds(row.members));
}

export async function addMember(params: {
  teamId: string;
  email?: string;
  userId?: string;
  role: string;
  callerUserId: string;
  allowAdmin?: boolean;
}): Promise<Team> {
  assertValidRole(params.role);
  const row = await loadTeamRow(params.teamId);
  const rank = managementRank(row, params.callerUserId, !!params.allowAdmin);
  if (rank < ROLE_RANK.editor) {
    throw new ForbiddenError(
      "Only an editor or admin member (or the owner) can add people to this team.",
    );
  }
  if (rank < OWNER_RANK && ROLE_RANK[params.role] > rank) {
    throw new ForbiddenError("You can't give a member a higher role than your own.");
  }
  // Reject a malformed address before it mints a placeholder user (interactive
  // add only — the import path resolves identities separately).
  if (!params.userId && params.email && !isEmailish(params.email)) {
    throw new ValidationError("Enter a valid email address.");
  }
  await assertTeamRolesFit(params.teamId, [{
    ...params, directInviteBy: params.email && !params.userId ? params.callerUserId : undefined,
  }]);
  const { userId: resolvedId, email: resolvedEmail, created } =
    await resolveMemberIdentity(params);
  await mutateMembers(params.teamId, (members) => {
    if (members.some((m) => m.userId === resolvedId)) {
      throw new ConflictError(
        `${resolvedEmail || "This user"} is already a member of this team. Change their role instead of adding them again.`,
      );
    }
    return [
      ...members,
      { userId: resolvedId, email: resolvedEmail, role: params.role as TeamMemberRole },
    ];
  });
  const sharing = await nestsSharingTeam(params.teamId);
  await settleGainedTeamAccess(sharing, [resolvedId]);
  // A member joining a team that is already shared hears about each nest (PRD §5.1.2).
  await joinedSharedTeam(sharing, row.name, [{ userId: resolvedId, email: resolvedEmail, role: params.role, createdNow: created }], params.callerUserId);
  return enrichTeam(rowToTeam(await loadTeamRow(params.teamId)));
}

/**
 * Resolve a roster entry to a real account, minting a placeholder for an
 * unregistered email (claimed by registering the same address — same flow as
 * collaborators).
 *
 * The returned email ALWAYS comes from the resolved account, never from the
 * request: when a userId is supplied, a caller-provided email is ignored
 * entirely. Trusting it would let anyone who knows a user's id pin an arbitrary
 * address onto that membership, which then renders as their identity across the
 * roster UIs.
 *
 * Shared by addMember and the imported-roster path, so an imported member and a
 * hand-added one are the same kind of user row.
 */
export async function resolveMemberIdentity(params: {
  email?: string;
  userId?: string;
}): Promise<{ userId: string; email: string; created?: boolean }> {
  const db = getDb();
  if (params.userId) {
    const u = (await db.get("SELECT email FROM users WHERE id = ?", [
      params.userId,
    ])) as { email?: string } | undefined;
    if (!u) throw new ValidationError("User not found");
    return { userId: params.userId, email: normalizeEmail(u.email ?? "") };
  }

  const requested = params.email ? normalizeEmail(params.email) : undefined;
  if (!requested) {
    throw new ValidationError("user_id or email is required");
  }
  const { findOrCreateInvitedUser } = await import("../auth/invited-user.js");
  const { id, created } = await findOrCreateInvitedUser(requested);
  return { userId: id, email: requested, created };
}

/**
 * Replace a team's whole roster in one atomic write — used by the import path,
 * where the upstream system is the source of truth and the local roster must
 * end up matching it exactly (adds, role changes, and removals together).
 *
 * Doing it as one mutateMembers rather than a loop of addMember/removeMember
 * calls matters: each of those is its own transaction, so a failure partway
 * through a reconcile would strand the team half-imported. Same admin+ gate as
 * the piecemeal ops; no escalation cap, because replacing a roster wholesale is
 * an admin/owner act by definition and there is no "grant above your own rank"
 * step to guard.
 */
export async function replaceTeamRoster(params: {
  teamId: string;
  members: TeamMember[];
  callerUserId: string;
  allowAdmin?: boolean;
}): Promise<Team> {
  for (const m of params.members) assertValidRole(m.role);
  const row = await loadTeamRow(params.teamId);
  if (
    managementRank(row, params.callerUserId, !!params.allowAdmin) <
    ROLE_RANK.admin
  ) {
    throw new ForbiddenError(
      "Only a team admin or the owner can replace this team's roster.",
    );
  }
  await assertTeamRolesFit(params.teamId, params.members);
  let dropped: string[] = [];
  let added: string[] = [];
  await mutateMembers(params.teamId, (before) => {
    const kept = new Set(params.members.map((m) => m.userId));
    dropped = before.map((m) => m.userId).filter((id) => !kept.has(id));
    const had = new Set(before.map((m) => m.userId));
    added = params.members.map((m) => m.userId).filter((id) => !had.has(id));
    return params.members.map((m) => ({
      userId: m.userId,
      email: m.email,
      role: m.role,
    }));
  });
  const nests = await nestsSharingTeam(params.teamId);
  await settleLostTeamAccess(nests, dropped);
  await settleGainedTeamAccess(nests, added);
  await joinedSharedTeam(nests, row.name, params.members.filter((m) => added.includes(m.userId)), params.callerUserId);
  return enrichTeam(rowToTeam(await loadTeamRow(params.teamId)));
}

/**
 * Members who joined a team that is already shared hear about each nest
 * (PRD §5.1.2): the share email (the welcome email for someone new), and an
 * "Added" inbox row, which reaches everyone else in their next digest.
 * Best-effort: never fails the membership change.
 */
async function joinedSharedTeam(
  nestIds: string[],
  teamName: string,
  members: Array<{ userId: string; email?: string | null; role: string; createdNow?: boolean }>,
  by: string,
): Promise<void> {
  try {
    for (const nestId of nestIds) {
      const email = await sendTeamShareEmails({ nestIds: [nestId], teamName, members, by });
      const name = await nestName(nestId);
      for (const m of members) {
        if (!m.email || m.userId === by) continue;
        await notifyNestInvite({
          nestId,
          inviteeEmail: m.email,
          permission: teamRoleToPermission(m.role) ?? m.role,
          nestName: name,
          viaTeam: teamName,
          noEmail: welcomeTold(email[m.userId]),
        });
      }
    }
  } catch (err) {
    console.error("[notify] team member share fan-out failed", err);
  }
}

export async function updateMemberRole(params: {
  teamId: string;
  userId: string;
  role: string;
  callerUserId: string;
  allowAdmin?: boolean;
}): Promise<Team> {
  assertValidRole(params.role);
  const row = await loadTeamRow(params.teamId);
  const rank = managementRank(row, params.callerUserId, !!params.allowAdmin);
  if (rank < ROLE_RANK.admin) {
    throw new ForbiddenError("Only a team admin or the owner can change roles.");
  }
  if (rank < OWNER_RANK && ROLE_RANK[params.role] > rank) {
    throw new ForbiddenError("You can't set a role higher than your own.");
  }
  // 404 before the confirm, so a non-member id answers like a random one
  // (PO-1816); the roster address names the person, which the caller can see.
  const onTeam = parseMembers(row.members).find((m) => m.userId === params.userId);
  if (!onTeam) throw new NotFoundError("Team member not found");
  await assertTeamRolesFit(params.teamId, [{ userId: params.userId, email: onTeam.email, role: params.role }]);
  await mutateMembers(params.teamId, (members) => {
    const member = members.find((m) => m.userId === params.userId);
    if (!member) throw new NotFoundError("Team member not found");
    member.role = params.role as TeamMemberRole;
    return members;
  });
  return enrichTeam(rowToTeam(await loadTeamRow(params.teamId)));
}

export async function removeMember(params: {
  teamId: string;
  userId: string;
  callerUserId: string;
  allowAdmin?: boolean;
}): Promise<Team> {
  const row = await loadTeamRow(params.teamId);
  if (managementRank(row, params.callerUserId, !!params.allowAdmin) < ROLE_RANK.admin) {
    throw new ForbiddenError("Only a team admin or the owner can remove members.");
  }
  await mutateMembers(params.teamId, (members) => {
    const next = members.filter((m) => m.userId !== params.userId);
    if (next.length === members.length) {
      throw new NotFoundError("Team member not found");
    }
    return next;
  });
  await settleLostTeamAccess(await nestsSharingTeam(params.teamId), [params.userId]);
  return enrichTeam(rowToTeam(await loadTeamRow(params.teamId)));
}

/**
 * Atomically read-modify-write a team's inline member roster.
 *
 * The roster is a single JSON cell per team, not one row per member, so two
 * concurrent membership writes would otherwise clobber each other (a genuine
 * lost update on a pooled Postgres backend; SQLite's single writer largely
 * hides it). Re-reading inside the transaction means `mutate` always sees
 * committed state, and a throw from `mutate` rolls the whole thing back.
 */
async function mutateMembers(
  teamId: string,
  mutate: (members: TeamMember[]) => TeamMember[],
): Promise<void> {
  const db = getDb();
  await db.transaction(async (tx) => {
    const row = (await tx.get("SELECT members FROM teams WHERE id = ?", [
      teamId,
    ])) as { members?: string } | undefined;
    if (!row) throw new NotFoundError("Team not found");
    const next = mutate(parseMembers(row.members));
    await tx.run("UPDATE teams SET members = ?, updated_at = ? WHERE id = ?", [
      JSON.stringify(next),
      new Date().toISOString(),
      teamId,
    ]);
  });
}

// ─── Nest share side (nests.shared_teams) ───

export function parseSharedTeams(json: string | null | undefined): SharedTeamRef[] {
  if (!json) return [];
  try {
    const parsed = JSON.parse(json);
    return Array.isArray(parsed) ? (parsed as SharedTeamRef[]) : [];
  } catch {
    return [];
  }
}

/**
 * Members of the teams shared onto a nest, deduped by user id. Team rosters
 * live as JSON on the team row, so parsing stays here rather than leaking the
 * shape to callers that only want the people.
 */
export async function listSharedTeamMembers(
  refs: SharedTeamRef[],
): Promise<Array<{ userId: string; email: string; name: string | null }>> {
  const ids = [...new Set(refs.map((r) => r.teamId).filter(Boolean))];
  if (ids.length === 0) return [];
  const rows = (await getDb().all(
    `SELECT members FROM teams WHERE id IN (${ids.map(() => "?").join(",")})`,
    ids,
  )) as Array<{ members?: string }>;
  const byEmail = new Map<string, { userId: string; email: string; name: string | null }>();
  for (const row of rows) {
    for (const member of parseMembers(row.members)) {
      const key = (member.email || "").toLowerCase();
      if (!key || byEmail.has(key)) continue;
      byEmail.set(key, { userId: member.userId, email: member.email, name: null });
    }
  }
  return [...byEmail.values()];
}

/** Teams shared onto a nest (from nests.shared_teams). */
export async function listNestTeams(nestId: string): Promise<SharedTeamRef[]> {
  const db = getDb();
  const row = (await db.get("SELECT shared_teams FROM nests WHERE id = ?", [
    nestId,
  ])) as { shared_teams?: string } | undefined;
  if (!row) throw new NotFoundError("Nest not found");
  return parseSharedTeams(row.shared_teams);
}

/**
 * Share a team onto a nest — append a {teamId, teamName} ref.
 *
 * Two authorization checks apply, and both matter: the route gates `admin` on
 * the NEST, and this gates the caller's relationship to the TEAM — editor+ on
 * the team (see below). Without the team-side gate, anyone who learned a team's
 * id could attach it to a nest they administer — pulling in that team's members
 * without their owner's say, and reading the full roster back out of
 * GET /nests/:id/teams, which the ACL on GET /teams/:teamId otherwise denies to
 * non-members. A view-only bar there is not enough: a viewer who owns a nest
 * clears the nest-side `admin` gate on their own nest, so the team gate is the
 * only thing standing between "view-only member" and "projected the whole team."
 *
 * The whole thing runs in one transaction: shared_teams is a single JSON cell
 * per nest (so a concurrent share/unshare would otherwise lose a write), and
 * the stewardship flip below must land with the share or not at all — a
 * half-applied share would leave governance-role members on a nest that isn't
 * actually gated.
 */
export async function shareTeamWithNest(params: {
  nestId: string;
  teamId: string;
  callerUserId: string;
  allowAdmin?: boolean;
  /** Request origin, for building the notification's nest link. */
  baseUrl?: string;
  /** Every member already holds their role on the nest (createTeamFromNest):
   *  the share grants nothing new, so it asks no billing confirm, does not
   *  turn stewardship on and tells nobody they were given access. */
  fromNestMembers?: boolean;
  /** Send the welcome email to members new to ContextNest (default true; PRD §5.1). */
  welcome?: boolean;
  /** The sharer's note, for welcome emails only. */
  note?: string | null;
}): Promise<{ teams: SharedTeamRef[]; email: Record<string, ShareEmail> }> {
  await (await import("../nests/system-nest-guard.js")).assertNotSystemNest(params.nestId, "share");
  const db = getDb();
  let sharedMembers: TeamMember[] = [];
  let sharedTeamName = "";
  // Sharing projects every member onto the nest at their team role. Checked
  // outside the transaction: the plan count reads through the shared client.
  const roster = (await db.get("SELECT members FROM teams WHERE id = ?", [params.teamId])) as
    | { members?: string }
    | undefined;
  // Made from the nest's own people, each at the role they already hold there:
  // nobody's billed role rises, so there is nothing to confirm (walk W-4).
  if (roster && !params.fromNestMembers) await assertTeamRolesFit(params.teamId, parseMembers(roster.members), true, params.nestId);
  const refs = await db.transaction(async (tx) => {
    const team = (await tx.get(
      "SELECT id, name, owner_id, members FROM teams WHERE id = ?",
      [params.teamId],
    )) as TeamRow | undefined;
    if (!team) throw new NotFoundError("Team not found");
    // Sharing a team projects EVERY member onto the nest at their team role, so
    // it takes real authority over the team: editor+ (editor, admin, or the
    // owner / server admin). A view-only member must not be able to pull the
    // whole roster — including its admins — onto a nest they happen to own, make
    // it look like an official internal share, and leave the team owner unable
    // to reverse it. This mirrors the escalation cap on addMember (you can't
    // project a reach you don't yourself hold on the team).
    // On a single-organization server every team is visible to everyone, and
    // the nest admin's say is enough (Misha, 2026-11-08): sharing only adds
    // readers to the caller's own nest, inside one company. The team gate
    // stays on a shared deployment, where the team may belong to another
    // organization.
    if (
      !teamsAreServerWide() &&
      managementRank(team, params.callerUserId, !!params.allowAdmin) <
        ROLE_RANK.editor
    ) {
      throw new ForbiddenError(
        "You need to be an editor, admin, or owner of a team to share it. View-only members can't.",
      );
    }
    const nest = (await tx.get("SELECT shared_teams FROM nests WHERE id = ?", [
      params.nestId,
    ])) as { shared_teams?: string } | undefined;
    if (!nest) throw new NotFoundError("Nest not found");

    const refs = parseSharedTeams(nest.shared_teams);
    if (refs.some((r) => r.teamId === params.teamId)) {
      throw new ConflictError("This team is already shared with the nest.");
    }
    refs.push({ teamId: team.id, teamName: team.name });
    await tx.run("UPDATE nests SET shared_teams = ? WHERE id = ?", [
      JSON.stringify(refs),
      params.nestId,
    ]);

    // Sharing a team whose members carry a governance role (viewer/editor) turns
    // stewardship on for the nest — mirrors assigning an individual steward.
    // Without this, an editor-via-team would gate nothing (stewardship-disabled
    // nests are open read/write). An admin-only team is collaborator-style and
    // does not force stewardship.
    const members = parseMembers(team.members);
    sharedMembers = members;
    sharedTeamName = team.name;
    const hasGovernanceRole = members.some(
      (m) => m.role === "viewer" || m.role === "editor",
    );
    if (hasGovernanceRole && !params.fromNestMembers) {
      await tx.run("UPDATE nests SET stewardship_enabled = 1 WHERE id = ?", [
        params.nestId,
      ]);
    }
    return refs;
  });
  // Made from the nest's own people: nobody gained anything, so nothing to settle or tell.
  if (params.fromNestMembers) return { teams: refs, email: {} };
  await settleGainedAccess(params.nestId, sharedMembers.map((m) => m.userId));

  // Tell every team member the nest was shared with them: one email each, To
  // only (src/email-nest/share.ts: the welcome email for someone new; for
  // everyone else the add goes into their next digest), plus an inbox row each, the same surface a direct
  // invite lands in. Best-effort so neither a dead SMTP nor a failed insert
  // fails the share. Skip the person sharing.
  let email: Record<string, ShareEmail> = {};
  try {
    const members = sharedMembers.filter((m) => m.email && m.userId !== params.callerUserId);
    email = await sendTeamShareEmails({
      nestIds: [params.nestId],
      teamName: sharedTeamName,
      members,
      by: params.callerUserId,
      note: params.note ?? null,
      welcome: params.welcome,
      baseUrl: params.baseUrl,
    });
    const shareNestName = await nestName(params.nestId);
    for (const m of members) {
      // The inbox message names the access level in collaborator terms, so a
      // team viewer reads "Viewer" the way a directly invited one does.
      // Awaited, unlike the email: a local insert costs nothing and the row
      // is then there for the member's very next inbox read.
      await notifyNestInvite({
        nestId: params.nestId,
        inviteeEmail: m.email,
        permission: teamRoleToPermission(m.role) ?? m.role,
        nestName: shareNestName,
        viaTeam: sharedTeamName,
        noEmail: welcomeTold(email[m.userId]),
      });
    }
  } catch (err) {
    console.error("[notify] team-share email fan-out failed", params.nestId, err);
  }

  return { teams: refs, email };
}

/**
 * A team made from people already in the nest, and shared onto it, in one
 * step (PO-1853 EX-10, friction audit F-3: "she types nothing she has already
 * typed"). Each person keeps the role they hold on the nest (Viewer, Editor,
 * Admin); the caller owns the team. Anyone named who is not a person added to
 * the nest is refused, and nothing is made. Only a nest owner or admin may
 * call it (checked here, first). REST POST /nests/:id/teams with
 * `name` + `members`; MCP context_nest_teams action "create".
 */
export async function createTeamFromNest(params: {
  nestId: string;
  name: string;
  members: unknown;
  callerUserId: string;
  allowAdmin?: boolean;
  baseUrl?: string;
}): Promise<{ team: Team; teams: SharedTeamRef[] }> {
  // The gate comes first, for REST and MCP alike: a non-admin is refused
  // before any team row exists, and never reaches the "not in this nest"
  // answer below, which would let them probe who is in the nest.
  const { isNestAdmin } = await import("../auth/systems.js");
  if (!(await isNestAdmin(params.nestId, params.callerUserId))) {
    throw new ForbiddenError("Only a nest owner or admin can make a team from its people.");
  }
  if (!Array.isArray(params.members) || params.members.some((m) => typeof m !== "string")) {
    throw new ValidationError("members must be a list of email addresses of people in this nest.");
  }
  const wanted = [...new Set((params.members as string[]).map((m) => m.trim().toLowerCase()).filter(Boolean))];
  if (wanted.length === 0) throw new ValidationError("Pick at least one person from this nest.");
  const { addedToNest, listNestPeople } = await import("../nests/people-service.js");
  const { resolveNestAccess } = await import("../shared/access.js");
  const people = new Map((await listNestPeople(params.nestId)).filter((p) => p.userId && addedToNest(p)).map((p) => [p.email.toLowerCase(), p]));
  const members: TeamMember[] = [];
  for (const email of wanted) {
    const p = people.get(email);
    if (!p) throw new ValidationError(`${email} is not in this nest. Add them to the nest first.`);
    if (p.userId === params.callerUserId) continue; // the caller owns the team
    const role = collabPermToRole((await resolveNestAccess(params.nestId, p.userId!)).permission);
    members.push({ userId: p.userId!, email: p.email, role: (role === "owner" ? "admin" : role ?? "viewer") as TeamMemberRole });
  }
  const team = await createTeam({ name: params.name, ownerId: params.callerUserId });
  try {
    const made = members.length ? await replaceTeamRoster({ teamId: team.id, members, callerUserId: params.callerUserId }) : await enrichTeam(team);
    const { teams } = await shareTeamWithNest({ ...params, teamId: team.id, fromNestMembers: true });
    return { team: made, teams };
  } catch (err) {
    await deleteTeam({ teamId: team.id, callerUserId: params.callerUserId }).catch(() => {});
    throw err;
  }
}

/** Remove a team's share from a nest. */
export async function unshareTeamFromNest(params: {
  nestId: string;
  teamId: string;
}): Promise<SharedTeamRef[]> {
  const db = getDb();
  const next = await db.transaction(async (tx) => {
    const nest = (await tx.get("SELECT shared_teams FROM nests WHERE id = ?", [
      params.nestId,
    ])) as { shared_teams?: string } | undefined;
    if (!nest) throw new NotFoundError("Nest not found");
    const refs = parseSharedTeams(nest.shared_teams);
    const next = refs.filter((r) => r.teamId !== params.teamId);
    if (next.length === refs.length) {
      throw new NotFoundError("Team is not shared with this nest.");
    }
    await tx.run("UPDATE nests SET shared_teams = ? WHERE id = ?", [
      JSON.stringify(next),
      params.nestId,
    ]);
    return next;
  });
  const team = (await db.get("SELECT members FROM teams WHERE id = ?", [params.teamId])) as { members?: string } | undefined;
  await settleLostTeamAccess([params.nestId], memberIds(team?.members));
  return next;
}

/** The nests a team is shared onto (read before a change that may end that). */
async function nestsSharingTeam(teamId: string): Promise<string[]> {
  const rows = (await getDb().all("SELECT id, shared_teams FROM nests WHERE shared_teams LIKE ?", [
    `%${teamId}%`,
  ])) as Array<{ id: string; shared_teams?: string }>;
  return rows.filter((n) => parseSharedTeams(n.shared_teams).some((r) => r.teamId === teamId)).map((n) => n.id);
}

const memberIds = (json: string | null | undefined) => parseMembers(json).map((m) => m.userId);

/** Refresh the cached teamName in every nest that shares this team. */
async function refreshTeamNameRefs(
  tx: Querier,
  teamId: string,
  newName: string,
): Promise<void> {
  const nests = (await tx.all(
    "SELECT id, shared_teams FROM nests WHERE shared_teams LIKE ?",
    [`%${teamId}%`],
  )) as Array<{ id: string; shared_teams?: string }>;
  for (const n of nests) {
    const refs = parseSharedTeams(n.shared_teams);
    let changed = false;
    for (const r of refs) {
      if (r.teamId === teamId && r.teamName !== newName) {
        r.teamName = newName;
        changed = true;
      }
    }
    if (changed) {
      await tx.run("UPDATE nests SET shared_teams = ? WHERE id = ?", [
        JSON.stringify(refs),
        n.id,
      ]);
    }
  }
}

/** Strip a team's ref from every nest that shares it (used on delete). */
async function removeTeamRefs(tx: Querier, teamId: string): Promise<void> {
  const nests = (await tx.all(
    "SELECT id, shared_teams FROM nests WHERE shared_teams LIKE ?",
    [`%${teamId}%`],
  )) as Array<{ id: string; shared_teams?: string }>;
  for (const n of nests) {
    const refs = parseSharedTeams(n.shared_teams);
    const next = refs.filter((r) => r.teamId !== teamId);
    if (next.length !== refs.length) {
      await tx.run("UPDATE nests SET shared_teams = ? WHERE id = ?", [
        JSON.stringify(next),
        n.id,
      ]);
    }
  }
}

/**
 * Every distinct team-member role the user holds on a nest, across all teams
 * shared onto it. Returns [] when the user is in none of the nest's shared
 * teams. resolveUserRoles adds each role to the effective set; resolveNestPermission
 * takes the max permission over them for nest-level gating.
 */
export async function resolveTeamRolesForUser(
  nestId: string,
  userId: string,
): Promise<TeamMemberRole[]> {
  const refs = await listNestTeams(nestId).catch(() => []);
  return resolveTeamRolesFromShared(refs, userId);
}

/**
 * The roles a user holds across an already-resolved list of shared-team refs.
 *
 * Split out so a caller that has already read `nests.shared_teams` — the
 * consolidated permission fetch in shared/access.ts does — doesn't pay a second
 * read of the same column. One `IN (…)` query for every team rather than one
 * query per team: this sits on the permission path, so a nest with five teams
 * shared onto it was five round-trips on every access check.
 */
export async function resolveTeamRolesFromShared(
  refs: SharedTeamRef[],
  userId: string,
): Promise<TeamMemberRole[]> {
  if (refs.length === 0) return [];
  const ids = [...new Set(refs.map((r) => r.teamId).filter(Boolean))];
  if (ids.length === 0) return [];
  const rows = (await getDb().all(
    `SELECT members FROM teams WHERE id IN (${ids.map(() => "?").join(",")})`,
    ids,
  )) as Array<{ members?: string }>;
  const roles = new Set<TeamMemberRole>();
  for (const row of rows) {
    const member = parseMembers(row.members).find((m) => m.userId === userId);
    if (member) roles.add(member.role);
  }
  return [...roles];
}
