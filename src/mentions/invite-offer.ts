/**
 * PO-1625: a mention of someone outside the nest offers an explicit invite.
 *
 * PO-1597 (#667) made such a mention reach nobody: before it, the mention
 * silently added the person as a reader. Misha (2026-12-04): "We should
 * absolutely do a mention invite" — but as an explicit step. So the write
 * that carried the mention reports who it named that cannot open the nest
 * (`not_in_nest`) and what the writer may do about it (`invite_action`):
 *
 *   - "share": the writer may share the nest (write or higher, the same rule
 *     as the Collaborators tab, POST /collaborators and context_share_nest).
 *     The client sends the ordinary share, with its notification, billing
 *     confirm and escalation cap.
 *   - "ask":   the writer may not share. They can file an invite request
 *     (access-request-service createInviteRequest) that the nest's owner and
 *     admins approve or deny.
 *
 * This module only REPORTS. It never writes a collaborator row, a request or
 * a notification: a mention alone grants nothing.
 *
 * Who is told: only a writer who may see the nest's roster (canSeeRoster, the
 * rule the mention outcomes already follow). A visitor to a public nest is
 * told nothing, or "Sal isn't in this nest" would let anyone probe who is on
 * it. And only with the people directory on (PEOPLE_SUGGEST_ALL_USERS): with
 * it off a typed address never resolves to an account, so the answer would
 * confirm that an account exists.
 */
import { getDb } from "../db/client.js";
import { config } from "../config.js";
import { canSeeRoster, findDirectoryPerson, listNestPeople } from "../nests/people-service.js";
import { canOpenNode } from "../governance/mention-notify.js";
import { MAX_MENTION_RECIPIENTS, resolveMention } from "../shared/mentions.js";
import { permissionLevel, resolveNestAccess } from "../shared/access.js";

export interface OffNestPerson {
  /** The `@name` as written. */
  name: string;
  email: string;
  display_name: string;
}

export type InviteAction = "share" | "ask";

export interface InviteOffer {
  not_in_nest: OffNestPerson[];
  invite_action: InviteAction | null;
}

/**
 * May this nest take an invite at all? Not a chat container nest (PO-1555,
 * #672): its readers follow the channel's members, and nobody adds one
 * directly. Until #672 is merged the table does not exist, and every nest
 * takes invites. Any other error answers false (fail closed: no offer).
 */
export async function nestTakesInvites(nestId: string): Promise<boolean> {
  try {
    return !(await getDb().get("SELECT 1 AS x FROM container_nests WHERE nest_id = ? LIMIT 1", [nestId]));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/no such table:\s*container_nests\b|relation "container_nests" does not exist/i.test(msg)) return true;
    console.warn("[mentions] container nest lookup failed; no invite offered", nestId, msg);
    return false;
  }
}

/**
 * The people a write named who cannot open `nodeId`, and what the writer may
 * do. Null when there is nothing to say (or nothing the writer may be told).
 */
export async function mentionInviteOffer(params: {
  nestId: string;
  nodeId: string;
  /** The `@names` the write added. */
  names: string[];
  actorEmail: string;
  /** Resolved from actorEmail when absent. */
  actorUserId?: string;
}): Promise<InviteOffer | null> {
  const { nestId, nodeId, names, actorEmail } = params;
  if (!config.PEOPLE_SUGGEST_ALL_USERS || names.length === 0) return null;
  try {
    const actorUserId =
      params.actorUserId ??
      ((await getDb().get("SELECT id FROM users WHERE LOWER(email) = LOWER(?)", [actorEmail])) as { id: string } | undefined)
        ?.id;
    if (!actorUserId) return null;
    const roster = await listNestPeople(nestId);
    if (!(await canSeeRoster(nestId, actorUserId, actorEmail, roster))) return null;
    if (!(await nestTakesInvites(nestId))) return null;
    const access = await resolveNestAccess(nestId, actorUserId);
    // An archived nest is read-only: nobody can be added to it.
    if (access.archived) return null;

    const actor = actorEmail.toLowerCase();
    const seen = new Set<string>();
    const off: OffNestPerson[] = [];
    for (const name of names) {
      if (off.length >= MAX_MENTION_RECIPIENTS) break;
      if (resolveMention(roster, name)) continue;
      const person = await findDirectoryPerson(name);
      if (!person?.userId) continue;
      const key = person.email.toLowerCase();
      if (key === actor || seen.has(key)) continue;
      seen.add(key);
      // A reader through public or org visibility can already open it.
      if (await canOpenNode(nestId, nodeId, person.userId, person.email)) continue;
      off.push({ name, email: person.email, display_name: person.name?.trim() || person.email });
    }
    if (off.length === 0) return null;
    const share = permissionLevel(access.permission) >= permissionLevel("write");
    return { not_in_nest: off, invite_action: share ? "share" : "ask" };
  } catch (err) {
    // Display only: never fail the write that carried the mention.
    console.warn("[mentions] invite offer failed", nestId, nodeId, err instanceof Error ? err.message : err);
    return null;
  }
}

/** One line for an MCP tool's text result; "" when there is no offer. */
export function inviteOfferLine(offer: InviteOffer | null | undefined): string {
  if (!offer || offer.not_in_nest.length === 0) return "";
  const who = offer.not_in_nest.map((p) => p.email).join(", ");
  const verb = offer.not_in_nest.length === 1 ? "is" : "are";
  if (offer.invite_action === "share") {
    return `Not in this nest: ${who} ${verb} not a member and got nothing. To invite them, call context_share_nest with their email (permission "read" by default).`;
  }
  return `Not in this nest: ${who} ${verb} not a member and got nothing. You cannot share this nest; to ask an owner, call context_request_access with \`invite\` set to their email.`;
}
