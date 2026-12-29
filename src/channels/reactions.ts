/**
 * Reactions on a channel message (PO-1196, team chat C1): one row per
 * (message, emoji, person); an agent that reacts is recorded with the
 * message-row attribution (`client_json`) and shown under its label.
 *
 * What counts as an emoji: a single emoji — one pictographic character with
 * an optional presentation selector or skin tone, a ZWJ sequence of those, a
 * flag (two regional indicators) or a keycap — or one of a short list of
 * shortcodes (`:+1:`, `thumbsup`, …) which is stored as its emoji. Anything
 * else is refused: a reaction is rendered next to every message a channel
 * shows, so it is never free text.
 */
import { getDb } from "../db/client.js";
import { nowMsExpr } from "../db/sql.js";
import { serializeClient } from "../shared/client-metadata.js";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../shared/errors.js";
import { canReadNode, canReadVersionNumber } from "../governance/access-guard.js";
import { canOpenNode } from "../governance/mention-notify.js";
import { isPublicReader } from "../shared/access.js";
import { engineCache } from "../nodes/engine.js";
import { isArchivedForCaller } from "../nodes/service.js";
import { REACTION_LIMIT, assertMayAct, assertNotDeleted, locateMessage, memberOrRefuse, takeOrRefuse, type ActingCaller } from "./message-access.js";
import { isChannelNode } from "./channel-node.js";
import { isConversationId } from "../chat/containers.js";
import { reactionsFor, streamReactionsFor, type ReactionView } from "./message-extras.js";

/** Shortcodes a client (or an agent) may send instead of the character. */
export const EMOJI_SHORTCODES: Record<string, string> = {
  "+1": "👍",
  thumbsup: "👍",
  "-1": "👎",
  thumbsdown: "👎",
  heart: "❤️",
  eyes: "👀",
  tada: "🎉",
  white_check_mark: "✅",
  heavy_check_mark: "✔️",
  x: "❌",
  rocket: "🚀",
  fire: "🔥",
  joy: "😂",
  smile: "😄",
  thinking: "🤔",
  thinking_face: "🤔",
  pray: "🙏",
  clap: "👏",
  "100": "💯",
  wave: "👋",
  raised_hands: "🙌",
  ok_hand: "👌",
  warning: "⚠️",
  question: "❓",
  point_up: "☝️",
  bulb: "💡",
  memo: "📝",
  bug: "🐛",
  sparkles: "✨",
  star: "⭐",
  hourglass: "⏳",
  ship: "🚢",
};

const PICTO = "\\p{Extended_Pictographic}";
const MOD = "(?:\\uFE0F|\\p{Emoji_Modifier})?";
/** One emoji: picto (+selector/tone) joined by ZWJ to more of the same; a
 *  two-letter flag; or a keycap sequence. */
const SINGLE_EMOJI = new RegExp(
  `^(?:${PICTO}${MOD}(?:\\u200D${PICTO}${MOD})*|\\p{Regional_Indicator}{2}|[0-9#*]\\uFE0F?\\u20E3)$`,
  "u",
);

/** The stored form of a reaction, or a ValidationError. */
export function parseEmoji(raw: unknown): string {
  if (typeof raw !== "string") throw new ValidationError("emoji is required — one emoji, or a shortcode such as :+1:.");
  const text = raw.trim();
  if (!text || text.length > 32) throw new ValidationError("emoji must be one emoji, or a shortcode such as :+1:.");
  const code = text.replace(/^:|:$/g, "").toLowerCase();
  if (Object.hasOwn(EMOJI_SHORTCODES, code)) return EMOJI_SHORTCODES[code];
  if (SINGLE_EMOJI.test(text)) return text;
  throw new ValidationError("emoji must be one emoji, or a shortcode such as :+1:.");
}

/** Most distinct emojis one person may put on one message, and most on a
 *  message altogether: a reaction strip, not a keyboard. */
export const MAX_REACTIONS_PER_PERSON = 20;
export const MAX_REACTIONS_PER_MESSAGE = 200;

export interface ReactionResult {
  message_id: string;
  reactions: ReactionView[];
}

async function after(caller: ActingCaller, messageId: string): Promise<ReactionResult> {
  return { message_id: messageId, reactions: (await reactionsFor(caller.userId, [messageId])).get(messageId) ?? [] };
}

/** Add the caller's reaction (idempotent). */
export async function addReaction(caller: ActingCaller, channel: unknown | null, rawId: unknown, rawEmoji: unknown): Promise<ReactionResult> {
  const emoji = parseEmoji(rawEmoji);
  await memberOrRefuse(caller, `chat-react:${caller.userId}`, REACTION_LIMIT, "reactions");
  const located = await locateMessage(caller, channel, rawId);
  await assertMayAct(caller, located);
  assertNotDeleted(located);
  const db = getDb();
  const counts = (await db.get(
    `SELECT CAST(COUNT(*) AS INTEGER) AS total,
            CAST(SUM(CASE WHEN user_id = ? THEN 1 ELSE 0 END) AS INTEGER) AS mine,
            CAST(SUM(CASE WHEN user_id = ? AND emoji = ? THEN 1 ELSE 0 END) AS INTEGER) AS same
       FROM message_reactions WHERE comment_id = ?`,
    [caller.userId, caller.userId, emoji, located.row.id],
  )) as { total: number | string; mine: number | string | null; same: number | string | null };
  if (!Number(counts.same)) {
    if (Number(counts.mine) >= MAX_REACTIONS_PER_PERSON) {
      throw new ValidationError(`You have reacted to this message with ${MAX_REACTIONS_PER_PERSON} different emojis already — remove one first.`);
    }
    if (Number(counts.total) >= MAX_REACTIONS_PER_MESSAGE) {
      throw new ValidationError(`This message has ${MAX_REACTIONS_PER_MESSAGE} reactions already.`);
    }
  }
  await db.run(
    `INSERT INTO message_reactions (nest_id, node_id, thread_id, comment_id, emoji, user_id, author, client_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ${nowMsExpr(db)})
     ON CONFLICT (comment_id, emoji, user_id) WHERE comment_id IS NOT NULL DO NOTHING`,
    [caller.nestId, located.node.id, located.row.thread_id, located.row.id, emoji, caller.userId, caller.userEmail, serializeClient(caller.client)],
  );
  return after(caller, located.row.id);
}

/** Remove the caller's reaction (a no-op when there is none). */
export async function removeReaction(caller: ActingCaller, channel: unknown | null, rawId: unknown, rawEmoji: unknown): Promise<ReactionResult> {
  const emoji = parseEmoji(rawEmoji);
  await memberOrRefuse(caller, `chat-react:${caller.userId}`, REACTION_LIMIT, "reactions");
  const located = await locateMessage(caller, channel, rawId);
  await assertMayAct(caller, located);
  await getDb().run("DELETE FROM message_reactions WHERE comment_id = ? AND emoji = ? AND user_id = ?", [located.row.id, emoji, caller.userId]);
  return after(caller, located.row.id);
}

export interface DocumentCommentReactionResult {
  comment_id: string;
  reactions: ReactionView[];
}

export interface StreamReactionResult {
  item_id: string;
  reactions: ReactionView[];
}

/** Parse a stream item id (`${nestId}:${nodeId}@${version}`). */
export function parseStreamItemId(raw: unknown): { nestId: string; nodeId: string; version: number } | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const colon = trimmed.indexOf(":");
  const at = trimmed.lastIndexOf("@");
  if (colon <= 0 || at <= colon + 1 || at >= trimmed.length - 1) return null;
  const nestId = trimmed.slice(0, colon);
  const nodeId = trimmed.slice(colon + 1, at);
  const versionStr = trimmed.slice(at + 1);
  if (!/^\d+$/.test(versionStr)) return null;
  const version = Number(versionStr);
  if (!Number.isSafeInteger(version) || version < 1) return null;
  return { nestId, nodeId, version };
}

const PUBLIC_READER_REFUSAL = "Only people added to this nest can react.";

/** Someone whose only way in is a share on the document may react too:
 *  canOpenNode checks that share, canReadNode the rest. */
const mayOpen = async (c: ActingCaller, nodeId: string) =>
  (await canOpenNode(c.nestId, nodeId, c.userId, c.userEmail)) && (await canReadNode(c.nestId, nodeId, c.userId, c.userEmail));

/** Chat messages are comment rows too: they take reactions by the chat rules (addReaction) only. */
export async function isChatNode(nestId: string, nodeId: string): Promise<boolean> {
  return isConversationId(nodeId) || (await isChannelNode(nestId, nodeId));
}

async function assertCanReactToDocument(caller: ActingCaller, nodeId: string): Promise<void> {
  if ((await isChatNode(caller.nestId, nodeId)) || !(await mayOpen(caller, nodeId))) throw new NotFoundError("Comment not found");
  if (await isArchivedForCaller(caller.nestId, nodeId, caller.userEmail)) {
    throw new NotFoundError("Node not found");
  }
  if (await isPublicReader(caller.nestId, caller.userId)) throw new ForbiddenError(PUBLIC_READER_REFUSAL);
}

async function locateDocumentComment(
  caller: ActingCaller,
  nodeId: string,
  threadId: string | null,
  rawCommentId: unknown,
): Promise<{ id: string; thread_id: string; node_id: string; deleted_at: string | null }> {
  const commentId = typeof rawCommentId === "string" ? rawCommentId.trim() : "";
  if (!commentId || commentId.length > 100) throw new NotFoundError("Comment not found");
  const db = getDb();
  const row = (await db.get(
    `SELECT c.id, c.thread_id, t.node_id, c.deleted_at
       FROM annotation_comments c
       JOIN annotation_threads t ON t.id = c.thread_id
      WHERE c.id = ? AND t.nest_id = ? AND t.node_id = ?${threadId ? " AND t.id = ?" : ""}`,
    threadId ? [commentId, caller.nestId, nodeId, threadId] : [commentId, caller.nestId, nodeId],
  )) as { id: string; thread_id: string; node_id: string; deleted_at: string | null } | undefined;
  if (!row) throw new NotFoundError("Comment not found");
  return row;
}

/** Add a reaction to an annotation comment on a document (po-1223, AC-RX-01). */
export async function addDocumentCommentReaction(
  caller: ActingCaller,
  nodeId: string,
  threadId: string | null,
  rawCommentId: unknown,
  rawEmoji: unknown,
): Promise<DocumentCommentReactionResult> {
  const emoji = parseEmoji(rawEmoji);
  await assertCanReactToDocument(caller, nodeId);
  takeOrRefuse(`chat-react:${caller.userId}`, REACTION_LIMIT, "reactions");
  const row = await locateDocumentComment(caller, nodeId, threadId, rawCommentId);
  if (row.deleted_at) throw new ConflictError("This comment was deleted.");
  const db = getDb();
  const counts = (await db.get(
    `SELECT CAST(COUNT(*) AS INTEGER) AS total,
            CAST(SUM(CASE WHEN user_id = ? THEN 1 ELSE 0 END) AS INTEGER) AS mine,
            CAST(SUM(CASE WHEN user_id = ? AND emoji = ? THEN 1 ELSE 0 END) AS INTEGER) AS same
       FROM message_reactions WHERE comment_id = ?`,
    [caller.userId, caller.userId, emoji, row.id],
  )) as { total: number | string; mine: number | string | null; same: number | string | null };
  if (!Number(counts.same)) {
    if (Number(counts.mine) >= MAX_REACTIONS_PER_PERSON) {
      throw new ValidationError(`You have reacted to this comment with ${MAX_REACTIONS_PER_PERSON} different emojis already — remove one first.`);
    }
    if (Number(counts.total) >= MAX_REACTIONS_PER_MESSAGE) {
      throw new ValidationError(`This comment has ${MAX_REACTIONS_PER_MESSAGE} reactions already.`);
    }
  }
  await db.run(
    `INSERT INTO message_reactions (nest_id, node_id, thread_id, comment_id, version, emoji, user_id, author, client_json, created_at)
     VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?, ${nowMsExpr(db)})
     ON CONFLICT (comment_id, emoji, user_id) WHERE comment_id IS NOT NULL DO NOTHING`,
    [caller.nestId, row.node_id, row.thread_id, row.id, emoji, caller.userId, caller.userEmail, serializeClient(caller.client)],
  );
  return { comment_id: row.id, reactions: (await reactionsFor(caller.userId, [row.id])).get(row.id) ?? [] };
}

/** Remove the caller's reaction from a document annotation comment (po-1223). */
export async function removeDocumentCommentReaction(
  caller: ActingCaller,
  nodeId: string,
  threadId: string | null,
  rawCommentId: unknown,
  rawEmoji: unknown,
): Promise<DocumentCommentReactionResult> {
  const emoji = parseEmoji(rawEmoji);
  await assertCanReactToDocument(caller, nodeId);
  takeOrRefuse(`chat-react:${caller.userId}`, REACTION_LIMIT, "reactions");
  const row = await locateDocumentComment(caller, nodeId, threadId, rawCommentId);
  await getDb().run(
    "DELETE FROM message_reactions WHERE comment_id = ? AND emoji = ? AND user_id = ?",
    [row.id, emoji, caller.userId],
  );
  return { comment_id: row.id, reactions: (await reactionsFor(caller.userId, [row.id])).get(row.id) ?? [] };
}

async function assertCanReactToStreamPost(caller: ActingCaller, nodeId: string, version: number): Promise<void> {
  if (!Number.isInteger(version) || version < 1) throw new ValidationError("version must be a positive integer.");
  if (!(await mayOpen(caller, nodeId))) throw new NotFoundError("Stream post not found");
  if (await isArchivedForCaller(caller.nestId, nodeId, caller.userEmail)) {
    throw new NotFoundError("Stream post not found");
  }
  const { storage } = await engineCache.get(caller.nestId);
  if (!(await canReadVersionNumber(caller.nestId, nodeId, caller.userId, caller.userEmail, version, storage))) {
    throw new NotFoundError("Stream post not found");
  }
  if (await isPublicReader(caller.nestId, caller.userId)) throw new ForbiddenError(PUBLIC_READER_REFUSAL);
}

/** Add a reaction to a document stream post (`${nestId}:${nodeId}@${version}`) (po-1223, AC-RX-02). */
export async function addStreamPostReaction(
  caller: ActingCaller,
  nodeId: string,
  version: number,
  rawEmoji: unknown,
): Promise<StreamReactionResult> {
  const emoji = parseEmoji(rawEmoji);
  await assertCanReactToStreamPost(caller, nodeId, version);
  takeOrRefuse(`chat-react:${caller.userId}`, REACTION_LIMIT, "reactions");
  const db = getDb();
  const counts = (await db.get(
    `SELECT CAST(COUNT(*) AS INTEGER) AS total,
            CAST(SUM(CASE WHEN user_id = ? THEN 1 ELSE 0 END) AS INTEGER) AS mine,
            CAST(SUM(CASE WHEN user_id = ? AND emoji = ? THEN 1 ELSE 0 END) AS INTEGER) AS same
       FROM message_reactions
      WHERE comment_id IS NULL AND nest_id = ? AND node_id = ? AND version = ?`,
    [caller.userId, caller.userId, emoji, caller.nestId, nodeId, version],
  )) as { total: number | string; mine: number | string | null; same: number | string | null };
  if (!Number(counts.same)) {
    if (Number(counts.mine) >= MAX_REACTIONS_PER_PERSON) {
      throw new ValidationError(`You have reacted to this post with ${MAX_REACTIONS_PER_PERSON} different emojis already — remove one first.`);
    }
    if (Number(counts.total) >= MAX_REACTIONS_PER_MESSAGE) {
      throw new ValidationError(`This post has ${MAX_REACTIONS_PER_MESSAGE} reactions already.`);
    }
  }
  await db.run(
    `INSERT INTO message_reactions (nest_id, node_id, thread_id, comment_id, version, emoji, user_id, author, client_json, created_at)
     VALUES (?, ?, NULL, NULL, ?, ?, ?, ?, ?, ${nowMsExpr(db)})
     ON CONFLICT (nest_id, node_id, version, emoji, user_id) WHERE comment_id IS NULL AND version IS NOT NULL DO NOTHING`,
    [caller.nestId, nodeId, version, emoji, caller.userId, caller.userEmail, serializeClient(caller.client)],
  );
  const itemId = `${caller.nestId}:${nodeId}@${version}`;
  const map = await streamReactionsFor(caller.userId, [{ nestId: caller.nestId, nodeId, version }]);
  return { item_id: itemId, reactions: map.get(itemId) ?? [] };
}

/** Remove the caller's reaction from a document stream post (po-1223). */
export async function removeStreamPostReaction(
  caller: ActingCaller,
  nodeId: string,
  version: number,
  rawEmoji: unknown,
): Promise<StreamReactionResult> {
  const emoji = parseEmoji(rawEmoji);
  await assertCanReactToStreamPost(caller, nodeId, version);
  takeOrRefuse(`chat-react:${caller.userId}`, REACTION_LIMIT, "reactions");
  await getDb().run(
    `DELETE FROM message_reactions
      WHERE comment_id IS NULL AND nest_id = ? AND node_id = ? AND version = ? AND emoji = ? AND user_id = ?`,
    [caller.nestId, nodeId, version, emoji, caller.userId],
  );
  const itemId = `${caller.nestId}:${nodeId}@${version}`;
  const map = await streamReactionsFor(caller.userId, [{ nestId: caller.nestId, nodeId, version }]);
  return { item_id: itemId, reactions: map.get(itemId) ?? [] };
}
