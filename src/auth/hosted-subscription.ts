/**
 * Hosted Team seats on SHARED_DEPLOYMENT. PromptOwl holds the subscription.
 * The hosted server license stays Enterprise for running the service; customer
 * caps come from this module. Self-hosted servers do not use it.
 */
import { config } from "../config.js";
import { getDb } from "../db/client.js";
import { HostedInviteError, PlanLimitError, ValidationError } from "../shared/errors.js";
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
        Authorization: `Bearer ${secret}`,
        "Content-Type": "application/json",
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

export async function fetchHostedSubscription(email: string): Promise<HostedSubscription> {
  return promptOwl(`/api/community/hosted-subscription?email=${encodeURIComponent(email)}`);
}

export async function addHostedMember(ownerEmail: string, email: string): Promise<HostedSubscription> {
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

async function billedOnOwnerNests(ownerEmail: string): Promise<Set<string>> {
  const owner = (await getDb().get("SELECT id FROM users WHERE LOWER(email) = LOWER(?)", [ownerEmail])) as
    | { id: string }
    | undefined;
  if (!owner) return new Set();
  const nests = (await getDb().all("SELECT id FROM nests WHERE user_id = ?", [owner.id])) as Array<{ id: string }>;
  const ids = new Set<string>([owner.id]);
  for (const nest of nests) {
    const collabs = (await getDb().all(
      "SELECT user_id FROM nest_collaborators WHERE nest_id = ?",
      [nest.id],
    )) as Array<{ user_id: string }>;
    for (const c of collabs) ids.add(c.user_id);
    const grants = (await getDb().all(
      "SELECT user_id FROM grants WHERE nest_id = ? AND user_id IS NOT NULL",
      [nest.id],
    )) as Array<{ user_id: string }>;
    for (const g of grants) ids.add(g.user_id);
  }
  return ids;
}

/**
 * Hosted grant gate. Team: billed people on the owner's nests must be on the
 * subscription. Free: billed people on those nests cannot pass 10.
 */
export async function assertHostedCanGrant(
  changes: Array<{ userId?: string | null; email?: string | null; nestId?: string; next: string }>,
): Promise<void> {
  if (!config.SHARED_DEPLOYMENT) return;
  // Hosted caps need the PromptOwl secret. Without it, existing shared-deployment
  // tests and a server that has not been wired yet keep the license-key seat model.
  if (!config.OFFICIAL_COMMUNITY_SSO_SECRET) return;
  for (const change of changes) {
    if (!change.nestId || change.next === "viewer") continue;
    const ownerEmail = await nestOwnerEmail(change.nestId);
    if (!ownerEmail) continue;
    let email = (change.email || "").toLowerCase();
    if (!email && change.userId) {
      const u = (await getDb().get("SELECT email FROM users WHERE id = ?", [change.userId])) as
        | { email?: string }
        | undefined;
      email = (u?.email || "").toLowerCase();
    }
    if (!email) continue;
    const sub = await fetchHostedSubscription(ownerEmail);
    if (sub.plan === "team" && sub.active) {
      if (!sub.members.map((m) => m.toLowerCase()).includes(email)) {
        throw new HostedInviteError(sub.ownerEmail, sub.seatsUsed >= sub.seatsAllowed);
      }
      continue;
    }
    const billed = await billedOnOwnerNests(ownerEmail);
    const already = change.userId ? billed.has(change.userId) : false;
    if (!already && billed.size >= HOSTED_FREE_SEATS) {
      throw new PlanLimitError(
        "users",
        HOSTED_FREE_SEATS,
        `This hosted account is on Free, with ${HOSTED_FREE_SEATS} users. Buy Team to add more people.`,
        "hosted",
      );
    }
  }
}
