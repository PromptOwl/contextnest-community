/**
 * PO-1625 + PO-1788: a write that names someone who lacks the access it
 * implies offers, explicitly, to add them.
 *
 * PO-1597 (#667) made a mention of someone off the nest reach nobody: before
 * it, the mention silently added the person as a reader. Misha (2026-12-04):
 * "We should absolutely do a mention invite", but as an explicit step. And
 * (2026-12-09, PO-1788): "pop something up to add them to the doc, nest or not
 * at all if they are not already editors". So the write reports, in
 * `needs_access`, who it named that:
 *
 *   - on a document: cannot EDIT it (someone outside the nest, a reader, or
 *     someone who cannot open this document);
 *   - in a channel: cannot open it (someone outside the nest, as in PO-1625).
 *
 * Each person carries `can_add`, the share paths open to the writer, which
 * are the rules those routes already enforce:
 *
 *   - "document": the document share (POST /grants, owner or nest admin), at
 *     edit level. Never for a channel or a conversation.
 *   - "nest": the ordinary nest share at `nest_level` (edit for a document,
 *     read for a channel). For someone with no collaborator row that is
 *     POST /collaborators (write or higher, capped at the writer's level); for
 *     a collaborator who only reads it is the level change PATCH
 *     /collaborators/:id (owner or admin).
 *
 * An empty `can_add` means the writer may only ask an owner
 * (access-request-service createInviteRequest).
 *
 * This module only REPORTS. It never writes a collaborator row, a grant, a
 * request or a notification: a naming alone grants nothing.
 *
 * Who is told: only a writer who may see the nest's roster (canSeeRoster). A
 * visitor to a public nest is told nothing, or "Sal isn't in this nest" would
 * let anyone probe who is on it. Someone outside the nest, named by a NAME, is
 * reported only with the people directory on (PEOPLE_SUGGEST_ALL_USERS). A
 * full email ADDRESS the writer typed is reported either way (PO-1853 EX-9,
 * friction audit FR-3): the answer is the same whether or not an account
 * exists, so it confirms nothing, and "add them" is the ordinary invite.
 * Someone on the roster is reported either way: the writer can see the
 * roster already. An agent or a service or system account is never
 * reported, and is never told: the share routes and Ask an owner are a
 * person's, so a system key would be pointed at a follow-up it cannot take.
 */
import { getDb } from "../db/client.js";
import { config, isEmailish } from "../config.js";
import { canSeeRoster, findDirectoryPerson, listNestPeople, type NestPerson } from "../nests/people-service.js";
import { canOpenNode } from "../governance/mention-notify.js";
import { MAX_MENTION_RECIPIENTS, resolveMention } from "../shared/mentions.js";
import { permissionLevel, resolveNestAccess } from "../shared/access.js";
import { isChannelId } from "../channels/channel-node.js";

export type ShareChoice = "document" | "nest";

export interface NamedPerson {
  /** The `@name` as written (or the assignee's address). */
  name: string;
  email: string;
  display_name: string;
  /** On the nest's roster already (a reader, or no access to this document). */
  in_nest: boolean;
  /** The share paths open to the writer for this person; empty: ask an owner. */
  can_add: ShareChoice[];
}

export interface InviteOffer {
  needs_access: NamedPerson[];
  /** The document or channel the write was on: the target of a document share. */
  node_id: string;
  /** The level "Add to the nest" shares at: edit for a document, read for a channel. */
  nest_level: "write" | "read";
}

/**
 * May this nest take an invite at all? Not a chat container nest (PO-1555,
 * #672): its readers follow the channel's members, and nobody adds one
 * directly. An error answers false (fail closed: no offer).
 */
export async function nestTakesInvites(nestId: string): Promise<boolean> {
  try {
    return !(await getDb().get("SELECT 1 AS x FROM container_nests WHERE nest_id = ? LIMIT 1", [nestId]));
  } catch (err) {
    console.warn("[mentions] container nest lookup failed; no invite offered", nestId, err instanceof Error ? err.message : String(err));
    return false;
  }
}

/** A person's own account: not a hired agent, a service identity or a system. */
async function isPersonAccount(userId: string): Promise<boolean> {
  const row = (await getDb().get(
    `SELECT COALESCE(u.is_service, 0) AS svc,
            (SELECT 1 FROM system_accounts sa WHERE sa.user_id = u.id LIMIT 1) AS sys
       FROM users u WHERE u.id = ?`,
    [userId],
  )) as { svc: number | string; sys: number | null } | undefined;
  return !!row && !Number(row.svc) && !row.sys;
}

/**
 * A full address the writer typed, as a person outside the nest. No account
 * is looked up: the answer must not say whether one exists (EX-9).
 */
function typedAddress(name: string): Pick<NestPerson, "email" | "name" | "userId"> | undefined {
  return isEmailish(name) ? { email: name.trim().toLowerCase(), name: null, userId: null } : undefined;
}

/**
 * The people a write named who lack the access it implies, and what the
 * writer may do about each. Null when there is nothing to say (or nothing the
 * writer may be told).
 */
export async function mentionInviteOffer(params: {
  nestId: string;
  nodeId: string;
  /** The `@names` the write added (and a newly set assignee's address). */
  names: string[];
  actorEmail: string;
  /** Resolved from actorEmail when absent. */
  actorUserId?: string;
}): Promise<InviteOffer | null> {
  const { nestId, nodeId, names, actorEmail } = params;
  if (names.length === 0) return null;
  try {
    const actorUserId =
      params.actorUserId ??
      ((await getDb().get("SELECT id FROM users WHERE LOWER(email) = LOWER(?)", [actorEmail])) as { id: string } | undefined)
        ?.id;
    // Every follow-up on offer (a share, Ask an owner) is a person's: a system
    // or service key is refused all of them, so it is offered none (walk-through W-9).
    if (!actorUserId || !(await isPersonAccount(actorUserId))) return null;
    const roster = await listNestPeople(nestId);
    if (!(await canSeeRoster(nestId, actorUserId, actorEmail, roster))) return null;
    if (!(await nestTakesInvites(nestId))) return null;
    const access = await resolveNestAccess(nestId, actorUserId);
    // An archived nest is read-only: nobody can be added to it.
    if (access.archived) return null;

    const { isConversationId } = await import("../chat/containers.js");
    const { canUserEdit } = await import("../governance/stewardship-service.js");
    // A channel or a conversation is about who can OPEN it, and its members
    // are its own (chat routes): no document share, and roster members are
    // never listed there (PO-1625).
    const chat = isChannelId(nodeId) || isConversationId(nodeId);
    const manages = access.rawPermission === "owner" || access.rawPermission === "admin";
    const shares = permissionLevel(access.permission) >= permissionLevel("write");

    const actor = actorEmail.toLowerCase();
    const seen = new Set<string>();
    const out: NamedPerson[] = [];
    for (const name of names) {
      if (out.length >= MAX_MENTION_RECIPIENTS) break;
      const member = resolveMention(roster, name);
      if (member && chat) continue;
      const person: Pick<NestPerson, "email" | "name" | "userId"> | undefined =
        member ?? (config.PEOPLE_SUGGEST_ALL_USERS ? await findDirectoryPerson(name) : undefined) ?? typedAddress(name);
      if (!person) continue;
      const key = person.email.toLowerCase();
      if (key === actor || seen.has(key)) continue;
      seen.add(key);
      if (person.userId) {
        if (!(await isPersonAccount(person.userId))) continue;
        const enough = chat
          ? await canOpenNode(nestId, nodeId, person.userId, person.email)
          : (await canUserEdit(nestId, nodeId, person.email)).allowed;
        if (enough) continue;
      }
      const row = member
        ? await getDb().get("SELECT 1 AS x FROM nest_collaborators WHERE nest_id = ? AND user_id = ?", [nestId, person.userId])
        : undefined;
      const can_add: ShareChoice[] = [];
      if (!chat && manages) can_add.push("document");
      // A collaborator's level change is the owner's or an admin's; a new row is any sharer's.
      if (row ? manages : shares) can_add.push("nest");
      out.push({ name, email: person.email, display_name: person.name?.trim() || person.email, in_nest: !!member, can_add });
    }
    if (out.length === 0) return null;
    return { needs_access: out, node_id: nodeId, nest_level: chat ? "read" : "write" };
  } catch (err) {
    // Display only: never fail the write that carried the naming.
    console.warn("[mentions] invite offer failed", nestId, nodeId, err instanceof Error ? err.message : err);
    return null;
  }
}

/** The pre-PO-1788 fields, kept so outside clients of the write answers keep working. */
interface LegacyInviteFields {
  not_in_nest?: Array<{ name: string; email: string; display_name: string }>;
  invite_action?: "share" | "ask";
}

/** The offer's fields for a response, or nothing. */
export function inviteFields(offer: InviteOffer | null | undefined): Partial<InviteOffer> & LegacyInviteFields {
  if (!offer?.needs_access.length) return {};
  const off = offer.needs_access.filter((p) => !p.in_nest);
  if (!off.length) return offer;
  return {
    ...offer,
    not_in_nest: off.map(({ name, email, display_name }) => ({ name, email, display_name })),
    invite_action: off.some((p) => p.can_add.includes("nest")) ? "share" : "ask",
  };
}

/** One line for an MCP tool's text result; "" when there is no offer. */
export function inviteOfferLine(offer: InviteOffer | null | undefined): string {
  if (!offer || offer.needs_access.length === 0) return "";
  const emails = (ps: NamedPerson[]) => ps.map((p) => p.email).join(", ");
  const where = offer.nest_level === "write" ? "this document" : "this channel";
  const lines = [`Cannot ${offer.nest_level === "write" ? "edit" : "open"} ${where}: ${emails(offer.needs_access)}. Nothing was granted.`];
  const doc = offer.needs_access.filter((p) => p.can_add.includes("document"));
  if (doc.length) {
    lines.push(`To let ${emails(doc)} edit this document only, call context_grant with their email, target_type "document", target "${offer.node_id}", role "write".`);
  }
  const nest = offer.needs_access.filter((p) => p.can_add.includes("nest"));
  if (nest.length) {
    lines.push(`To add ${emails(nest)} to the nest, call context_share_nest with their email (permission "${offer.nest_level}").`);
  }
  const ask = offer.needs_access.filter((p) => p.can_add.length === 0);
  if (ask.length) {
    lines.push(
      `You cannot share for ${emails(ask)}; to ask an owner, call context_request_access with \`invite\` set to their email` +
        (ask.some((p) => p.in_nest) ? ` (and \`id\` "${offer.node_id}" for someone already in the nest, to ask that they may edit it).` : "."),
    );
  }
  return lines.join(" ");
}
