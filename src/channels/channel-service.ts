/**
 * Channels — agent team stream (PO-1179; reworked for PO-1189 / PO-1190).
 * Experimental, behind EXPERIMENTAL_AGENT_STREAM.
 *
 * A channel is an ORDINARY node: `nodes/channels/<name>`, engine type
 * `document`, tagged `#channel`, its body the channel's purpose. Nothing about
 * it is new to the engine, so `ctx` and `context_list` see it like any other
 * node (AC-CH-08). The engine's NODE_TYPES has no `channel`, so the type
 * reported here (`type: "channel"`) is this edition's view of it; when the
 * engine grows the type, `isChannelDoc` (channel-node.ts) is the one place
 * that changes.
 *
 * Its messages are that node's comment threads (src/annotations): a top-level
 * post is a thread, a reply is a comment in it. Posting goes through the
 * comment routes and MCP `context_comment` that already exist, with their
 * @mention fan-out (AC-CH-05). Messages live in this server's database, not
 * in nest files; promote (stream/promote.ts) is the bridge into governed
 * nodes. This module is the read side (list, timeline, one thread, what is
 * new since) and the access rules.
 *
 * WHO MAY DO WHAT (owner decision 2026-11-09; one rule, `channelAccess`):
 *
 *   read   people added to the nest who can open the node (`canOpenNode`),
 *          plus a share on the channel node itself through the node's own
 *          thread routes. Never someone who reaches the nest only because it
 *          is public or org-visible: the access guard refuses them every
 *          channel node, approved or not (AC-AX-10).
 *   post   (open a thread, reply, resolve, reopen) the same people added to
 *          the nest: owner, admin, any collaborator including read-only, a
 *          steward, a member through a team share. Never the public, never
 *          someone whose only way in is a share, and not into an archived
 *          channel or nest. A read-only API key is stopped earlier, by the
 *          capability gate.
 *   manage (create, archive, restore; promote a thread) the nest's writers,
 *          as before.
 *
 * Every read resolves the channel through `getReadableChannel`, which answers
 * NotFound for "no such channel" and "can't read it" alike, so nothing here is
 * an existence oracle.
 */
import { hootieAnswersInChannels } from "../agents/hootie-in-channels.js";
import type { ContextNode } from "@promptowl/contextnest-engine";
import { getDb } from "../db/client.js";
import { nowMsExpr } from "../db/sql.js";
import { engineCache } from "../nodes/engine.js";
import { createNode, deleteNode, updateNode } from "../nodes/service.js";
import { filterAccessible } from "../governance/access-guard.js";
import { canOpenNode } from "../governance/mention-notify.js";
import { canCreateInNest, canUserEdit } from "../governance/stewardship-service.js";
import { normalizeTag } from "../governance/tag-index-service.js";
import { isChatMember, resolveNestAccess } from "../shared/access.js";
import { deserializeClient, type ClientMetadata } from "../shared/client-metadata.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../shared/errors.js";
import { config } from "../config.js";
import { isMetaFile } from "../nodes/meta-files.js";
import type { ActorLabel } from "./actor-label.js";
import { cardsText, resolveMessageCards, type ArtifactCard } from "../stream/artifact-cards.js";
import { promotedFromThreads, type PromotedRef } from "../stream/promote.js";
import { knowledgeCounts } from "../memory/knowledge.js";
import { relatedNodesForThreads, relatedNodesText, type RelatedNode } from "../memory/links.js";
import { watchedChannels } from "../memory/watcher.js";
import { recommendationCountsForChannels } from "../hire/recommend.js";
import {
  ARCHIVED_TAG,
  CHANNEL_FOLDER,
  CHANNEL_NAME_RE,
  CHANNEL_TAG,
  channelNameOf,
  hasTag,
  isChannelDoc,
  isChannelId,
  isChannelNode,
  readChannelDoc,
  tagsOf,
} from "./channel-node.js";
import { bodyMentions, displayNames, knownAgents, namedActor, type KnownAgent, type MentionRef } from "./message-meta.js";
import { messageExtras, type MessageExtras } from "./message-extras.js";
import { broadcastRefusal } from "./broadcast.js";
// Team chat harness C2 (PO-1197): private channels, conversations, live events.
import { emitChatEvent } from "../chat/events.js";
import { isConversationId, isPrivateChannel, isContainerMember, memberContainers, privateContainerIds, PRIVATE_TAG } from "../chat/containers.js";
import { conversationPostRefusal } from "../chat/conversations.js";
import { recordChannelCreator } from "../chat/members.js";
// Cold start in channels (PO-1549): the nest agent's first message.
import { openerForReader, openerText, postOpener, type OpenerMark, type OpenerView } from "./opener.js";
import { applyDefaultWatch, watchActive } from "../memory/watcher.js";
import { dbTimeMs } from "../shared/db-time.js";
import { LONGEST_TURN_MS } from "../hootie/turn.js";
import { settledAtExpr } from "../agents/thread-answer.js";
import {
  assertMayCreateChannelNest,
  chatNestForContainer,
  chatNestsOfParent,
  createChannelNest,
  syncChatNest,
  syncContainerNest,
} from "../chat/chat-nests.js";
import type { ConfirmCard } from "../hootie/cards.js";

export { ARCHIVED_TAG, CHANNEL_FOLDER, CHANNEL_TAG, isChannelDoc, isChannelId, isChannelNode } from "./channel-node.js";

/** The body of a channel made without a purpose: a line that says what the
 *  node is, so it reads sensibly in ctx / context_get. Not a purpose. */
const standInBody = (name: string) => `Channel #${name}.`;
/** The channel's purpose: its body, unless that is only the stand-in line. A
 *  private channel is never named with "#" (PO-1639), and nobody wrote this. */
function purposeOf(name: string, body: unknown): string {
  const text = String(body ?? "").trim();
  return text === standInBody(name) ? "" : text;
}

/** The longest purpose a channel keeps (its node body). */
export const MAX_PURPOSE_LENGTH = 4000;
export const DEFAULT_TIMELINE_LIMIT = 50;
export const MAX_TIMELINE_LIMIT = 200;
const MAX_TIMELINE_OFFSET = 10_000;
/** Placeholders per `IN (…)` list; longer id lists are queried in chunks. */
const IN_CHUNK = 200;

function chunks<T>(xs: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += IN_CHUNK) out.push(xs.slice(i, i + IN_CHUNK));
  return out;
}
const marks = (xs: unknown[]) => xs.map(() => "?").join(", ");

// ─── Names and ids ──────────────────────────────────────────────────────

/**
 * A channel as typed — "ops", "#Ops", "channels/ops" or its node id
 * "nodes/channels/ops" — → its slug, or a ValidationError. One spelling rule
 * for reading and for posting (AC-AX-03).
 */
/** Names that are routes under /channels, not channels (PO-1196). */
const RESERVED_CHANNEL_NAMES = new Set(["search"]);

export function parseChannelName(raw: unknown): string {
  if (typeof raw !== "string") throw new ValidationError("name is required — the channel's name, e.g. \"ops\".");
  const name = raw
    .trim()
    .replace(/^(nodes\/)?channels\//i, "")
    .replace(/^#/, "")
    .toLowerCase();
  if (!CHANNEL_NAME_RE.test(name)) {
    throw new ValidationError(
      "A channel name is 1–63 characters: lowercase letters, digits and dashes, starting with a letter or digit.",
    );
  }
  // `nodes/channels/agents.md` is an AGENTS.md as far as the vault is
  // concerned (likewise INDEX, CONTEXT, CLAUDE, README…): the engine
  // regenerates those files and discovery hides them, so such a channel would
  // vanish from every listing and be overwritten.
  if (isMetaFile(name)) {
    throw new ValidationError(`"${name}" is reserved for a file the vault generates; pick another channel name.`);
  }
  if (RESERVED_CHANNEL_NAMES.has(name)) {
    throw new ValidationError(`"${name}" is reserved; pick another channel name.`);
  }
  return name;
}

export function channelIdFor(name: string): string {
  return `nodes/${CHANNEL_FOLDER}/${name}`;
}

// ─── Access ─────────────────────────────────────────────────────────────

export interface Caller {
  nestId: string;
  userId: string;
  userEmail: string;
  /** May artifact cards resolve links into other nests? (S3: false for a
   *  nest-scoped key, true for a session or an unscoped key.) */
  crossNest?: boolean;
}

export type PostRefusal = { status: 400 | 403 | 409 | 429; error: string };

const NOT_A_MEMBER =
  "Posting in a channel is for people added to this nest. Ask the nest's owner to add you as a collaborator.";
const CHANNEL_ARCHIVED: PostRefusal = { status: 409, error: "This channel is archived. Restore it to post again." };

/**
 * A person added to the nest — owner, admin, a collaborator at any level, a
 * steward, or a member through a team share. Someone who reaches the nest
 * only through its visibility (public, org) or only through a document share
 * is not.
 */
const isMember = isChatMember;

/** Is this caller a person added to the nest? (Open mode: everyone is.) */
export async function isNestMember(nestId: string, userId: string): Promise<boolean> {
  return config.AUTH_MODE === "open" || isMember(await resolveNestAccess(nestId, userId));
}

/** Why this caller may not post in ANY channel of the nest, or null: the nest
 *  is archived, or they are not a person added to it. */
async function nestPostRefusal(nestId: string, userId: string): Promise<PostRefusal | null> {
  if (config.AUTH_MODE === "open") return null;
  const access = await resolveNestAccess(nestId, userId);
  if (access.archived) return { status: 403, error: "This nest is archived, so it is read-only." };
  return isMember(access) ? null : { status: 403, error: NOT_A_MEMBER };
}

/**
 * The one access answer for a channel node: can this caller read it, and if
 * they may not post, why. `post: null` means they may.
 */
export async function channelAccess(
  caller: { nestId: string; userId: string; userEmail: string },
  node: ContextNode,
): Promise<{ read: boolean; post: PostRefusal | null }> {
  const read = await canOpenNode(caller.nestId, node.id, caller.userId, caller.userEmail);
  if (hasTag(node, ARCHIVED_TAG)) return { read, post: CHANNEL_ARCHIVED };
  const refusal = await nestPostRefusal(caller.nestId, caller.userId);
  return { read, post: refusal ?? (read ? null : { status: 403, error: NOT_A_MEMBER }) };
}

/**
 * Why this caller may NOT post (open a thread, reply, resolve, reopen) on
 * this node, or null when they may — or when the node is not a channel at
 * all, which leaves ordinary documents on their read-tier commenting rule.
 * Enforced whatever the switch says: it only ever narrows who may comment.
 * Shared by every path a message can arrive on (the thread routes, the older
 * flat /comments store, MCP, promote).
 */
export async function channelPostRefusal(
  nestId: string,
  nodeId: string,
  userId: string,
  userEmail: string,
  /** The message about to be written: an `@channel` / `@here` in it is
   *  refused here, before anything is stored, when the nest is too big to
   *  broadcast to (PO-1196, channels/broadcast.ts). */
  body?: string,
): Promise<PostRefusal | null> {
  // A conversation (C2) is a container with its own member list.
  if (isConversationId(nodeId)) {
    const refusal = await conversationPostRefusal(nestId, nodeId, userId, userEmail);
    if (refusal) return refusal;
  } else {
    if (!isChannelId(nodeId)) return null;
    const node = await readChannelDoc(nestId, nodeId);
    if (!node) {
      // Unreadable, but known to be a channel: closed, not open (channel-node.ts).
      return (await isChannelNode(nestId, nodeId)) ? { status: 409, error: "This channel can't be read right now." } : null;
    }
    if (!isChannelDoc(node)) return null;
    const refusal = (await channelAccess({ nestId, userId, userEmail }, node)).post;
    if (refusal) return refusal;
  }
  if (typeof body === "string") {
    const broadcast = await broadcastRefusal(nestId, nodeId, body, userId);
    if (broadcast) return { status: broadcast.status, error: broadcast.error };
  }
  return null;
}

// ─── Views ──────────────────────────────────────────────────────────────

export interface ChannelView {
  id: string;
  name: string;
  title: string;
  type: "channel";
  /** The node body. */
  purpose: string | null;
  archived: boolean;
  /** Top-level posts (threads). */
  post_count: number;
  /** When the newest post was opened. */
  last_post_at: string | null;
  /** When the newest message — post or reply — was written. */
  last_activity_at: string | null;
  /** Messages by other people since this caller last marked the channel
   *  read (`POST …/channels/:name/read`). Never a total. */
  unread: number;
  /** May this caller post here, and if not, the one line to show instead of
   *  a composer. */
  can_post: boolean;
  post_refusal: string | null;
  /** A private channel: readable by its member list only (C2, PO-1197). */
  private: boolean;
  /** This caller is on the channel's member list (joined, invited, or its
   *  creator). Always true for a readable private channel. */
  member: boolean;
  /** Nodes this channel produced that the caller can read (team chat C6):
   *  promoted, remembered, corrected, proposed. See GET …/knowledge. */
  knowledge_count: number;
  /** A metacognition agent watches this channel (team chat C6). */
  watched: boolean;
  /** Open agent recommendations that point at this channel (PO-1201), for a
   *  quiet badge. Only the list carries a count; a single read says 0. */
  recommendations_count: number;
  /** The channel's own nest (PO-1555), when it keeps one: what its members
   *  save lands there, and only they read it. Shown to readers only. */
  nest: { id: string; name: string } | null;
}

interface Stats {
  count: number;
  lastAt: string | null;
  lastActivityAt: string | null;
  unread: number;
}

/** Post counts, latest activity and this caller's unread, for many channels
 *  in ONE query (the channel list is what a visible tab re-reads). */
export async function channelStats(caller: Caller, nodeIds: string[]): Promise<Map<string, Stats>> {
  const out = new Map<string, Stats>();
  for (const ids of chunks(nodeIds)) {
    const rows = (await getDb().all(
      `SELECT t.node_id,
              CAST(COUNT(DISTINCT t.id) AS INTEGER) AS count,
              MAX(t.created_at) AS last_at,
              MAX(c.created_at) AS last_activity_at,
              CAST(SUM(CASE WHEN LOWER(c.author) <> ? AND c.deleted_at IS NULL AND (r.at IS NULL OR c.created_at > r.at) THEN 1 ELSE 0 END) AS INTEGER) AS unread
         FROM annotation_threads t
         JOIN annotation_comments c ON c.thread_id = t.id
         LEFT JOIN stream_marks r
           ON r.user_id = ? AND r.nest_id = t.nest_id AND r.kind = 'channel' AND r.ref = t.node_id AND r.subject = ''
        WHERE t.nest_id = ? AND t.node_id IN (${marks(ids)})
        GROUP BY t.node_id`,
      [caller.userEmail.toLowerCase(), caller.userId, caller.nestId, ...ids],
    )) as Array<{ node_id: string; count: number | string; last_at: string | null; last_activity_at: string | null; unread: number | string | null }>;
    for (const r of rows) {
      out.set(r.node_id, {
        count: Number(r.count),
        lastAt: r.last_at,
        lastActivityAt: r.last_activity_at,
        unread: Number(r.unread ?? 0),
      });
    }
  }
  return out;
}

function toView(
  node: ContextNode,
  stats: Stats | undefined,
  post: PostRefusal | null,
  flags: { private: boolean; member: boolean } = { private: false, member: false },
): ChannelView {
  const name = channelNameOf(node.id)!;
  return {
    id: node.id,
    name,
    title: String(node.frontmatter?.title ?? `#${name}`),
    type: "channel",
    purpose: purposeOf(name, node.body),
    archived: hasTag(node, ARCHIVED_TAG),
    post_count: stats?.count ?? 0,
    last_post_at: stats?.lastAt ?? null,
    last_activity_at: stats?.lastActivityAt ?? null,
    unread: stats?.unread ?? 0,
    can_post: !post,
    post_refusal: post?.error ?? null,
    private: flags.private,
    member: flags.member,
    knowledge_count: 0,
    watched: false,
    recommendations_count: 0,
    nest: null,
  };
}

/** The C2 membership flags for one channel, as this caller sees them. */
async function channelFlags(caller: Caller, nodeId: string): Promise<{ private: boolean; member: boolean }> {
  const [priv, member] = await Promise.all([isPrivateChannel(caller.nestId, nodeId), isContainerMember(caller.nestId, nodeId, caller.userId)]);
  return { private: priv, member };
}

/** Fill the memory-snowball fields of channel views (team chat C6, PO-1199). */
async function withKnowledge(caller: Caller, views: ChannelView[]): Promise<ChannelView[]> {
  if (views.length === 0) return views;
  const [counts, watched] = await Promise.all([
    knowledgeCounts(caller, views.map((v) => v.id)).catch(() => new Map<string, number>()),
    watchedChannels(caller.nestId).catch(() => new Set<string>()),
  ]);
  for (const v of views) {
    v.knowledge_count = counts.get(v.id) ?? 0;
    v.watched = watched.has(v.name);
  }
  return views;
}

/** The channel by name, if it exists and the caller may read it; NotFound
 *  otherwise (same answer for both, so no existence oracle). */
export async function getReadableChannel(
  caller: Caller,
  rawName: unknown,
): Promise<{ node: ContextNode; view: ChannelView }> {
  let name: string;
  try {
    name = parseChannelName(rawName);
  } catch {
    throw new NotFoundError("Channel not found");
  }
  const node = await readChannelDoc(caller.nestId, channelIdFor(name));
  if (!node || !isChannelDoc(node)) throw new NotFoundError("Channel not found");
  const access = await channelAccess(caller, node);
  if (!access.read) throw new NotFoundError("Channel not found");
  const stats = await channelStats(caller, [node.id]);
  const [view] = await withKnowledge(caller, [toView(node, stats.get(node.id), access.post, await channelFlags(caller, node.id))]);
  // The channel's own nest (PO-1555). A member opening it finishes a sync that failed earlier.
  const own = await chatNestForContainer(caller.nestId, node.id).catch(() => null);
  if (own) {
    if (own.sync_pending) await syncChatNest(own);
    const n = (await getDb().get("SELECT name FROM nests WHERE id = ?", [own.nest_id])) as { name: string } | undefined;
    view.nest = { id: own.nest_id, name: n?.name ?? "" };
  }
  return { node, view };
}

// ─── List / create / archive / mark read ────────────────────────────────

export interface ChannelList {
  channels: ChannelView[];
  /** The name of the not-archived channel with the newest message, or null:
   *  where a person landing on the page should start. */
  most_recent: string | null;
  /** May this caller create, archive and restore channels (a nest writer)? */
  can_manage: boolean;
}

export async function listChannels(
  caller: Caller,
  opts: { includeArchived?: boolean; recommendations?: boolean } = {},
): Promise<ChannelList> {
  const { storage } = await engineCache.get(caller.nestId);
  const docs = (await storage.discoverDocuments()).filter(isChannelDoc);
  // Narrows a share grantee to their grants, and drops every channel for a
  // caller who reaches the nest only through its visibility.
  const readable = await filterAccessible(caller.nestId, caller.userId, caller.userEmail, docs);
  const stats = await channelStats(caller, readable.map((d) => d.id));
  // The posting rule is the same for every channel but its archived tag, so
  // the nest-level half is resolved once.
  const refusal = await nestPostRefusal(caller.nestId, caller.userId);
  // Private channels and the caller's memberships, two queries for the list (C2).
  const [priv, mine, owns] = await Promise.all([
    privateContainerIds(caller.nestId),
    memberContainers(caller.nestId, caller.userId),
    chatNestsOfParent(caller.nestId).catch(() => new Map<string, { id: string; name: string }>()),
  ]);
  const all = await withKnowledge(
    caller,
    readable.map((d) => ({
      ...toView(d, stats.get(d.id), hasTag(d, ARCHIVED_TAG) ? CHANNEL_ARCHIVED : refusal, { private: priv.has(d.id), member: mine.has(d.id) }),
      // Only a channel this caller reads is in the list, so naming its nest tells them nothing new.
      nest: owns.get(d.id) ?? null,
    })),
  );
  const live = all.filter((c) => !c.archived);
  // The recommendations badge (PO-1201): rule-based, over the channels this
  // caller can read; never fails the list.
  // `recommendations: false` is for the recommendations read itself, which
  // computes them once over this list rather than twice.
  if (opts.recommendations !== false && live.length > 0) {
    try {
      const counts = await recommendationCountsForChannels(caller, live.map((c) => ({ id: c.id, name: c.name })));
      for (const c of live) c.recommendations_count = counts.get(c.name) ?? 0;
    } catch (err) {
      console.error("[channels] recommendations badge", caller.nestId, err);
    }
  }
  const most = live
    .filter((c) => c.last_activity_at)
    .sort((a, b) => (a.last_activity_at! < b.last_activity_at! ? 1 : -1))[0];
  return {
    channels: (opts.includeArchived ? all : live).sort((a, b) => a.name.localeCompare(b.name)),
    most_recent: most?.name ?? null,
    can_manage: await canCreateInNest(caller.nestId, caller.userEmail),
  };
}

export async function createChannel(
  caller: Caller & { client?: ClientMetadata },
  input: { name: unknown; purpose?: unknown; private?: unknown; own_nest?: unknown },
  /** `opener: false`: no first message from the nest agent (a recipe seeds its own). */
  opts: { opener?: boolean } = {},
): Promise<{ channel: ChannelView }> {
  const name = parseChannelName(input.name);
  if (input.own_nest !== undefined && input.own_nest !== null && typeof input.own_nest !== "boolean") {
    throw new ValidationError("own_nest must be a boolean");
  }
  // PO-1555: a channel with its own nest is always private.
  const ownNest = input.own_nest === true;
  if (ownNest && input.private === false) throw new ValidationError("A channel with its own nest is private: drop private: false.");
  if (input.purpose !== undefined && input.purpose !== null && typeof input.purpose !== "string") {
    throw new ValidationError("purpose must be a string");
  }
  if (input.private !== undefined && input.private !== null && typeof input.private !== "boolean") {
    throw new ValidationError("private must be a boolean");
  }
  const purpose = String(input.purpose ?? "").trim();
  if (purpose.length > MAX_PURPOSE_LENGTH) {
    throw new ValidationError(`purpose is at most ${MAX_PURPOSE_LENGTH} characters`);
  }
  // Same rule as creating any document (REST middleware + MCP context_create).
  if (!(await canCreateInNest(caller.nestId, caller.userEmail))) {
    throw new ForbiddenError("Creating a channel needs write access to this nest.");
  }
  const id = channelIdFor(name);
  if (await readChannelDoc(caller.nestId, id)) {
    throw new ConflictError(`A channel or document already exists at ${id}.`);
  }
  // A channel that is gone can leave its own nest behind, still linked to
  // this id. A new channel under the same name would inherit that nest and
  // its creator would read what the old members saved (PO-1555 review R3).
  if (await chatNestForContainer(caller.nestId, id)) {
    throw new ConflictError(
      `#${name} was a private channel and its nest still exists. Pick another name, or ask a server admin to delete that nest first.`,
    );
  }
  // Every refusal the nest could meet comes before the channel exists (EX-11).
  if (ownNest) await assertMayCreateChannelNest(caller.nestId, caller.userId);
  const isPrivate = input.private === true || ownNest;
  await createNode(
    caller.nestId,
    {
      id,
      title: `#${name}`,
      // The body is the purpose; without one, a line that says what the node
      // is, so it reads sensibly in ctx / context_get.
      content: purpose || standInBody(name),
      type: "document",
      // A private channel (C2) carries #private: its shares are its members.
      tags: [`#${CHANNEL_TAG}`, ...(isPrivate ? [`#${PRIVATE_TAG}`] : [])],
      ...(caller.client ? { client: caller.client } : {}),
    },
    caller.userEmail,
  );
  // A nest that fails late (a limit race, a DB error) takes the channel with it (EX-11).
  if (ownNest) {
    try {
      await createChannelNest(caller.nestId, id, name, caller);
    } catch (err) {
      await deleteNode(caller.nestId, id, caller.userEmail).catch(() => {});
      throw err;
    }
  }
  // The creator joins their channel (C2): a read share on the node. A private
  // one is theirs alone until they invite someone.
  await recordChannelCreator(caller.nestId, id, caller);
  if (ownNest) await syncContainerNest(caller.nestId, id);
  emitChatEvent(caller.nestId, { type: "channel.created", conversation: id, name, private: isPrivate });
  // Cold start (PO-1549): the nest agent's first message, once, at creation.
  // Best effort: the channel works whatever happens there.
  // Story 2 (PO-1550, decision D3 PROPOSED): on by default where the server admin allows it.
  await applyDefaultWatch(caller.nestId, id, name, isPrivate);
  if (config.CHANNEL_OPENER && opts.opener !== false) await postOpener(caller.nestId, id, name, purpose);
  return { channel: (await getReadableChannel(caller, name)).view };
}

/** Archive (`archived: true`) or restore (`false`) a channel. Writers only. */
export async function setChannelArchived(
  caller: Caller & { client?: ClientMetadata },
  rawName: unknown,
  archived: boolean,
): Promise<{ channel: ChannelView }> {
  const { node, view } = await getReadableChannel(caller, rawName);
  if (config.AUTH_MODE !== "open" && !(await canUserEdit(caller.nestId, node.id, caller.userEmail)).allowed) {
    throw new ForbiddenError("Archiving or restoring a channel needs write access to it.");
  }
  if (view.archived !== archived) {
    const kept = tagsOf(node).filter((t) => normalizeTag(t) !== ARCHIVED_TAG);
    await updateNode(
      caller.nestId,
      node.id,
      {
        tags: archived ? [...kept, `#${ARCHIVED_TAG}`] : kept,
        changeNote: archived ? "Archived the channel" : "Restored the channel",
        ...(caller.client ? { client: caller.client } : {}),
      },
      caller.userEmail,
    );
    emitChatEvent(caller.nestId, { type: "channel.archived", conversation: node.id, name: view.name, archived });
  }
  return { channel: (await getReadableChannel(caller, view.name)).view };
}

/**
 * "I have read this channel" (PO-1189, AC-UX-05): the caller's own mark, as
 * of now. Their `unread` for it drops to 0 and counts up again from the next
 * message someone else writes. Anyone who can read the channel may.
 */
export async function markChannelRead(caller: Caller, rawName: unknown): Promise<{ channel: ChannelView }> {
  const { node, view } = await getReadableChannel(caller, rawName);
  const db = getDb();
  await db.run(
    `INSERT INTO stream_marks (user_id, nest_id, kind, ref, subject, at)
     VALUES (?, ?, 'channel', ?, '', ${nowMsExpr(db)})
     ON CONFLICT (user_id, nest_id, kind, ref, subject) DO UPDATE SET at = excluded.at`,
    [caller.userId, caller.nestId, node.id],
  );
  emitChatEvent(caller.nestId, { type: "read.marked", conversation: node.id }, { only: caller.userId });
  return { channel: (await getReadableChannel(caller, view.name)).view };
}

/**
 * The agent handles a composer can offer after "@" (PO-1189, AC-UX-07):
 * handles with a wake-up target plus declared agents seen in this nest's
 * channels. People added to the nest only; NotFound for anyone else.
 */
export async function listKnownAgents(caller: Caller): Promise<{ agents: KnownAgent[]; hootie: boolean }> {
  if (!(await isNestMember(caller.nestId, caller.userId))) throw new NotFoundError("Not found");
  // `hootie`: an @hootie in a channel gets an answer here (PO-1650), so the
  // @ list can offer it. Hootie is the nest's assistant, not a known agent:
  // it stays out of `agents` (C7, reserved handles). Nest agents only as far
  // as this caller may open their documents (PO-1655).
  return {
    agents: await knownAgents(caller.nestId, undefined, { userId: caller.userId, email: caller.userEmail }),
    hootie: hootieAnswersInChannels(),
  };
}

// ─── Timeline ───────────────────────────────────────────────────────────

export interface ChannelMessage {
  id: string;
  /** The login the message is attributed to (an email). */
  author: string;
  /** That person's display name (their email when they have none). */
  author_name: string;
  /** Who to show: `human` is the display name; `agent` is set, and `label`
   *  reads "<agent>, on behalf of <person>", only when the caller declared an
   *  agent (message-meta.ts). */
  actor: ActorLabel;
  body: string;
  created_at: string;
  /** The artifacts the message links, resolved for THIS reader (PO-1181):
   *  a card for what they can read, `{ link, resolved: false }` for the rest. */
  cards: ArtifactCard[];
  /** Every `@name` in the body, in order: a person, a known agent, everyone
   *  (`@channel` / `@here`), or nobody — so a client can style what landed
   *  and what didn't. */
  mentions: MentionRef[];
  /** Its files (PO-2017), opened at GET /nests/:id/chat/attachments/:fileId. */
  attachments: MessageExtras["attachments"];
  /** Reactions on it, as this reader sees them (PO-1196). */
  reactions: MessageExtras["reactions"];
  pinned: boolean;
  /** The READER saved it. */
  saved: boolean;
  /** The in-app permalink: `/nest/<id>/channels?channel=&thread=&message=`. */
  url: string;
  edited_at: string | null;
  /** A tombstone: the body is "", reactions, pins and saves are gone, the
   *  place in the thread is kept. */
  deleted: boolean;
  deleted_at: string | null;
  deleted_by: MessageExtras["deleted_by"];
  // ── The nest in the conversation (C7, PO-1198; src/agents) ──
  /** True when the body is text a model wrote (a Hootie answer or a proposal
   *  card): render it with the untrusted-text renderer (links as plain text,
   *  chips only for `citations`). Never set on a person's message. */
  model_answer?: true;
  /** The login Hootie answered FOR (the asker); only with `model_answer`. */
  asked_by?: string;
  /** The nodes the server verified the answer cites; only with `model_answer`. */
  citations?: Array<{ id: string; title: string }>;
  /** The answer is still being written (PO-1661); only with `model_answer`. */
  streaming?: true;
  /** What shaped a Hootie answer (PO-1657): the asker's turn record. Only with `model_answer`. */
  shaped?: Record<string, unknown>;
  /** A proposal card from before the one confirm card (a review-queue
   *  draft); kept so old threads read back as they were. */
  proposal?: Record<string, unknown>;
  /** The changes this answer proposed (confirm.ts): open until the asker
   *  confirms or cancels them, or they expire. `card` only for the asker,
   *  while open — nobody else sees what it would change. */
  confirm?: { open: boolean; count: number; card: ConfirmCard | null };
  /** The outcome of a proposal (approved / rejected), posted by the decider. */
  proposal_outcome?: Record<string, unknown>;
  /** A handoff: this message hands the thread to a person or an agent. */
  handoff?: Record<string, unknown>;
  /** An accept / done on a handoff, posted by whoever took it. */
  handoff_update?: Record<string, unknown>;
  // ── Cold start in channels (PO-1549) ──
  /** Written by the nest agent (server-set; never a person's message). */
  nest_agent?: true;
  /** The channel's first message, as THIS reader may see it. */
  opener?: OpenerView;
  // ── Agents room (PO-1655; src/agents/runs.ts) ──
  /** The agent run's steps: each tool it called, as the server's status line. */
  steps?: Array<{ tool: string; text: string; node?: { id: string; title: string }; at: string }>;
  /** The run behind the message: its id and how it ended. */
  run?: Record<string, unknown>;
  /** Agents this message tagged that the back-and-forth limit held back. */
  wake_paused?: string[];
}

/** The C7 marks a message's stored attribution carries, as the timeline shows
 *  them. Only the server writes these keys (message-meta callerSafeClient). */
export function conversationMarks(client: Record<string, unknown> | undefined, createdAt?: string): Partial<ChannelMessage> {
  if (!client) return {};
  const out: Partial<ChannelMessage> = {};
  if (client.model_answer === true) {
    out.model_answer = true;
    if (typeof client.for === "string") out.asked_by = client.for;
    out.citations = Array.isArray(client.citations)
      ? client.citations.filter((c): c is { id: string; title: string } => !!c && typeof c === "object" && typeof (c as any).id === "string")
      : [];
    // Derived, not only stored (PO-1703): the mark is cleared when the turn
    // settles, so one left on a message older than any turn can run is from
    // a process that died mid-answer.
    if (client.streaming === true && Date.now() - dbTimeMs(createdAt) <= LONGEST_TURN_MS) out.streaming = true;
    if (client.shaped && typeof client.shaped === "object" && !Array.isArray(client.shaped)) out.shaped = client.shaped as Record<string, unknown>;
  }
  for (const key of ["proposal", "proposal_outcome", "handoff", "handoff_update", "run"] as const) {
    const v = client[key];
    if (v && typeof v === "object" && !Array.isArray(v)) out[key] = v as Record<string, unknown>;
  }
  if (client.nest_agent === true) out.nest_agent = true;
  if (Array.isArray(client.steps)) {
    out.steps = client.steps
      .filter((s): s is Record<string, unknown> => !!s && typeof s === "object" && typeof (s as any).tool === "string")
      .slice(-40)
      .map((s) => ({
        tool: String(s.tool),
        text: String(s.text ?? ""),
        ...(s.node && typeof (s.node as any).id === "string" ? { node: { id: String((s.node as any).id), title: String((s.node as any).title ?? "") } } : {}),
        at: String(s.at ?? ""),
      }));
  }
  if (Array.isArray(client.wake_paused)) out.wake_paused = client.wake_paused.filter((h): h is string => typeof h === "string").slice(0, 20);
  return out;
}

export interface ChannelPost extends ChannelMessage {
  /** The id of the message that opened the thread (`id` is the thread's):
   *  what the message routes — react, edit, pin, save — take for a post. */
  message_id: string;
  /** The thread id — pass it as `thread` to read or reply to the thread. */
  status: "open" | "resolved";
  reply_count: number;
  last_reply_at: string | null;
  /** The newest message in the thread; the timeline is ordered by it. */
  last_activity_at: string;
  /** Nodes this thread was promoted to that the reader can open. */
  promoted: PromotedRef[];
  /** Nodes this thread touched — mentioned, promoted, remembered, corrected,
   *  proposed — that the reader can open (team chat C6, PO-1199). */
  related_nodes: RelatedNode[];
  /** On a timeline: the thread's newest replies (at most LATEST_REPLIES),
   *  oldest first, never the opening message (PO-1790). */
  latest_replies?: ChannelMessage[];
}

/** A message in a "what is new since" read: flat, oldest first. */
export interface ChannelNewMessage extends ChannelMessage {
  thread_id: string;
  /** False for the message that opened its thread. */
  reply: boolean;
}

interface ThreadRow {
  id: string;
  created_by: string;
  created_at: string;
  status: "open" | "resolved";
}

export interface CommentRow {
  id: string;
  thread_id: string;
  author: string;
  body: string;
  created_at: string;
  client_json: string | null;
  edited_at: string | null;
  deleted_at: string | null;
  deleted_by: string | null;
  deleted_reason: string | null;
}

/** The message columns every read selects (`c` = annotation_comments). */
export const MESSAGE_COLUMNS =
  "c.id, c.thread_id, c.author, c.body, c.created_at, c.client_json, c.edited_at, c.deleted_at, c.deleted_by, c.deleted_reason";

function parseLimit(raw: unknown): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (raw === undefined || raw === null || raw === "" || !Number.isFinite(n) || n < 1) return DEFAULT_TIMELINE_LIMIT;
  return Math.min(Math.floor(n), MAX_TIMELINE_LIMIT);
}

/** Past the cap is a 400, not a clamp: a clamped offset kept `has_more` true
 *  forever and an agent paging on it looped. */
function parseOffset(raw: unknown): number {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (raw === undefined || raw === null || raw === "" || !Number.isFinite(n) || n < 0) return 0;
  if (n > MAX_TIMELINE_OFFSET) throw new ValidationError(`offset is at most ${MAX_TIMELINE_OFFSET}`);
  return Math.floor(n);
}

/** Each thread's opening comment, plus its reply count and last reply time —
 *  one grouped query, never every reply of every post on the page. */
async function openingsFor(
  threadIds: string[],
): Promise<Map<string, { first: CommentRow | undefined; replies: number; lastReplyAt: string | null }>> {
  const out = new Map<string, { first: CommentRow | undefined; replies: number; lastReplyAt: string | null }>();
  const db = getDb();
  for (const ids of chunks(threadIds)) {
    const firsts = (await db.all(
      `SELECT ${MESSAGE_COLUMNS} FROM annotation_comments c
        WHERE c.thread_id IN (${marks(ids)})
          AND NOT EXISTS (SELECT 1 FROM annotation_comments e
                           WHERE e.thread_id = c.thread_id
                             AND (e.created_at < c.created_at OR (e.created_at = c.created_at AND e.id < c.id)))`,
      ids,
    )) as CommentRow[];
    const counts = (await db.all(
      `SELECT thread_id, CAST(COUNT(*) AS INTEGER) AS n, MAX(created_at) AS last_at
         FROM annotation_comments WHERE thread_id IN (${marks(ids)}) GROUP BY thread_id`,
      ids,
    )) as Array<{ thread_id: string; n: number | string; last_at: string | null }>;
    const firstBy = new Map(firsts.map((r) => [r.thread_id, r]));
    for (const id of ids) out.set(id, { first: firstBy.get(id), replies: 0, lastReplyAt: null });
    for (const c of counts) {
      const replies = Math.max(0, Number(c.n) - 1);
      out.set(c.thread_id, { first: firstBy.get(c.thread_id), replies, lastReplyAt: replies ? c.last_at : null });
    }
  }
  return out;
}

/** The live status of each review an old proposal card names, in one query
 *  — scoped to the nest the cards are read in, so a review id can never be
 *  looked up across nests whatever a stored card says. */
async function proposalStatuses(nestId: string, reviewIds: string[]): Promise<Map<string, { status: string; decided_by: string | null; decided_at: string | null }>> {
  const out = new Map<string, { status: string; decided_by: string | null; decided_at: string | null }>();
  const ids = [...new Set(reviewIds.filter(Boolean))].slice(0, 500);
  if (ids.length === 0) return out;
  const rows = (await getDb().all(
    `SELECT id, status, resolved_by, resolved_at FROM review_requests WHERE nest_id = ? AND id IN (${ids.map(() => "?").join(", ")})`,
    [nestId, ...ids],
  )) as Array<{ id: string; status: string; resolved_by: string | null; resolved_at: string | null }>;
  for (const r of rows) out.set(r.id, { status: r.status, decided_by: r.resolved_by, decided_at: r.resolved_at });
  return out;
}

/**
 * Rows → messages, in one pass per concern: display names, the actor seam,
 * which @names resolved, and the reader's artifact cards. Same order out as in.
 */
/** May this reader decide a suggestion card: a person with write access, never an agent (PO-1551). */
async function readerMayDecide(caller: Caller, channelName: string): Promise<boolean> {
  const { agentPrincipalOf } = await import("../agents/principals.js");
  if (await agentPrincipalOf(caller.userId)) return false;
  const access = await resolveNestAccess(caller.nestId, caller.userId).catch(() => null);
  if (!access || !isChatMember(access) || !["write", "admin", "owner"].includes(access.permission)) return false;
  // The decide route refuses anyone who cannot post here: no buttons that only answer 403.
  return !(await channelPostRefusal(caller.nestId, channelIdFor(channelName), caller.userId, caller.userEmail).catch(() => ({ status: 409, error: "" })));
}

async function toMessages(caller: Caller, channelName: string, rows: CommentRow[]): Promise<ChannelMessage[]> {
  if (rows.length === 0) return [];
  // A tombstone has no text to resolve names or cards from.
  const bodies = rows.map((r) => (r.deleted_at ? "" : r.body));
  const clients = rows.map((r) => deserializeClient(r.client_json) as Record<string, unknown> | undefined);
  // A Hootie answer names the person it answered FOR; their display name is
  // needed too (C7). A card's status is read live from its review request.
  const askedFor = clients.map((c) => (c?.model_answer === true && typeof c.for === "string" ? c.for : "")).filter(Boolean);
  const reviewIds = clients.map((c) => String((c?.proposal as { review_id?: unknown } | undefined)?.review_id ?? "")).filter(Boolean);
  const batchIds = clients.map((c) => String((c?.confirm as { batch?: unknown } | undefined)?.batch ?? "")).filter(Boolean);
  const [names, mentions, cards, extras, statuses, open] = await Promise.all([
    displayNames([...rows.map((r) => r.author), ...askedFor]),
    bodyMentions(caller.nestId, bodies, { broadcast: true }),
    resolveMessageCards(caller, bodies),
    messageExtras(caller, channelName, rows),
    proposalStatuses(caller.nestId, reviewIds),
    // Loaded on use: Hootie's modules reach back into the channel path.
    batchIds.length ? import("../hootie/confirm.js").then((m) => m.openBatches(batchIds)) : new Map<string, string>(),
  ]);
  // The first message (PO-1549) is rebuilt for this reader: only documents
  // they can open, and the listening line only while the watch is active.
  let listening: Promise<boolean> | null = null;
  let canDecide: Promise<boolean> | null = null;
  // Who decided or asked on a nest-agent card (PO-1551), by name: one lookup for the page.
  const cardPeople = clients.flatMap((c) => {
    const p = c?.nest_agent === true ? (c.proposal as { review_id?: unknown; asked_by?: unknown; decided_by?: unknown } | undefined) : undefined;
    return p ? [p.asked_by, p.decided_by, statuses.get(String(p.review_id ?? ""))?.decided_by].map((e) => String(e ?? "")).filter(Boolean) : [];
  });
  const cardNames = cardPeople.length ? await displayNames(cardPeople) : new Map<string, string>();
  const cardName = (email: unknown) => (email ? (cardNames.get(String(email).toLowerCase()) ?? null) : null);
  let offered: Promise<boolean> | null = null;
  const opened = async (mark: OpenerMark, agentName: string): Promise<OpenerView> =>
    openerForReader(caller, mark, { listening: await (listening ??= watchActive(caller.nestId, channelName).catch(() => false)), agentName });
  return Promise.all(
    rows.map(async (row, i) => {
      const client = clients[i] as ClientMetadata | undefined;
      const { actor, name } = await namedActor(row.author, client, names);
      // A tombstone keeps no model text, citations or card.
      const marks = conversationMarks(row.deleted_at ? undefined : (client as Record<string, unknown> | undefined), row.created_at);
      const live = marks.proposal && statuses.get(String(marks.proposal.review_id ?? ""));
      if (marks.proposal && live) marks.proposal = { ...marks.proposal, status: live.status, decided_by: live.decided_by, decided_at: live.decided_at };
      // The nest agent's suggestion card (PO-1551): who decided, by name, and
      // whether THIS reader may decide it (a person who can write; EX-4, EX-20).
      if (marks.proposal && marks.nest_agent) {
        marks.proposal = {
          ...marks.proposal,
          decided_by_name: cardName(marks.proposal.decided_by),
          asked_by_name: cardName(marks.proposal.asked_by),
          can_decide: await (canDecide ??= readerMayDecide(caller, channelName)),
        };
        // Story 4 (PO-1552): saved by Approve always (with Undo for whom it may), or offered.
        const { readerAutoFields, approveAlwaysOffered } = await import("./approve-always.js");
        Object.assign(
          marks.proposal,
          await readerAutoFields(caller, marks.proposal as any, () => (offered ??= approveAlwaysOffered(caller, channelIdFor(channelName)).catch(() => false))),
        );
      }
      const rawOpener = !row.deleted_at && marks.nest_agent ? (client as Record<string, unknown> | undefined)?.opener : undefined;
      if (rawOpener && typeof rawOpener === "object") marks.opener = await opened(rawOpener as OpenerMark, name);
      // Only an in-house agent's answer carries a card (Hootie's or a nest
      // agent's, PO-1655): `confirm` and `model_answer` are server-only keys,
      // so nobody else's message ever shows one.
      const stored = !row.deleted_at && marks.model_answer && (client as Record<string, unknown> | undefined)?.confirm;
      if (stored && typeof stored === "object") {
        const card = stored as ConfirmCard;
        const bound = open.get(String(card.batch ?? ""));
        marks.confirm = { open: !!bound, count: Array.isArray(card.actions) ? card.actions.length : 0, card: bound && bound === caller.userId ? card : null };
      }
      return {
        id: row.id,
        author: row.author,
        author_name: name,
        actor,
        body: marks.opener ? openerText(marks.opener) : bodies[i],
        created_at: row.created_at,
        cards: cards[i],
        // Model text names nobody: an @name in an answer is not a mention
        // (nothing was notified or woken for it), so it isn't styled as one.
        mentions: marks.model_answer ? [] : mentions[i],
        ...marks,
        ...extras.get(row.id)!,
      };
    }),
  );
}

/**
 * Message rows of ONE channel → flat messages with their thread and whether
 * each is a reply (the thread's opening message is not). For the reads that
 * start from a message rather than a thread: pins, saved items, search, the
 * permalink lookup (PO-1196).
 */
export async function messagesFromRows(caller: Caller, channelName: string, rows: CommentRow[]): Promise<ChannelNewMessage[]> {
  if (rows.length === 0) return [];
  const firsts = await firstMessageIds([...new Set(rows.map((r) => r.thread_id))]);
  const messages = await toMessages(caller, channelName, rows);
  return messages.map((m, i) => ({ ...m, thread_id: rows[i].thread_id, reply: firsts.get(rows[i].thread_id) !== m.id }));
}

/** Thread id → the id of the message that opened it. */
export async function firstMessageIds(threadIds: string[]): Promise<Map<string, string>> {
  const firsts = new Map<string, string>();
  if (threadIds.length === 0) return firsts;
  // Only each thread's opening row (same rule as openingsFor), never every reply.
  for (const ids of chunks(threadIds)) {
    for (const r of (await getDb().all(
      `SELECT c.thread_id, c.id FROM annotation_comments c
        WHERE c.thread_id IN (${marks(ids)})
          AND NOT EXISTS (SELECT 1 FROM annotation_comments e
                           WHERE e.thread_id = c.thread_id
                             AND (e.created_at < c.created_at OR (e.created_at = c.created_at AND e.id < c.id)))`,
      ids,
    )) as Array<{ thread_id: string; id: string }>) {
      firsts.set(r.thread_id, r.id);
    }
  }
  return firsts;
}

/** How many of a thread's newest replies the timeline carries under its post. */
export const LATEST_REPLIES = 2;

/** Each thread's newest replies, oldest first, never its opening message:
 *  what a timeline shows under each post (PO-1790). One windowed query per
 *  chunk, never every reply of every post. */
async function latestRepliesFor(threads: Array<{ id: string; firstId: string }>): Promise<Map<string, CommentRow[]>> {
  const out = new Map<string, CommentRow[]>();
  const firstOf = new Map(threads.map((t) => [t.id, t.firstId]));
  for (const ids of chunks(threads.map((t) => t.id))) {
    // One more than shown: in a short thread the opening message is among them.
    const rows = (await getDb().all(
      `SELECT * FROM (
         SELECT ${MESSAGE_COLUMNS}, ROW_NUMBER() OVER (PARTITION BY c.thread_id ORDER BY c.created_at DESC, c.id DESC) AS rn
           FROM annotation_comments c WHERE c.thread_id IN (${marks(ids)})
       ) latest WHERE latest.rn <= ? ORDER BY latest.created_at ASC, latest.id ASC`,
      [...ids, LATEST_REPLIES + 1],
    )) as Array<CommentRow & { rn?: unknown }>;
    for (const { rn: _rn, ...row } of rows) {
      if (row.id === firstOf.get(row.thread_id)) continue;
      out.set(row.thread_id, [...(out.get(row.thread_id) ?? []), row].slice(-LATEST_REPLIES));
    }
  }
  return out;
}

/** Threads → posts (the opening message of each, plus its thread's counts;
 *  on a timeline, also its newest replies). */
async function toPosts(
  caller: Caller,
  hostNodeId: string,
  channelName: string,
  threads: ThreadRow[],
  opts: { latestReplies?: boolean } = {},
): Promise<ChannelPost[]> {
  const openings = await openingsFor(threads.map((t) => t.id));
  // A thread is created with its opening message in one transaction, so a
  // thread without one does not occur; skip rather than invent a message.
  const kept = threads.filter((t) => openings.get(t.id)?.first);
  const firsts = kept.map((t) => openings.get(t.id)!.first!);
  const messages = await toMessages(caller, channelName, firsts);
  const latest = new Map<string, ChannelMessage[]>();
  if (opts.latestReplies) {
    const rows = await latestRepliesFor(kept.filter((t) => openings.get(t.id)!.replies > 0).map((t) => ({ id: t.id, firstId: openings.get(t.id)!.first!.id })));
    const flat = [...rows.values()].flat();
    const built = await toMessages(caller, channelName, flat);
    flat.forEach((row, i) => latest.set(row.thread_id, [...(latest.get(row.thread_id) ?? []), built[i]]));
  }
  const promoted = await promotedFromThreads(caller, kept.map((t) => t.id));
  const related = await relatedNodesForThreads(caller, hostNodeId, kept.map((t) => t.id)).catch(() => new Map<string, RelatedNode[]>());
  return kept.map((t, i) => {
    const o = openings.get(t.id)!;
    return {
      ...messages[i],
      // The post IS the thread: its id is what `thread` takes everywhere;
      // its opening message keeps its own id for the message routes.
      id: t.id,
      message_id: firsts[i].id,
      created_at: t.created_at,
      status: t.status,
      reply_count: o.replies,
      last_reply_at: o.lastReplyAt,
      last_activity_at: o.lastReplyAt ?? t.created_at,
      promoted: promoted.get(t.id) ?? [],
      related_nodes: related.get(t.id) ?? [],
      ...(opts.latestReplies ? { latest_replies: latest.get(t.id) ?? [] } : {}),
    };
  });
}

interface Pagination {
  total: number;
  limit: number;
  offset: number;
  has_more: boolean;
}

export type ChannelTimeline =
  | {
      channel: ChannelView;
      posts: ChannelPost[];
      pagination: Pagination;
      /** Pass as `since` next time to get only what was written after this read. */
      next_since: string;
    }
  | { channel: ChannelView; thread: { post: ChannelPost; replies: ChannelMessage[]; pagination: Pagination; related_nodes: RelatedNode[] } }
  | {
      channel: ChannelView;
      /** Posts and replies written after `since`, oldest first. */
      messages: ChannelNewMessage[];
      has_more: boolean;
      next_since: string;
    };

/** "2026-11-09T13:41:44.927Z" → "2026-11-09 13:41:44.927", the stored form. */
function toStored(d: Date): string {
  return d.toISOString().replace("T", " ").replace("Z", "");
}

/** A `since` value → the (created_at, id) a message must sort after. */
async function sinceCursor(nestId: string, nodeId: string, raw: string): Promise<{ at: string; id: string }> {
  const refuse = () =>
    new ValidationError("since is a message id from this channel (the next_since of an earlier read) or a timestamp.");
  if (/^\d{4}-\d\d-\d\d([T ]\d\d:\d\d(:\d\d(\.\d+)?)?)?(Z|[+-]\d\d:?\d\d)?$/.test(raw)) {
    const iso = raw.replace(" ", "T");
    const zoned = /(Z|[+-]\d\d:?\d\d)$/.test(iso);
    // Stored times are UTC; a bare timestamp is read as UTC too.
    const ms = Date.parse(zoned ? iso : `${iso}${iso.includes("T") ? "" : "T00:00:00"}Z`);
    if (Number.isNaN(ms)) throw refuse();
    // "~" sorts after every id, so a message AT that instant is not "after" it.
    return { at: toStored(new Date(ms)), id: "~" };
  }
  if (raw.length > 100) throw refuse();
  const row = (await getDb().get(
    `SELECT c.id, c.created_at FROM annotation_comments c
       JOIN annotation_threads t ON t.id = c.thread_id
      WHERE c.id = ? AND t.nest_id = ? AND t.node_id = ?`,
    [raw, nestId, nodeId],
  )) as { id: string; created_at: string } | undefined;
  if (!row) throw refuse();
  return { at: row.created_at, id: row.id };
}

/**
 * Read a channel. Three shapes, the same object from REST and from MCP
 * `context_channel_read` (AC-CH-07):
 *
 *   timeline  top-level posts ordered by latest activity (a new reply moves
 *             its post up), paged with limit/offset;
 *   thread    one post and its replies oldest first (`thread`);
 *   since     only the posts and replies written after `since` (a message id
 *             or a timestamp), oldest first, with `next_since` to pass next
 *             time. When nothing is new it is the access check and one range
 *             query; no timeline, cards, names or mentions are built.
 */
export async function readChannel(
  caller: Caller,
  input: { channel: unknown; thread?: unknown; since?: unknown; limit?: unknown; offset?: unknown },
  /** An already-resolved container (a conversation, C2): the same read over
   *  its threads, with `view` returned as `channel`. */
  container?: { node: { id: string }; view: ChannelView },
): Promise<ChannelTimeline> {
  const { node, view } = container ?? (await getReadableChannel(caller, input.channel));
  const db = getDb();
  const limit = parseLimit(input.limit);

  if (input.thread !== undefined && input.thread !== null && input.thread !== "") {
    const offset = parseOffset(input.offset);
    const threadId = typeof input.thread === "string" ? input.thread.trim() : "";
    // Scoped to THIS channel's node in THIS nest: a thread id from another
    // node or nest is simply not found here.
    const row = threadId
      ? ((await db.get(
        "SELECT id, created_by, created_at, status FROM annotation_threads WHERE id = ? AND nest_id = ? AND node_id = ?",
        [threadId, caller.nestId, node.id],
      )) as ThreadRow | undefined)
      : undefined;
    if (!row) throw new NotFoundError("Thread not found in this channel");
    const [post] = await toPosts(caller, node.id, view.name, [row]);
    if (!post) throw new NotFoundError("Thread not found in this channel");
    // Replies are the comments after the opening one, paged like the timeline.
    const rows = (await db.all(
      `SELECT ${MESSAGE_COLUMNS} FROM annotation_comments c WHERE c.thread_id = ?
        ORDER BY c.created_at ASC, c.id ASC LIMIT ? OFFSET ?`,
      [row.id, limit, offset + 1],
    )) as CommentRow[];
    const replies = await toMessages(caller, view.name, rows);
    return {
      channel: view,
      thread: {
        post,
        replies,
        related_nodes: post.related_nodes,
        pagination: { total: post.reply_count, limit, offset, has_more: offset + replies.length < post.reply_count },
      },
    };
  }

  if (input.since !== undefined && input.since !== null && input.since !== "") {
    const raw = String(input.since).trim();
    // An answer whose process died stays "streaming" forever: past the longest
    // turn it is settled here, so a since-reader still gets it.
    const stale = new Date(Date.now() - LONGEST_TURN_MS).toISOString().replace("T", " ").slice(0, 23);
    await db.run(
      `UPDATE annotation_comments SET client_json = REPLACE(client_json, '"streaming":true', '"streaming":false'), created_at = ${settledAtExpr(db)}
        WHERE client_json LIKE '%"streaming":true%' AND created_at < ?
          AND thread_id IN (SELECT id FROM annotation_threads WHERE nest_id = ? AND node_id = ?)`,
      [stale, caller.nestId, node.id],
    );
    const cursor = await sinceCursor(caller.nestId, node.id, raw);
    const rows = (await db.all(
      `SELECT ${MESSAGE_COLUMNS}
         FROM annotation_comments c
         JOIN annotation_threads t ON t.id = c.thread_id
        WHERE t.nest_id = ? AND t.node_id = ?
          AND (c.created_at > ? OR (c.created_at = ? AND c.id > ?))
          AND c.created_at < ${nowMsExpr(db)}
          -- An answer still being written (PO-1661) is not "new" yet: it is
          -- handed out once, when it settles (its time moves then).
          AND (c.client_json IS NULL OR c.client_json NOT LIKE '%"streaming":true%')
        ORDER BY c.created_at ASC, c.id ASC
        LIMIT ?`,
      [caller.nestId, node.id, cursor.at, cursor.at, cursor.id, limit + 1],
    )) as CommentRow[];
    // The current millisecond is held back: ids are random, so a later write in
    // the same ms could sort before the cursor. ponytail: on Postgres created_at
    // is the txn start, so a long txn can still land behind; use a sequence if so.
    const page = rows.slice(0, limit);
    if (page.length === 0) return { channel: view, messages: [], has_more: false, next_since: raw };
    const messages = await messagesFromRows(caller, view.name, page);
    return { channel: view, messages, has_more: rows.length > limit, next_since: page[page.length - 1].id };
  }

  const offset = parseOffset(input.offset);
  const totalRow = (await db.get(
    "SELECT CAST(COUNT(*) AS INTEGER) AS n FROM annotation_threads WHERE nest_id = ? AND node_id = ?",
    [caller.nestId, node.id],
  )) as { n: number | string } | undefined;
  const total = Number(totalRow?.n ?? 0);
  // Latest activity first: a thread's newest message, or its own start.
  const threads = (await db.all(
    `SELECT t.id, t.created_by, t.created_at, t.status
       FROM annotation_threads t
       LEFT JOIN annotation_comments c ON c.thread_id = t.id
      WHERE t.nest_id = ? AND t.node_id = ?
      GROUP BY t.id, t.created_by, t.created_at, t.status
      ORDER BY COALESCE(MAX(c.created_at), t.created_at) DESC, t.id DESC
      LIMIT ? OFFSET ?`,
    [caller.nestId, node.id, limit, offset],
  )) as ThreadRow[];
  const posts = await toPosts(caller, node.id, view.name, threads, { latestReplies: true });
  const newest = (await db.get(
    `SELECT c.id FROM annotation_comments c
       JOIN annotation_threads t ON t.id = c.thread_id
      WHERE t.nest_id = ? AND t.node_id = ?
      ORDER BY c.created_at DESC, c.id DESC
      LIMIT 1`,
    [caller.nestId, node.id],
  )) as { id: string } | undefined;
  return {
    channel: view,
    posts,
    pagination: { total, limit, offset, has_more: offset + posts.length < total },
    // An empty channel has no message to point at: start from now.
    next_since: newest?.id ?? new Date().toISOString(),
  };
}

function missedText(mentions: MentionRef[]): string {
  const missed = mentions.filter((m) => m.kind === "nobody").map((m) => `@${m.name}`);
  return missed.length ? ` [matched nobody: ${missed.join(", ")}]` : "";
}

/** A message's files as a tool names them (PO-2017); opening one is REST only. */
export function filesText(files: ChannelMessage["attachments"]): string {
  return files.length ? ` [files: ${files.map((f) => `${f.name} (${f.type}, ${f.size} bytes)`).join(", ")}]` : "";
}

/** The body as a tool shows it: a tombstone says so, and edits and
 *  reactions are noted after the text (PO-1196). */
export function messageText(m: ChannelMessage): string {
  if (m.deleted) return `_(message deleted by its ${m.deleted_by === "moderator" ? "moderator" : "author"})_`;
  const marks: string[] = [];
  if (m.edited_at) marks.push("edited");
  if (m.pinned) marks.push("pinned");
  if (m.reactions.length) marks.push(m.reactions.map((r) => `${r.emoji} ${r.count}`).join(" "));
  // An agent's work (Agents room, PO-1655): the tools it called, and who the limit held back.
  if (m.steps?.length) marks.push(`steps: ${m.steps.map((s) => s.text || s.tool).join(" → ")}`);
  if (m.handoff && (m.handoff as any).to_kind === "agent") marks.push(`handoff to @${String((m.handoff as any).to)} (${String((m.handoff as any).status ?? "open")})`);
  if (m.wake_paused?.length) marks.push(`paused (back-and-forth limit): ${m.wake_paused.map((h) => `@${h}`).join(", ")}`);
  return `${m.body}${filesText(m.attachments)}${marks.length ? ` [${marks.join("; ")}]` : ""}`;
}

/** Plain-text rendering of a read, for an agent over MCP. */
export function timelineText(t: ChannelTimeline): string {
  const head = `# ${t.channel.title}${t.channel.archived ? " (archived)" : ""}${
    t.channel.purpose ? `\n\n${t.channel.purpose}` : ""
  }`;
  const name = t.channel.name;
  if ("thread" in t) {
    const { post, replies, pagination: pg } = t.thread;
    const lines = [
      `## Thread ${post.id} (${post.status})`,
      `- **${post.actor.label}** (${post.created_at}) [message ${post.message_id}]: ${messageText(post)}${missedText(post.mentions)}${cardsText(post.cards)}`,
      ...replies.map(
        (r) => `  - **${r.actor.label}** (${r.created_at}) [message ${r.id}]: ${messageText(r)}${missedText(r.mentions)}${cardsText(r.cards, "    ")}`,
      ),
    ];
    const promoted = post.promoted.length
      ? `\n\nPromoted to: ${post.promoted.map((p) => `${p.kind} "${p.title}" (${p.node_id})`).join("; ")}.`
      : "";
    const more = pg.has_more ? `\n\nMore replies: pass offset ${pg.offset + replies.length}.` : "";
    return `${head}\n\n${lines.join("\n")}${promoted}${relatedNodesText(post.related_nodes)}${more}\n\nReply with context_comment { channel: "${name}", thread: "${post.id}", body }. Keep something from it with context_remember { thread: "${post.id}" }.`;
  }
  if ("messages" in t) {
    if (t.messages.length === 0) return `${head}\n\nNothing new. Pass since: "${t.next_since}" again later.`;
    const lines = t.messages.map(
      (m) =>
        `- [thread ${m.thread_id}${m.reply ? ", reply" : ""}; message ${m.id}] **${m.actor.label}** (${m.created_at}): ${messageText(m)}${missedText(m.mentions)}${cardsText(m.cards)}`,
    );
    return `${head}\n\n${t.messages.length} new message(s), oldest first:\n${lines.join("\n")}\n\n${
      t.has_more ? "More waiting. " : ""
    }Next time pass since: "${t.next_since}". Reply with context_comment { channel: "${name}", thread, body }.`;
  }
  if (t.posts.length === 0) {
    return `${head}\n\nNo posts yet. Post with context_comment { channel: "${name}", body }.`;
  }
  const lines = t.posts.map(
    (p) =>
      `- [${p.id}] **${p.actor.label}** (${p.created_at}): ${messageText(p)}${
        p.reply_count ? ` — ${p.reply_count} repl${p.reply_count === 1 ? "y" : "ies"}, last ${p.last_activity_at}` : ""
      }${p.status === "resolved" ? " [resolved]" : ""}${p.promoted.length ? " [promoted]" : ""}${missedText(p.mentions)}${cardsText(p.cards)}`,
  );
  const { total, offset, has_more } = t.pagination;
  return `${head}\n\n${t.posts.length} of ${total} post(s), latest activity first${offset ? `, from ${offset}` : ""}:\n${lines.join(
    "\n",
  )}${has_more ? `\n\nMore: pass offset ${offset + t.posts.length}.` : ""}\n\nRead a thread with context_channel_read { channel: "${name}", thread: "<id>" }; next time pass since: "${
    t.next_since
  }" for only what is new; post with context_comment { channel: "${name}", body } (add thread to reply).`;
}
