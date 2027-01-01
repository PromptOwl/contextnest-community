/**
 * Channel membership (team chat harness C2, PO-1197): private channels, and
 * the member list of a public one — on the node's existing shares.
 *
 * A PRIVATE channel is an ordinary channel node carrying the `#private` tag;
 * its member list is the node's `grants` rows (document shares, role read),
 * so nothing is stored anywhere new. While the tag is on, the access guard
 * admits members only: non-members get the same 404 as for a channel that
 * doesn't exist, and no listing, search, feed, mention, card or promote
 * names it (containers.ts, access-guard.ts). A PUBLIC channel's member list
 * is informational — who joined — and restricts nothing.
 *
 * WHO:
 *   create private   a nest writer (as any channel), who becomes its first member;
 *   invite           a nest writer, or any member of the channel (a read
 *                    collaborator included) — so a team can grow its own room;
 *   join             anyone added to the nest, on a PUBLIC channel only (a
 *                    private one is 404 to them);
 *   leave            any member; the last member of a private channel can't
 *                    (409: archive it instead), or it would be nobody's;
 *   make public /    the nest's owner or an admin who can read the channel
 *   private          (so, on a private one, a member). Making a public
 *                    channel private puts the caller on its list, next to
 *                    whoever had joined.
 */
import { config, isEmailish } from "../config.js";
import { billingConfirmed } from "../auth/seats.js";
import { resolveNestAccess } from "../shared/access.js";
import { canCreateInNest } from "../governance/stewardship-service.js";
import { normalizeTag } from "../governance/tag-index-service.js";
import { addedToNest, listNestPeople } from "../nests/people-service.js";
import { updateNode } from "../nodes/service.js";
import { CodedError, ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../shared/errors.js";
import { insertNotification } from "../notify/inbox.js";
import { chatNestForContainer, joinedNotice, nestNotice, syncContainerNest } from "./chat-nests.js";
import { getReadableChannel, isNestMember, type ChannelView } from "../channels/channel-service.js";
import { tagsOf } from "../channels/channel-node.js";
import { emitChatEvent } from "./events.js";
import {
  addAgentMember,
  addPersonMember,
  assertRoom,
  isContainerMember,
  isPrivateContainer,
  listPeople,
  memberViews,
  PRIVATE_TAG,
  removePersonMember,
  resolveMemberSpecs,
  type MemberView,
} from "./containers.js";

interface Caller {
  nestId: string;
  userId: string;
  userEmail: string;
  crossNest?: boolean;
}

export interface ChannelMembers {
  channel: string;
  private: boolean;
  members: MemberView[];
  /** Public channels: the nest's people who can read and post here without
   *  having joined. Empty for a private channel (its members are all). */
  audience: { email: string; name: string }[];
}

/** On create: the creator joins their channel (a read share on the node). The
 *  #private tag itself is written with the node (channel-service). */
export async function recordChannelCreator(nestId: string, nodeId: string, creator: { userId: string; userEmail: string }): Promise<void> {
  // Creating your own nest never asks, and its plan check already ran: an ask
  // here would refuse a channel that is already made (PO-1868).
  await billingConfirmed.run(true, () => addPersonMember(nestId, nodeId, { email: creator.userEmail, userId: creator.userId }, creator.userEmail));
}

async function isNestAdmin(nestId: string, userId: string): Promise<boolean> {
  if (config.AUTH_MODE === "open") return true;
  const p = (await resolveNestAccess(nestId, userId)).permission;
  return p === "owner" || p === "admin";
}

/** People added to the nest only: a share on the channel node (which reads
 *  its threads through the node routes) does not read who joined. */
async function nestMember(caller: Caller): Promise<void> {
  if (!(await isNestMember(caller.nestId, caller.userId))) throw new NotFoundError("Channel not found");
}

export async function listChannelMembers(caller: Caller, rawName: unknown): Promise<ChannelMembers> {
  await nestMember(caller);
  const { node } = await getReadableChannel(caller, rawName);
  const [priv, members] = await Promise.all([isPrivateContainer(caller.nestId, node.id), memberViews(caller.nestId, node.id, node)]);
  const joined = new Set(members.map((m) => (m.kind === "person" ? m.email.toLowerCase() : "")));
  // A document share ("grant") or a steward with no account does not reach the channel.
  const audience = priv
    ? []
    : (await listNestPeople(caller.nestId))
        .filter((p) => addedToNest(p) && p.userId && !joined.has(p.email.toLowerCase()))
        .map((p) => ({ email: p.email, name: p.name?.trim() || p.email }));
  return { channel: node.id, private: priv, members, audience };
}

/** Invite a person added to the nest (or a known agent): a writer, or a member of the channel. */
export async function inviteChannelMember(
  caller: Caller,
  rawName: unknown,
  member: unknown,
  opts: { confirmNest?: unknown } = {},
): Promise<ChannelMembers> {
  await nestMember(caller);
  const { node, view } = await getReadableChannel(caller, rawName);
  const mayInvite = (await isContainerMember(caller.nestId, node.id, caller.userId)) || (await canCreateInNest(caller.nestId, caller.userEmail));
  if (!mayInvite) throw new ForbiddenError("Inviting to a channel is for its members and the nest's writers.");
  if (typeof member !== "string" || !member.trim()) throw new ValidationError("member is required — a name, an email or an @handle.");
  await offerAddToNest(caller, node.id, member);
  const { people, agents } = await resolveMemberSpecs(caller.nestId, [member], { userId: caller.userId, email: caller.userEmail });
  if (await isPrivateContainer(caller.nestId, node.id)) await assertRoom(caller.nestId, node.id);
  // PO-1555 EX-3: a channel that keeps its own nest. A person added reads all
  // of it, its past included; that is said before they are added.
  const own = view.nest;
  if (own && people.length && opts.confirmNest !== true) {
    throw new CodedError(409, nestNotice(view.name, own.name), "nest_notice", { nest: own });
  }
  if (own && agents.length) {
    throw new ForbiddenError(`#${view.name} keeps its own nest, which agents do not join. Add people only.`);
  }
  const me = caller.userEmail.toLowerCase();
  let added: string | null = null;
  const newPeople: string[] = [];
  for (const p of people) {
    if (await addPersonMember(caller.nestId, node.id, p, me)) {
      added = p.email;
      newPeople.push(p.email);
    }
  }
  for (const h of agents) if (await addAgentMember(caller.nestId, node.id, h, me)) added = `@${h}`;
  if (added) emitChatEvent(caller.nestId, { type: "membership.changed", conversation: node.id, action: "added", member: added, by: me });
  if (own && newPeople.length) {
    await syncContainerNest(caller.nestId, node.id);
    for (const email of newPeople) {
      await insertNotification({ nestId: caller.nestId, userEmail: email, kind: "channel_nest", subjectId: node.id, message: joinedNotice(view.name, own.name) }).catch(
        (err) => console.warn("[chat-nests] joined notice not sent", err?.message ?? err),
      );
    }
  }
  return listChannelMembers(caller, node.id);
}

/**
 * PO-1853 EX-9 (F-2): an address that is not on the nest is not a dead end.
 * The answer is 409 `not_in_nest` carrying the same offer an @mention gets
 * (mentions/invite-offer.ts): who may add them, and at what level. The one
 * add-to-the-nest step is the ordinary nest share (POST /collaborators, MCP
 * context_share_nest); the client then invites them here again. Nothing is
 * added by this answer.
 */
async function offerAddToNest(caller: Caller, channelId: string, member: string): Promise<void> {
  const spec = member.trim().replace(/^@/, "");
  if (!isEmailish(spec)) return;
  const { mentionInviteOffer, inviteOfferLine } = await import("../mentions/invite-offer.js");
  const offer = await mentionInviteOffer({ nestId: caller.nestId, nodeId: channelId, names: [spec], actorEmail: caller.userEmail, actorUserId: caller.userId });
  const person = offer?.needs_access.find((p) => !p.in_nest);
  if (!offer || !person) return;
  throw new CodedError(409, `${person.email} isn't in this nest yet. ${inviteOfferLine(offer)}`, "not_in_nest", { ...offer });
}

/**
 * Remove a person from a channel (PO-1555 EX-2): the nest's owner or an
 * admin who can read the channel (the make-private rule). A channel that
 * keeps its own nest drops them from it at once.
 */
export async function removeChannelMember(caller: Caller, rawName: unknown, member: unknown): Promise<ChannelMembers> {
  await nestMember(caller);
  const { node } = await getReadableChannel(caller, rawName);
  if (!(await isNestAdmin(caller.nestId, caller.userId))) throw new ForbiddenError("Only the nest's owner or an admin can remove someone from a channel.");
  if (typeof member !== "string" || !member.trim()) throw new ValidationError("member is required — a name or an email.");
  const spec = member.trim().replace(/^@/, "").toLowerCase();
  const people = await listPeople(caller.nestId, node.id);
  const hits = people.filter((p) => p.email.toLowerCase() === spec || (p.name ?? "").trim().toLowerCase() === spec);
  if (!hits.length) throw new NotFoundError("That person is not a member of this channel.");
  if (hits.length > 1) throw new ValidationError("More than one member has that name. Use their email.");
  const target = hits[0];
  if (target.user_id === caller.userId) throw new ValidationError("To remove yourself, leave the channel.");
  await removePersonMember(caller.nestId, node.id, target.user_id);
  await syncContainerNest(caller.nestId, node.id);
  const me = caller.userEmail.toLowerCase();
  emitChatEvent(caller.nestId, { type: "membership.changed", conversation: node.id, action: "removed", member: target.email, by: me });
  return listChannelMembers(caller, node.id);
}

/** Join a public channel (a private one is not found to a non-member). */
export async function joinChannel(caller: Caller, rawName: unknown): Promise<{ channel: ChannelView }> {
  await nestMember(caller);
  const { node } = await getReadableChannel(caller, rawName);
  const me = caller.userEmail.toLowerCase();
  if (await addPersonMember(caller.nestId, node.id, { email: me, userId: caller.userId }, me)) {
    emitChatEvent(caller.nestId, { type: "membership.changed", conversation: node.id, action: "added", member: me, by: me });
  }
  return { channel: (await getReadableChannel(caller, node.id)).view };
}

export async function leaveChannel(caller: Caller, rawName: unknown): Promise<{ left: true; channel: string }> {
  await nestMember(caller);
  const { node } = await getReadableChannel(caller, rawName);
  const me = caller.userEmail.toLowerCase();
  if (await isPrivateContainer(caller.nestId, node.id)) {
    const people = await listPeople(caller.nestId, node.id);
    if (people.length <= 1 && people.some((m) => m.user_id === caller.userId)) {
      throw new ConflictError("You are the last member of this private channel. Invite someone first, or archive it.");
    }
  }
  await removePersonMember(caller.nestId, node.id, caller.userId);
  await syncContainerNest(caller.nestId, node.id);
  // Cold start story 4 (PO-1552): leaving a channel ends your Approve always there.
  await (await import("../channels/approve-always.js")).endWhereGone(caller.nestId, caller.userId).catch(() => {});
  emitChatEvent(caller.nestId, { type: "membership.changed", conversation: node.id, action: "left", member: me, by: me });
  return { left: true, channel: node.id };
}

/** Make a channel private (members only) or public again. Owner/admin who can read it. */
export async function setChannelPrivate(caller: Caller, rawName: unknown, priv: unknown): Promise<{ channel: ChannelView }> {
  if (typeof priv !== "boolean") throw new ValidationError("private must be a boolean");
  await nestMember(caller);
  const { node } = await getReadableChannel(caller, rawName);
  if (!(await isNestAdmin(caller.nestId, caller.userId))) throw new ForbiddenError("Only the nest's owner or an admin can make a channel private or public.");
  const me = caller.userEmail.toLowerCase();
  const was = await isPrivateContainer(caller.nestId, node.id);
  if (priv && !was) {
    // The caller joins first, so the channel is never nobody's; then the tag.
    await addPersonMember(caller.nestId, node.id, { email: me, userId: caller.userId }, me);
    await updateNode(caller.nestId, node.id, { tags: [...tagsOf(node), `#${PRIVATE_TAG}`], changeNote: "Made the channel private" }, me, { chatMembership: true });
    emitChatEvent(caller.nestId, { type: "membership.changed", conversation: node.id, action: "private", member: null, by: me });
  } else if (!priv && was) {
    // PO-1555: a channel that keeps its own nest stays private, or anyone could join and read the nest.
    if (await chatNestForContainer(caller.nestId, node.id)) {
      throw new ConflictError("This channel keeps its own nest, so it stays private. Its readers are its members.");
    }
    // Members stay listed (as on a public channel); the tag that gated reads goes.
    await updateNode(caller.nestId, node.id, { tags: tagsOf(node).filter((t) => normalizeTag(t) !== PRIVATE_TAG), changeNote: "Made the channel public" }, me, { chatMembership: true });
    emitChatEvent(caller.nestId, { type: "membership.changed", conversation: node.id, action: "public", member: null, by: me });
  }
  return { channel: (await getReadableChannel(caller, node.id)).view };
}
