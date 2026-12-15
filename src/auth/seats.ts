import { getDb } from "../db/client.js";
import { getCurrentLicense, getEntitlement } from "./license.js";
import { getAccessConfig, isSuperAdmin } from "../governance/access-service.js";
import { teamRoleToPermission } from "../governance/roles.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { z } from "zod";
import { ANON_USER_ID } from "../shared/constants.js";
import { BillingConfirmError, PlanLimitError } from "../shared/errors.js";

/** Per request: whether the caller confirmed a billed-class raise (X-Confirm-Billing). */
export const billingConfirmed = new AsyncLocalStorage<boolean>();

/** The MCP counterpart of X-Confirm-Billing, offered on BILLING_CONFIRM_TOOLS. */
export const confirmBillingToolField = {
  confirm_billing: z
    .boolean()
    .optional()
    .describe("Set true only after the user agreed to a change that raises what someone is billed."),
};

/**
 * The MCP tools that can raise what someone is billed, and so take
 * `confirm_billing`. A tool's definition lists only the inputs it uses: a read
 * tool that mentions billing misdescribes itself to the agent and to anyone
 * reviewing the definitions. A new tool that reaches assertCanGrant goes here,
 * or the agent has no way to confirm the raise.
 */
export const BILLING_CONFIRM_TOOLS: ReadonlySet<string> = new Set([
  "context_assign_steward",
  "context_channel_members",
  "context_conversations",
  "context_grant",
  "context_nest_teams",
  "context_resolve_access_request",
  "context_set_visibility",
  "context_share_nest",
]);

/**
 * Billing per person (pricing spec §3.3): each person bills once, at their
 * highest role on any nest. Owner, admin, reviewer or server admin = user.
 * On a private nest (visibility not 'public') any grant is a user: "$10 a
 * seat for everyone with access to your private nests" (S5). On a public
 * nest editor = subscriber and reader = viewer (free). AI agents (service
 * identities) never bill.
 */
export type BillingClass = "user" | "subscriber" | "viewer";

const RANK: Record<BillingClass, number> = { viewer: 0, subscriber: 1, user: 2 };
const CLASSES: BillingClass[] = ["viewer", "subscriber", "user"];

/** Where a grant is: on a private nest every grant is a full seat. */
export interface GrantPlace {
  privateNest?: boolean;
}

/** A nest permission (collaborator, team or grant) as a billing class. */
export function permissionClass(permission: string | null | undefined, at: GrantPlace = {}): BillingClass {
  if (permission === "admin" || permission === "owner" || (at.privateNest && permission)) return "user";
  return permission === "write" ? "subscriber" : "viewer";
}

/** A steward role: reviewers and admins approve, so they are users. */
export function stewardClass(role: string | null | undefined, at: GrantPlace = {}): BillingClass {
  if (at.privateNest && role) return "user";
  if (role === "viewer") return "viewer";
  return role === "editor" ? "subscriber" : "user";
}

/** Is this nest private for billing (any visibility but 'public')? */
export async function isPrivateNest(nestId: string): Promise<boolean> {
  const row = (await getDb().get("SELECT visibility FROM nests WHERE id = ?", [nestId])) as
    | { visibility?: string }
    | undefined;
  return row?.visibility !== "public";
}

/**
 * Every grant on a public nest that making it private (or org) would raise
 * to a user (S5): read and write collaborators, document/folder grants,
 * stewards, members of teams shared onto it. One change per grant, never a
 * person's seat elsewhere (PO-1637); assertCanGrant counts each person once.
 */
export async function goingPrivateChanges(nestId: string): Promise<GrantChange[]> {
  const db = getDb();
  const [collabs, grants, stewards, nest] = await Promise.all([
    db.all("SELECT user_id, permission FROM nest_collaborators WHERE nest_id = ?", [nestId]) as Promise<
      Array<{ user_id: string; permission: string }>
    >,
    db.all("SELECT user_id, role FROM grants WHERE nest_id = ?", [nestId]) as Promise<
      Array<{ user_id: string; role: string }>
    >,
    db.all(
      `SELECT u.id AS user_id, s.user_email, s.role FROM stewards s
         LEFT JOIN users u ON LOWER(u.email) = LOWER(s.user_email)
        WHERE s.nest_id = ? AND s.is_active = 1 AND LOWER(s.assigned_by) != LOWER(s.user_email)`,
      [nestId],
    ) as Promise<Array<{ user_id: string | null; user_email: string; role: string }>>,
    db.get("SELECT shared_teams FROM nests WHERE id = ?", [nestId]) as Promise<{ shared_teams?: string } | undefined>,
  ]);
  const priv = { privateNest: true };
  const changes: GrantChange[] = [
    ...collabs.map((c) => ({ userId: c.user_id, from: permissionClass(c.permission), next: permissionClass(c.permission, priv) })),
    ...grants.map((g) => ({ userId: g.user_id, from: permissionClass(g.role), next: permissionClass(g.role, priv) })),
    ...stewards.map((s) => ({ userId: s.user_id, email: s.user_email, from: stewardClass(s.role), next: stewardClass(s.role, priv) })),
  ];
  const teamIds = parseJsonArray(nest?.shared_teams).map((r) => r?.teamId).filter((id): id is string => typeof id === "string");
  if (teamIds.length) {
    const teams = (await db.all(`SELECT members FROM teams WHERE id IN (${teamIds.map(() => "?").join(",")})`, teamIds)) as Array<{
      members: string | null;
    }>;
    for (const t of teams) {
      for (const m of parseJsonArray(t.members)) {
        const p = teamRoleToPermission(m?.role);
        if (m?.userId) changes.push({ userId: m.userId, from: permissionClass(p), next: permissionClass(p, priv) });
      }
    }
  }
  return changes;
}

/** Count options. `privateNestSeats: false` is the count before S5 (private-nest
 *  readers free, writers editors): the Free-tier write gate keeps it, so no
 *  server goes read-only on upgrade. */
export interface CountOptions {
  privateNestSeats?: boolean;
}

/**
 * Every signed-up person's billing class, keyed by user id. The role tables
 * resolve in one union query; shared-team rosters are JSON on the team row,
 * so they (and server admins, who live in config) are merged here.
 */
export async function billingClasses(opts: CountOptions = {}): Promise<Map<string, BillingClass>> {
  const db = getDb();
  const seats = opts.privateNestSeats !== false;
  // Any grant on a private nest is a user (2). A constant, never input.
  const priv = seats ? "n.visibility != 'public'" : "1 = 0";
  const [rows, nests, users] = await Promise.all([
    db.all(
      `SELECT user_id, 2 AS r FROM nests
       UNION ALL
       SELECT c.user_id, CASE WHEN c.permission = 'admin' OR ${priv} THEN 2 WHEN c.permission = 'write' THEN 1 ELSE 0 END
         FROM nest_collaborators c JOIN nests n ON n.id = c.nest_id
       UNION ALL
       SELECT u.id, CASE WHEN ${priv} THEN 2 WHEN s.role = 'viewer' THEN 0 WHEN s.role = 'editor' THEN 1 ELSE 2 END
         FROM stewards s
         JOIN users u ON LOWER(u.email) = LOWER(s.user_email)
         JOIN nests n ON n.id = s.nest_id
        WHERE s.is_active = 1
          -- a creator auto-stewarding their own document is not a reviewer grant
          AND LOWER(s.assigned_by) != LOWER(s.user_email)
       UNION ALL
       SELECT g.user_id, CASE WHEN ${priv} THEN 2 WHEN g.role = 'write' THEN 1 ELSE 0 END
         FROM grants g JOIN nests n ON n.id = g.nest_id`,
    ) as Promise<Array<{ user_id: string | null; r: number }>>,
    db.all("SELECT shared_teams, visibility FROM nests WHERE shared_teams IS NOT NULL AND shared_teams != '[]'") as Promise<
      Array<{ shared_teams: string; visibility: string }>
    >,
    // People only: access-key service identities are never billed seats.
    db.all("SELECT id, email FROM users WHERE id != ? AND COALESCE(is_service, 0) = 0", [ANON_USER_ID]) as Promise<
      Array<{ id: string; email: string }>
    >,
  ]);

  const people = new Set(users.map((u) => u.id));
  const best = new Map<string, number>();
  const bump = (id: string | null | undefined, r: number) => {
    if (id && people.has(id) && r > (best.get(id) ?? -1)) best.set(id, r);
  };
  for (const row of rows) bump(row.user_id, Number(row.r));

  // Team id → shared onto a private nest (members there are users).
  const teamPrivate = new Map<string, boolean>();
  for (const n of nests) {
    for (const ref of parseJsonArray(n.shared_teams)) {
      if (ref?.teamId) teamPrivate.set(ref.teamId, !!teamPrivate.get(ref.teamId) || (seats && n.visibility !== "public"));
    }
  }
  if (teamPrivate.size) {
    const ids = [...teamPrivate.keys()];
    const teams = (await db.all(
      `SELECT id, members FROM teams WHERE id IN (${ids.map(() => "?").join(",")})`,
      ids,
    )) as Array<{ id: string; members: string | null }>;
    for (const t of teams) {
      const at = { privateNest: teamPrivate.get(t.id) };
      for (const m of parseJsonArray(t.members)) {
        bump(m?.userId, RANK[permissionClass(teamRoleToPermission(m?.role), at)]);
      }
    }
  }

  const owner = getCurrentLicense()?.ownerEmail?.toLowerCase();
  for (const u of users) {
    const email = (u.email || "").toLowerCase();
    if (email && (email === owner || isSuperAdmin(email))) bump(u.id, RANK.user);
  }

  const out = new Map<string, BillingClass>();
  for (const [id, r] of best) out.set(id, CLASSES[r]);
  return out;
}

function parseJsonArray(json: string | null | undefined): any[] {
  try {
    const v = JSON.parse(json || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

function tally(classes: Map<string, BillingClass>) {
  let users = 0;
  let subscribers = 0;
  for (const c of classes.values()) {
    if (c === "user") users++;
    else if (c === "subscriber") subscribers++;
  }
  return { users, subscribers };
}

/** Billed users and subscribers on this server — what the license poll reports. */
export async function countBilled(opts: CountOptions = {}): Promise<{ users: number; subscribers: number }> {
  return tally(await billingClasses(opts));
}

/**
 * One grant's billed-class change. `from` is the level THIS grant starts at:
 * "viewer" for a new grant (the default), or the person's current level on
 * this same nest, grant or steward row when a caller changes it. It is never
 * the person's seat elsewhere on the server.
 */
export interface GrantChange {
  /** null = a person with no account yet (e.g. a steward invited by email). */
  userId: string | null | undefined;
  next: BillingClass;
  /** The address the caller named, echoed back in the confirm. */
  email?: string;
  from?: BillingClass;
}

/**
 * Ask before a grant gives a billed role (409, pricing spec v21), then refuse
 * a change that would take the server past its plan (402).
 *
 * The confirm is decided by the grant, not the person: a server hosts several
 * organizations, and an answer that changed with someone's seat elsewhere
 * (or with whether they have an account at all) would tell one organization
 * about another's people (PO-1637). So the 409 carries only the address the
 * caller named and this grant's own change, and asks whether or not the person
 * already holds that seat. It comes before the plan check for the same reason:
 * an unconfirmed probe always gets the same answer.
 *
 * Billing itself stays per person: the plan check below counts real seats
 * (each person once, at their highest role), so confirming a grant for someone
 * who already holds that seat costs nothing and never trips the cap.
 * Demotions and viewers always pass.
 * ponytail: best-effort — count and write aren't atomic, so two grants at the
 * last seat can both pass; serialise check+write if the cap must be exact.
 */
export async function assertCanGrant(changes: GrantChange[]): Promise<void> {
  const ent = getEntitlement();
  let raises = changes.filter(
    (c) => c.next !== "viewer" && c.userId !== ANON_USER_ID && RANK[c.next] > RANK[c.from ?? "viewer"],
  );
  // Service identities (access keys, agent personas) are never billed, so they never take a seat.
  // Skipping them before the confirm is not an account oracle (review of #704):
  // their addresses are reserved `.invalid` ones (access-key-…@headless.invalid,
  // persona-…@agents.invalid, …@contextnest.invalid) that belong to no person.
  const ids = raises.map((c) => c.userId).filter((id): id is string => !!id);
  if (ids.length) {
    const svc = (await getDb().all(
      `SELECT id FROM users WHERE COALESCE(is_service, 0) = 1 AND id IN (${ids.map(() => "?").join(",")})`,
      ids,
    )) as Array<{ id: string }>;
    const skip = new Set(svc.map((r) => r.id));
    raises = raises.filter((c) => !c.userId || !skip.has(c.userId));
  }
  if (!raises.length) return;

  // No store = an internal call (seed, job), not a request: nothing to confirm.
  if (billingConfirmed.getStore() === false) {
    // Only a caller who named the person by id gets their address looked up;
    // one who named an address gets back exactly what they sent.
    const unnamed = [...new Set(raises.filter((r) => !r.email && r.userId).map((r) => r.userId as string))];
    const emails = new Map<string, string>();
    if (unnamed.length) {
      const rows = (await getDb().all(
        `SELECT id, email FROM users WHERE id IN (${unnamed.map(() => "?").join(",")})`,
        unnamed,
      )) as Array<{ id: string; email: string }>;
      for (const r of rows) emails.set(r.id, r.email);
    }
    const seen = new Set<string>();
    const asked: Array<{ email: string | null; from: BillingClass; to: BillingClass }> = [];
    for (const r of raises) {
      const email = r.email ?? (r.userId ? emails.get(r.userId) : undefined) ?? null;
      const key = r.userId ?? `email:${(email ?? "").toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      asked.push({ email, from: r.from ?? "viewer", to: r.next });
    }
    throw new BillingConfirmError(asked);
  }

  const classes = await billingClasses();
  const before = tally(classes);
  const after = { ...before };
  const seen = new Set<string>();
  for (const { userId, next } of raises) {
    if (userId) {
      if (seen.has(userId)) continue;
      seen.add(userId);
    }
    const cur = (userId && classes.get(userId)) || "viewer";
    if (RANK[next] <= RANK[cur]) continue;
    if (cur === "subscriber") after.subscribers--;
    if (next === "user") after.users++;
    else after.subscribers++;
  }

  if (ent.maxUsers != null && after.users > ent.maxUsers && after.users > before.users) {
    throw new PlanLimitError("users", ent.maxUsers, planLimitMessage("users", ent.maxUsers, true));
  }
  if (
    ent.maxSubscribers != null &&
    after.subscribers > ent.maxSubscribers &&
    after.subscribers > before.subscribers
  ) {
    throw new PlanLimitError(
      "subscribers",
      ent.maxSubscribers,
      planLimitMessage("subscribers", ent.maxSubscribers, true),
    );
  }
}

/**
 * Why a role change was refused, worded for who asked: a server admin can
 * upgrade (Settings → License); anyone else can only ask that admin. The API
 * error handler picks the audience per request.
 */
export function planLimitMessage(
  limit: "users" | "subscribers" | "account_owners",
  max: number,
  forAdmin: boolean,
): string {
  const full =
    limit === "users"
      ? `This server's plan includes ${max} ${max === 1 ? "user" : "users"} (nest owners, admins, reviewers and everyone with access to a private nest), and all are in use.`
      : limit === "subscribers"
        ? max === 0
          ? "Editors aren't included in this server's plan."
          : `This server's plan includes ${max} ${max === 1 ? "editor" : "editors"}, and all are in use.`
        : `This server's plan includes ${max} account ${max === 1 ? "owner" : "owners"}.`;
  return forAdmin
    ? `${full} Upgrade the plan from Settings → License to add more.`
    : `${full} Ask your server admin to add seats.`;
}

/**
 * Refuse a new server admin (Account Owner) past the plan's cap — Free has one.
 * A server admin is also a billed user, so the user cap applies too.
 */
export async function assertCanAddAccountOwner(email: string): Promise<void> {
  const max = getEntitlement().maxAccountOwners;
  if (max != null) await assertAccountOwnerSlot(email, max);
  const user = (await getDb().get("SELECT id FROM users WHERE LOWER(email) = LOWER(?)", [email])) as
    | { id: string }
    | undefined;
  await assertCanGrant([{ userId: user?.id ?? null, next: "user" }]);
}

async function assertAccountOwnerSlot(email: string, max: number): Promise<void> {
  const owners = new Set<string>();
  const licenseOwner = getCurrentLicense()?.ownerEmail;
  if (licenseOwner) owners.add(licenseOwner.toLowerCase());
  for (const e of getAccessConfig()?.super_admins ?? []) owners.add(e.toLowerCase());
  for (const r of (await getDb().all("SELECT email FROM super_admins")) as Array<{ email: string }>) {
    owners.add(r.email.toLowerCase());
  }
  if (owners.has(email.toLowerCase())) return;
  if (owners.size >= max) {
    throw new PlanLimitError("account_owners", max, planLimitMessage("account_owners", max, true));
  }
}
