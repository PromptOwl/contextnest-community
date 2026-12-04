/**
 * Reactions on a comment on a document (PO-1223). The store, the emoji rule,
 * the caps and the rate limit are the channel ones (channels/reactions.ts);
 * only the access rule differs: whoever can read the document may react, the
 * same read-tier bar as commenting. The caller checks node access first.
 */
import { getDb } from "../db/client.js";
import { isChannelNode } from "../channels/channel-node.js";
import { isConversationId } from "../chat/containers.js";
import { REACTION_LIMIT, takeOrRefuse, type ActingCaller } from "../channels/message-access.js";
import { reactionsFor } from "../channels/message-extras.js";
import { dropReaction, parseEmoji, storeReaction, type ReactionResult } from "../channels/reactions.js";
import { ConflictError, NotFoundError } from "../shared/errors.js";
import type { CommentAddress } from "./comment-edits.js";
import type { AnnotationThread } from "./types.js";

async function isDocumentNode(nestId: string, nodeId: string): Promise<boolean> {
  return !isConversationId(nodeId) && !(await isChannelNode(nestId, nodeId));
}

/**
 * A comment on a document of this nest, found by its id or, for the opening
 * comment, by its thread id (as channel messages are). null when it is not
 * there, is deleted, or sits in a channel or conversation.
 */
export async function findDocumentComment(nestId: string, rawId: unknown): Promise<CommentAddress | null> {
  const id = typeof rawId === "string" ? rawId.trim() : "";
  if (!id || id.length > 100) return null;
  const row = (await getDb().get(
    `SELECT c.id, c.thread_id, t.node_id FROM annotation_comments c
       JOIN annotation_threads t ON t.id = c.thread_id
      WHERE (c.id = ? OR t.id = ?) AND t.nest_id = ? AND c.deleted_at IS NULL
      ORDER BY CASE WHEN c.id = ? THEN 0 ELSE 1 END, c.created_at ASC, c.id ASC
      LIMIT 1`,
    [id, id, nestId, id],
  )) as { id: string; thread_id: string; node_id: string } | undefined;
  if (!row || !(await isDocumentNode(nestId, row.node_id))) return null;
  return { nodeId: row.node_id, threadId: row.thread_id, commentId: row.id };
}

/** The threads with each comment's reactions as this reader sees them. One
 *  batched read for the whole document. */
export async function withReactions(threads: AnnotationThread[], viewerUserId: string): Promise<AnnotationThread[]> {
  const ids = threads.flatMap((t) => t.comments.map((c) => c.id));
  const byComment = await reactionsFor(viewerUserId, ids);
  return threads.map((t) => ({
    ...t,
    comments: t.comments.map((c) => ({ ...c, reactions: c.deleted ? [] : byComment.get(c.id) ?? [] })),
  }));
}

/** Add (`on`) or remove the caller's reaction on a live document comment. */
export async function reactToComment(
  caller: ActingCaller,
  at: CommentAddress,
  rawEmoji: unknown,
  on: boolean,
): Promise<ReactionResult> {
  const emoji = parseEmoji(rawEmoji);
  if (!(await isDocumentNode(caller.nestId, at.nodeId))) {
    throw new ConflictError("React to a channel message through the channel's messages route.");
  }
  takeOrRefuse(`chat-react:${caller.userId}`, REACTION_LIMIT, "reactions");
  const row = (await getDb().get(
    `SELECT c.id FROM annotation_comments c
       JOIN annotation_threads t ON t.id = c.thread_id
      WHERE c.id = ? AND t.id = ? AND t.nest_id = ? AND t.node_id = ? AND c.deleted_at IS NULL`,
    [at.commentId, at.threadId, caller.nestId, at.nodeId],
  )) as { id: string } | undefined;
  if (!row) throw new NotFoundError("Comment not found");
  const target = { nestId: caller.nestId, ...at };
  if (on) await storeReaction(caller, target, emoji);
  else await dropReaction(caller, at.commentId, emoji);
  return {
    message_id: at.commentId,
    reactions: (await reactionsFor(caller.userId, [at.commentId])).get(at.commentId) ?? [],
  };
}
