import { getDb } from "../db/client.js";
import { getCurrentLicense, getEntitlement, getLicenseOwnerEmail } from "./license.js";
import { isLicenseOwnerUser } from "./license-copy.js";
import { isServerAdminUserId } from "../shared/access.js";
import { getAccessConfig, isSuperAdmin } from "../governance/access-service.js";
import { teamRoleToPermission } from "../governance/roles.js";
import { AsyncLocalStorage } from "node:async_hooks";
import { z } from "zod";
import { ANON_USER_ID } from "../shared/constants.js";
import { BillingConfirmError, ConflictError, PlanLimitError } from "../shared/errors.js";
import { config } from "../config.js";
import type { PostgresAdapter } from "../db/adapter.postgres.js";
import { storedSystemNestId } from "../nests/system-nest-guard.js";
import type { NestVisibility } from "../shared/types.js";

/** Per request: whether the caller confirmed a billed-class raise (X-Confirm-Billing). */
export const billingConfirmed = new AsyncLocalStorage<boolean>();

/*
 * The seat lock (PO-1864): a grant checks the plan, then its caller writes.
 * Two grants at the last seat must not both pass the check, so the first
 * grant that raises a seat takes one process-wide lock and holds it until its
 * request ends, after the write.
 * Hosted Postgres grants also hold a shared advisory lock so a reduction
 * on another instance can detect grants made against the old capacity.
 */
let seatQueue: Promise<void> = Promise.resolve();
type SeatSlot = { release?: () => void; unlock?: () => Promise<void>; done?: boolean };
const seatSlot = new AsyncLocalStorage<SeatSlot>();

/** Run one request with a slot for the seat lock; the end of the request frees it. */
export async function withSeatLock<T>(fn: () => Promise<T>): Promise<T> {
  const slot: SeatSlot = {};
  try {
    return await seatSlot.run(slot, fn);
  } finally {
    slot.done = true;
    try {
      await slot.unlock?.();
    } finally {
      slot.release?.();
    }
  }
}

export async function takeSeatLock(verification = false): Promise<void> {
  const slot = seatSlot.getStore();
  // Not a request, this request holds it already, or work that outlived its request
  // (a Slack event handled after the ack): nobody would release it.
  // ponytail: such late work runs unlocked; give it its own withSeatLock if it races.
  if (!slot || slot.done) {
    if (verification) throw new ConflictError("Seat verification requires a request lock.");
    return;
  }
  if (slot.release) return;
  let release!: () => void;
  const mine = new Promise<void>((r) => (release = r));
  const before = seatQueue;
  seatQueue = before.then(() => mine);
  slot.release = release;
  let timer: NodeJS.Timeout | undefined;
  const busy = () => new ConflictError("A seat change is in progress. Retry shortly.");
  try {
    await Promise.race([before, new Promise<void>((_, reject) => {
      timer = setTimeout(() => reject(busy()), 15_000);
    })]);
  } finally {
    clearTimeout(timer);
  }
  if (!config.SHARED_DEPLOYMENT || !config.OFFICIAL_COMMUNITY_SSO_SECRET) return;
  const db = getDb();
  if (db.dialect !== "postgres") return;
  // TheOwl has published the lower cap before requesting verification.
  // Only grants that already read the old cap need to drain. A single
  // autocommit statement suffices to check for those shared locks.
  if (verification) {
    const row = await db.get("SELECT pg_try_advisory_xact_lock(2197, 1) AS acquired");
    if (!row?.acquired) throw busy();
    return;
  }
  const client = await (db as PostgresAdapter).pool.connect();
  try {
    const result = await client.query("SELECT pg_try_advisory_lock_shared(2197, 1) AS acquired");
    if (!result.rows[0]?.acquired) throw busy();
  } catch (error) {
    client.release(true);
    throw error;
  }
  slot.unlock = async () => {
    try {
      await client.query("SELECT pg_advisory_unlock_shared(2197, 1)");
    } catch {
      client.release(true);
      return;
    }
    client.release();
  };
}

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
  // An invite to a channel with its own nest under a public parent (PO-1868).
  "context_channel_members",
  "context_grant",
  "context_nest_teams",
  "context_resolve_access_request",
  // Public -> private makes readers paid seats (PO-1868).
  "context_set_visibility",
  "context_share_nest",
]);

/**
 * Billing per person (pricing spec §3.3): each person bills once. Anyone who
 * authors or approves (owner, admin, reviewer, editor, server admin) holds a
 * seat ("user"); everyone else is a viewer (free). po-1807: editors are seats.
 *
 * PO-1868: on a private or org nest every role is a seat, a reader too; viewers
 * are free on public nests only. A nest at org makes every person a seat.
 * Hootie's system nest and a channel's own nest (its members are the
 * channel's) never bill this way.
 */
export type BillingClass = "user" | "viewer";

const RANK: Record<BillingClass, number> = { viewer: 0, user: 1 };
const CLASSES: BillingClass[] = ["viewer", "user"];

/** A nest permission (collaborator, team or grant) as a billing class. */
export function permissionClass(permission: string | null | undefined): BillingClass {
  return permission === "admin" || permission === "owner" || permission === "write" ? "user" : "viewer";
}

/** A steward role: editors author, reviewers and admins approve; all hold a seat. */
export function stewardClass(role: string | null | undefined): BillingClass {
  return role === "viewer" ? "viewer" : "user";
}

/** The same Nest role rules apply server-wide and within one hosted account. */
async function nestBillingRanks(sys: string, byRole = false, ownerId?: string) {
  const db = getDb();
  // byRole: the count before private nests took seats (the no-key Free gate).
  const PAID = byRole ? () => "1 = 0" : PAID_NEST;
  const scope = ownerId ? "WITH owned AS (SELECT id, user_id, visibility, shared_teams FROM nests WHERE user_id = ?)" : "";
  const source = ownerId ? "owned" : "nests";
  const p = (n: number) => [...(ownerId ? [ownerId] : []), ...(byRole ? [] : Array(n).fill(sys))];
  const [rows, nests] = await Promise.all([
    db.all(
      `${scope} SELECT user_id, 1 AS r FROM ${source}
       UNION ALL
       SELECT c.user_id, CASE WHEN ${PAID("n")} THEN 1 WHEN c.permission IN ('admin', 'write') THEN 1 ELSE 0 END
         FROM nest_collaborators c JOIN ${source} n ON n.id = c.nest_id
       UNION ALL
       SELECT u.id, CASE WHEN ${PAID("n")} THEN 1 WHEN s.role = 'viewer' THEN 0 ELSE 1 END
         FROM stewards s JOIN users u ON LOWER(u.email) = LOWER(s.user_email) JOIN ${source} n ON n.id = s.nest_id
        WHERE s.is_active = 1
          -- a creator auto-stewarding their own document is not a reviewer grant
          AND LOWER(s.assigned_by) != LOWER(s.user_email)
       UNION ALL
       SELECT g.user_id, CASE WHEN ${PAID("n")} THEN 1 WHEN g.role = 'write' THEN 1 ELSE 0 END
         FROM grants g JOIN ${source} n ON n.id = g.nest_id
       UNION ALL
       -- a member of a channel whose own nest bills by itself (a public parent)
       SELECT g.user_id, 1
         FROM grants g
         JOIN container_nests cn ON cn.parent_nest_id = g.nest_id AND cn.container_id = g.target
         JOIN ${source} n ON n.id = cn.nest_id
        WHERE g.target_type = 'document' AND ${PAID("n")}`,
      p(4),
    ) as Promise<Array<{ user_id: string | null; r: number }>>,
    db.all(
      `${scope} SELECT n.shared_teams, CASE WHEN ${PAID("n")} THEN 1 ELSE 0 END AS paid
         FROM ${source} n WHERE n.shared_teams IS NOT NULL AND n.shared_teams != '[]'`,
      p(1),
    ) as Promise<Array<{ shared_teams: string; paid: number }>>,
  ]);

  const best = new Map<string, number>();
  const bump = (id: string | null | undefined, r: number) => {
    if (id && r > (best.get(id) ?? -1)) best.set(id, r);
  };
  for (const row of rows) bump(row.user_id, Number(row.r));

  // Hosted custom Teams reserve seats even before sharing. Imported rosters
  // and the synced subscription mirror keep their own billing rules.
  const teamPaid = new Map<string, boolean>();
  if (ownerId) {
    const owned = await db.all<{ id: string }>("SELECT id FROM teams WHERE owner_id = ? AND source IS NULL", [ownerId]);
    for (const team of owned) teamPaid.set(team.id, true);
  }
  for (const n of nests) {
    for (const ref of parseJsonArray(n.shared_teams)) {
      if (ref?.teamId) teamPaid.set(ref.teamId, teamPaid.get(ref.teamId) === true || Number(n.paid) === 1);
    }
  }
  if (teamPaid.size) {
    const ids = [...teamPaid.keys()];
    const teams = (await db.all(
      `SELECT id, members FROM teams WHERE id IN (${ids.map(() => "?").join(",")})`,
      ids,
    )) as Array<{ id: string; members: string | null }>;
    for (const t of teams) {
      for (const m of parseJsonArray(t.members)) {
        bump(m?.userId, teamPaid.get(t.id) ? RANK.user : RANK[permissionClass(teamRoleToPermission(m?.role))]);
      }
    }
  }
  return best;
}

/** People occupying seats through the owner's Nests or custom Teams. */
export async function hostedAccessSeatEmails(ownerId: string): Promise<string[]> {
  if (!ownerId) return [];
  const ranks = await nestBillingRanks((await storedSystemNestId()) ?? "", false, ownerId);
  const ids = [...ranks].filter(([, rank]) => rank === RANK.user).map(([id]) => id);
  if (!ids.length) return [];
  const people = await getDb().all<{ email: string }>(
    `SELECT email FROM users WHERE id != ? AND COALESCE(is_service, 0) = 0
       AND id IN (${ids.map(() => "?").join(",")})`,
    [ANON_USER_ID, ...ids],
  );
  return people.map((u) => u.email);
}

/** Server-wide billing also includes implicit org access and server admins. */
export async function billingClasses(opts: { byRole?: boolean } = {}): Promise<Map<string, BillingClass>> {
  const db = getDb();
  const sys = (await storedSystemNestId()) ?? "";
  const [best, users, org] = await Promise.all([
    nestBillingRanks(sys, opts.byRole),
    db.all<{ id: string; email: string }>("SELECT id, email FROM users WHERE id != ? AND COALESCE(is_service, 0) = 0", [ANON_USER_ID]),
    opts.byRole ? undefined : db.get(`SELECT 1 AS x FROM nests n WHERE n.visibility = 'org' AND ${PAID_NEST("n")} LIMIT 1`, [sys]),
  ]);
  const owner = getCurrentLicense()?.ownerEmail?.toLowerCase();
  const out = new Map<string, BillingClass>();
  for (const u of users) {
    const email = (u.email || "").toLowerCase();
    const rank = org || (email && (email === owner || isSuperAdmin(email))) ? RANK.user : best.get(u.id);
    if (rank !== undefined) out.set(u.id, CLASSES[rank]);
  }
  return out;
}

/**
 * SQL: nest `n` bills every role as a user: private or org, not the system
 * nest, and not a channel's own nest under a private or org parent (its people
 * already hold a seat there). A channel's own nest under a public parent bills
 * by itself. One `?` = the system nest id.
 */
const PAID_NEST = (n: string) =>
  `(${n}.visibility IN ('private', 'org') AND ${n}.id != ? AND NOT EXISTS (SELECT 1 FROM container_nests cn JOIN nests cp ON cp.id = cn.parent_nest_id WHERE cn.nest_id = ${n}.id AND cp.visibility IN ('private', 'org')))`;

/** The first of these nests that bills every role as a user, or null. */
export async function paidNestOf(nestIds: Array<string | null | undefined>): Promise<string | null> {
  const ids = [...new Set(nestIds.filter((id): id is string => !!id))];
  if (!ids.length) return null;
  const row = (await getDb().get(
    `SELECT n.id FROM nests n WHERE n.id IN (${ids.map(() => "?").join(",")}) AND ${PAID_NEST("n")} LIMIT 1`,
    [...ids, (await storedSystemNestId()) ?? ""],
  )) as { id: string } | undefined;
  return row?.id ?? null;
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
  for (const c of classes.values()) if (c === "user") users++;
  return { users };
}

/** Seats in use on this server — what the license poll reports. */
export async function countBilled(opts: { byRole?: boolean } = {}): Promise<{ users: number }> {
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
  /** The address the caller named, echoed back in the confirm. null: show no address. */
  email?: string | null;
  from?: BillingClass;
  /** The nest the grant is on: on a private or org nest every role is a user (PO-1868). */
  nestId?: string;
  /** Set by the Team service for a hosted custom roster, even without a Nest. */
  teamOwnerEmail?: string;
  /** Direct email invitations can offer to add the person to the paid roster. */
  directInviteBy?: string;
  /** One of "everyone else on this server" (a nest going to org): the confirm shows one line for all of them, never a count. */
  everyone?: true;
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
 * A grant that raises a seat holds the seat lock until its request ends, so
 * parallel grants at the last seat are checked one after the other.
 */
export async function assertCanGrant(changes: GrantChange[]): Promise<void> {
  const ent = getEntitlement();
  // PO-1868: on a private or org nest any role is a seat. A row the person
  // already holds on that nest (`from` set) already counts as one.
  const paid = new Set<string>();
  for (const id of new Set(changes.map((c) => c.nestId))) {
    if (id && (await paidNestOf([id]))) paid.add(id);
  }
  if (paid.size) {
    changes = changes.map((c) =>
      c.nestId && paid.has(c.nestId) ? { ...c, next: "user", from: c.from === undefined ? undefined : "user" } : c,
    );
  }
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
    // Offer one combined confirmation for a paid Team invite. No writes here.
    // A Team already shared with several Nests still has a single invite.
    const invite = raises.find(change => change.directInviteBy);
    if (invite) {
      const { assertHostedCanGrant } = await import("./hosted-subscription.js");
      await assertHostedCanGrant([invite], true);
    }
    // The 409 echoes only the address the caller sent: an id is never looked
    // up, or any admin could turn a user id into an email (PO-1816).
    const seen = new Set<string>();
    const asked: Array<{ email: string | null; from: BillingClass; to: BillingClass; everyone?: true }> = [];
    for (const r of raises) {
      if (r.everyone) {
        if (seen.has("everyone")) continue;
        seen.add("everyone");
        asked.push({ email: null, from: "viewer", to: r.next, everyone: true });
        continue;
      }
      const email = r.email ?? null;
      const key = r.userId ?? `email:${(email ?? "").toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      asked.push({ email, from: r.from ?? "viewer", to: r.next });
    }
    throw new BillingConfirmError(asked);
  }

  await takeSeatLock();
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
    after.users++;
  }

  if (ent.maxUsers != null && after.users > ent.maxUsers && after.users > before.users) {
    throw new PlanLimitError("users", ent.maxUsers, planLimitMessage("users", ent.maxUsers, "owner"));
  }

  const { assertHostedCanGrant } = await import("./hosted-subscription.js");
  await assertHostedCanGrant(raises);
}

/**
 * A nest going from public to private, or to org (PO-1868): ask to confirm
 * the people whose seat rises, then refuse past the plan. Only raises are
 * checked, so a server already over its plan keeps everyone. Callers check
 * before they write, so a refusal changes nothing.
 *
 * To private: this nest's people (collaborators, grants, stewards, shared
 * teams) become users. To org: every person on the server does; the confirm
 * names nobody outside this nest, whom its owner may not know.
 */
export async function assertCanChangeVisibility(nestId: string, from: NestVisibility, to: NestVisibility): Promise<void> {
  if (to === "public" || to === from || (from === "org" && to === "private")) return;
  const db = getDb();
  // Hootie's system nest and a channel's own nest never bill their people this way.
  if (nestId === (await storedSystemNestId()) || (await db.get("SELECT 1 AS x FROM container_nests WHERE nest_id = ?", [nestId]))) return;
  const here = new Map<string, BillingClass>();
  const bump = (id: string | null | undefined, c: BillingClass) => {
    if (id && RANK[c] > RANK[here.get(id) ?? "viewer"]) here.set(id, c);
    else if (id && !here.has(id)) here.set(id, c);
  };
  const rows = (await db.all(
    `SELECT user_id, permission AS role, 'c' AS k FROM nest_collaborators WHERE nest_id = ?
     UNION ALL SELECT user_id, role, 'g' FROM grants WHERE nest_id = ?
     UNION ALL SELECT u.id, s.role, 's' FROM stewards s JOIN users u ON LOWER(u.email) = LOWER(s.user_email)
      WHERE s.nest_id = ? AND s.is_active = 1 AND LOWER(s.assigned_by) != LOWER(s.user_email)`,
    [nestId, nestId, nestId],
  )) as Array<{ user_id: string; role: string; k: string }>;
  for (const r of rows) bump(r.user_id, r.k === "s" ? stewardClass(r.role) : permissionClass(r.role));
  const nest = (await db.get("SELECT user_id, shared_teams FROM nests WHERE id = ?", [nestId])) as
    | { user_id: string; shared_teams: string | null }
    | undefined;
  const teamIds = parseJsonArray(nest?.shared_teams).map((r) => r?.teamId).filter(Boolean) as string[];
  if (teamIds.length) {
    const teams = (await db.all(`SELECT members FROM teams WHERE id IN (${teamIds.map(() => "?").join(",")})`, teamIds)) as Array<{
      members: string | null;
    }>;
    for (const t of teams) for (const m of parseJsonArray(t.members)) bump(m?.userId, permissionClass(teamRoleToPermission(m?.role)));
  }
  if (nest?.user_id) here.set(nest.user_id, "user");

  const changes: GrantChange[] = [];
  // The caller named nobody here: the server found this nest's own people, whom
  // its admin sees in the member list, so the confirm may name them. (An id the
  // caller sent is never turned into an address: PO-1816.)
  const people = (await db.all("SELECT id, email FROM users WHERE id != ? AND COALESCE(is_service, 0) = 0", [ANON_USER_ID])) as Array<{
    id: string;
    email: string;
  }>;
  const emails = new Map(people.map((u) => [u.id, u.email]));
  if (from === "public") for (const [userId, cls] of here) changes.push({ userId, email: emails.get(userId), from: cls, next: "user" });
  if (to === "org") {
    for (const { id } of people) if (!here.has(id)) changes.push({ userId: id, next: "user", email: null, everyone: true });
  }
  await assertCanGrant(changes);
}

/**
 * Why a role change was refused, worded for who asked: only the license owner
 * can upgrade (Settings → License, which opens PromptOwl billing), another
 * server admin is told who that is, and anyone else asks a server admin. The
 * API error handler picks the audience per request.
 */
export function planLimitMessage(
  limit: "users" | "account_owners",
  max: number,
  audience: "owner" | "admin" | "member",
  ownerEmail?: string | null,
): string {
  const full =
    limit === "users"
      ? `This server's plan includes ${max} ${max === 1 ? "seat" : "seats"} (people who author or approve, and everyone with access to a private nest), and all are in use.`
      : `This server's plan includes ${max} account ${max === 1 ? "owner" : "owners"}.`;
  if (audience === "owner") return `${full} Upgrade the plan from Settings → License to add more.`;
  if (audience === "admin") return `${full} Only the license owner${ownerEmail ? `, ${ownerEmail},` : ""} can buy seats.`;
  return `${full} Ask your server admin to add seats.`;
}

/** The plan-limit text for the person who asked (REST 402 and MCP PLAN_LIMIT). */
export async function planLimitText(err: PlanLimitError, userId: string | null | undefined): Promise<string> {
  // Hosted limits belong to the subscription, not the server license.
  if (err.scope === "hosted") return err.message;
  const audience = !userId
    ? "member"
    : (await isLicenseOwnerUser(userId).catch(() => false))
      ? "owner"
      : (await isServerAdminUserId(userId).catch(() => false))
        ? "admin"
        : "member";
  return planLimitMessage(err.limit, err.max, audience, getLicenseOwnerEmail());
}

/**
 * Refuse a new server admin (Account Owner) past the plan's cap — Free has one.
 * A server admin also holds a seat, so the seat cap applies too.
 */
export async function assertCanAddAccountOwner(email: string): Promise<void> {
  const max = getEntitlement().maxAccountOwners;
  if (max != null) await assertAccountOwnerSlot(email, max);
  const user = (await getDb().get("SELECT id FROM users WHERE LOWER(email) = LOWER(?)", [email])) as
    | { id: string }
    | undefined;
  await assertCanGrant([{ userId: user?.id ?? null, next: "user", email }]);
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
    throw new PlanLimitError("account_owners", max, planLimitMessage("account_owners", max, "owner"));
  }
}
