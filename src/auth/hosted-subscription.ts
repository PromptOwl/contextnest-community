/**
 * Hosted Team seats on SHARED_DEPLOYMENT. PromptOwl holds the subscription.
 * The hosted server license stays Enterprise for running the service; customer
 * caps come from this module. Self-hosted servers do not use it.
 */
import { config } from "../config.js";
import { getDb } from "../db/client.js";
import { normalizeEmail } from "../shared/email.js";
import { hostedAccessSeatEmails, takeSeatLock, type GrantChange } from "./seats.js";
import { ConflictError, HostedInviteError, PlanLimitError, ValidationError } from "../shared/errors.js";
import {
  createTeam,
  findTeamByExternalId,
  replaceTeamRoster,
  resolveMemberIdentity,
} from "../governance/teams-service.js";
import type { TeamMember } from "../shared/types.js";

export const HOSTED_TEAM_SOURCE = "hosted-team";
export const HOSTED_FREE_SEATS = 10;

export type HostedSubscription = {
  canBuyTeam?: boolean;
  plan: "free" | "team";
  ownerEmail: string;
  subscriptionId: string | null;
  seatsAllowed: number;
  seatChangePending?: boolean;
  teamEndsAt?: string;
  seatsUsed: number;
  members: string[];
  canManage: boolean;
  active: boolean;
};

const base = () => config.PROMPTOWL_API_URL.replace(/\/$/, "");

async function promptOwl(path: string, init?: RequestInit): Promise<HostedSubscription> {
  const secret = config.OFFICIAL_COMMUNITY_SSO_SECRET;
  if (!secret) throw new ValidationError("Hosted Team is not configured on this server.");
  let res: Response;
  try {
    res = await fetch(`${base()}${path}`, {
      ...init,
      headers: {
        // Content-Type and the Vercel bypass header come from here.
        ...config.PROMPTOWL_FETCH_HEADERS,
        Authorization: `Bearer ${secret}`,
        ...(init?.headers || {}),
      },
    });
  } catch {
    throw new ValidationError("Could not reach PromptOwl.");
  }
  const data = (await res.json().catch(() => ({}))) as HostedSubscription & { error?: string };
  if (!res.ok) throw new ValidationError(data.error || `PromptOwl returned HTTP ${res.status}.`);
  return data;
}

export async function fetchHostedSubscription(email: string, includeCredits = false): Promise<HostedSubscription> {
  return promptOwl(`/api/community/hosted-subscription?email=${encodeURIComponent(email)}${includeCredits ? "&credits=1" : ""}`);
}

export async function addHostedMember(ownerEmail: string, email: string): Promise<HostedSubscription> {
  // PromptOwl holds the roster, but local Teams and Nest access also occupy seats.
  await takeSeatLock();
  const sub = await fetchHostedSubscription(ownerEmail);
  if (!sub.canManage || sub.plan !== "team" || !sub.active) {
    throw new ValidationError("Only a Team owner can add members.");
  }
  const { occupied, limit } = await hostedSeats(sub);
  if (!occupied.has(normalizeEmail(email)) && occupied.size >= limit) {
    throw new PlanLimitError("users", limit, "All Team seats are in use.", "hosted");
  }
  return promptOwl("/api/community/hosted-subscription", {
    method: "POST",
    body: JSON.stringify({ ownerEmail, email }),
  });
}

export async function removeHostedMember(ownerEmail: string, email: string): Promise<HostedSubscription> {
  return promptOwl("/api/community/hosted-subscription", {
    method: "DELETE",
    body: JSON.stringify({ ownerEmail, email }),
  });
}

/** Upsert the local Team that matches a paid hosted subscription. */
export async function syncHostedTeam(userId: string, email: string): Promise<void> {
  if (!config.SHARED_DEPLOYMENT) return;
  let sub: HostedSubscription;
  try {
    sub = await fetchHostedSubscription(email);
  } catch {
    return;
  }
  await syncHostedRoster(sub);
}

export async function syncHostedRoster(sub: HostedSubscription): Promise<void> {
  if (!config.SHARED_DEPLOYMENT || sub.plan !== "team" || !sub.active || !sub.subscriptionId) return;
  const owner = (await getDb().get("SELECT id FROM users WHERE LOWER(email) = LOWER(?)", [sub.ownerEmail])) as
    | { id: string }
    | undefined;
  if (!owner) return;
  let team = await findTeamByExternalId({
    ownerId: owner.id,
    source: HOSTED_TEAM_SOURCE,
    externalId: sub.subscriptionId,
  });
  if (!team) {
    team = await createTeam({
      name: "Hosted Team",
      ownerId: owner.id,
      source: HOSTED_TEAM_SOURCE,
      externalId: sub.subscriptionId,
    });
  }
  const members: TeamMember[] = [];
  for (const memberEmail of sub.members) {
    const ident = await resolveMemberIdentity({ email: memberEmail });
    members.push({
      userId: ident.userId,
      email: ident.email,
      role: ident.userId === owner.id ? "admin" : "editor",
    });
  }
  await replaceTeamRoster({
    teamId: team.id,
    members,
    callerUserId: owner.id,
    allowAdmin: true,
  });
}

async function nestOwnerEmail(nestId: string): Promise<string | null> {
  const row = (await getDb().get(
    "SELECT u.email FROM nests n JOIN users u ON u.id = n.user_id WHERE n.id = ?",
    [nestId],
  )) as { email?: string } | undefined;
  return row?.email?.toLowerCase() || null;
}

/** Local access consumes seats without changing the paid roster. */
export async function hostedSeatHolders(ownerEmail: string, members: string[]) {
  ownerEmail = normalizeEmail(ownerEmail);
  const owner = await getDb().get<{ id: string }>("SELECT id FROM users WHERE LOWER(email) = ?", [ownerEmail]);
  const occupied = new Set([ownerEmail, ...members.map(normalizeEmail).filter(Boolean)]);
  if (owner?.id) {
    for (const email of await hostedAccessSeatEmails(owner.id)) occupied.add(normalizeEmail(email));
  }
  return { ownerEmail, ownerId: owner?.id, occupied };
}

async function hostedSeats(sub: HostedSubscription) {
  const paid = sub.plan === "team" && sub.active;
  const holders = await hostedSeatHolders(sub.ownerEmail, paid ? sub.members : []);
  return { ...holders, paid, pending: sub.seatChangePending, members: sub.members, limit: paid ? sub.seatsAllowed : HOSTED_FREE_SEATS };
}

export async function withHostedSeatUsage(sub: HostedSubscription): Promise<HostedSubscription> {
  const { occupied, limit } = await hostedSeats(sub);
  return { ...sub, seatsUsed: occupied.size, seatsAllowed: limit };
}

/** Check each hosted account against the unique people in the proposed batch. */
export async function assertHostedCanGrant(
  changes: Array<Partial<GrantChange> & Pick<GrantChange, "next">>,
  previewInvite = false,
): Promise<void> {
  if (!config.SHARED_DEPLOYMENT) return;
  // Hosted caps need the PromptOwl secret. Without it, existing shared-deployment
  // tests and a server that has not been wired yet keep the license-key seat model.
  if (!config.OFFICIAL_COMMUNITY_SSO_SECRET) return;
  // An ID-based grant uses the account's address even when an email was also supplied.
  const ids = [...new Set(changes.flatMap(c => (c.nestId || c.teamOwnerEmail) && c.userId ? [c.userId] : []))];
  const users = ids.length ? await getDb().all<{ id: string; email: string; is_service?: number }>(
    `SELECT id, email, is_service FROM users WHERE id IN (${ids.map(() => "?").join(",")})`, ids,
  ) : [];
  const addresses = new Map(users.map(u => [u.id, u.email]));
  const serviceIds = new Set(users.filter((u) => Number(u.is_service) === 1).map((u) => u.id));
  const owners = new Map<string, string | null>();
  const accounts = new Map<string, Awaited<ReturnType<typeof hostedSeats>>>();
  for (const change of changes) {
    if (change.userId && serviceIds.has(change.userId)) continue;
    if (change.next === "viewer") continue;
    let ownerEmail = change.teamOwnerEmail;
    if (change.nestId) {
      if (!owners.has(change.nestId)) owners.set(change.nestId, await nestOwnerEmail(change.nestId));
      ownerEmail = owners.get(change.nestId) ?? undefined;
    }
    if (!ownerEmail) continue;
    const email = normalizeEmail((change.userId && addresses.get(change.userId)) || change.email || "");
    if (!email) continue;
    let seats = accounts.get(ownerEmail);
    if (!seats) {
      const sub = await fetchHostedSubscription(ownerEmail);
      if (previewInvite && (sub.plan !== "team" || !sub.active)) continue;
      seats = await hostedSeats(sub);
      accounts.set(ownerEmail, seats);
    }
    const { occupied, paid, limit } = seats;
    if (paid && change.directInviteBy && email !== seats.ownerEmail && !seats.members.some(m => normalizeEmail(m) === email)) {
      // Keep the team-leader response for other callers. Only its owner gets
      // the actionable combined Team and Nest confirmation.
      if (previewInvite && change.directInviteBy !== seats.ownerId) continue;
      throw new HostedInviteError(seats.ownerEmail, !occupied.has(email) && occupied.size >= limit);
    }
    if (previewInvite) continue;
    if (occupied.has(email)) continue;
    if (paid && seats.pending) throw new ConflictError("Team seat count is changing. Retry shortly.");
    if (paid && (!change.teamOwnerEmail || occupied.size >= limit)) {
      throw new HostedInviteError(seats.ownerEmail, occupied.size >= limit);
    }
    // Project the whole batch before its caller writes any grants.
    occupied.add(email);
    if (occupied.size > limit) {
      throw new PlanLimitError(
        "users",
        HOSTED_FREE_SEATS,
        `This hosted account is on Free, with ${HOSTED_FREE_SEATS} users. Buy Team to add more people.`,
        "hosted",
      );
    }
  }
}
