/**
 * Flat comments (REST POST …/comments) as threads agents can act on (PO-2076).
 * The reads are listComments / listCommentThreads in governance/comment-service.ts;
 * a flat thread's id is its top comment's id.
 */

import { createComment, getComment } from "../governance/comment-service.js";
import { notifyComment } from "../governance/mention-notify.js";
import { ValidationError } from "../shared/errors.js";
import type { Comment } from "../governance/types.js";
import { getThread } from "./service.js";

/** A thread id that names a flat comment: its top comment,
 *  when that is on this node and starts a thread; null otherwise. */
export async function flatThreadRoot(nestId: string, nodeId: string, threadId: string): Promise<Comment | null> {
  const c = await getComment(threadId);
  return c && c.nestId === nestId && c.nodeId === nodeId && !c.parentId ? c : null;
}

/** The node a thread id belongs to, in this nest: an annotation thread's, or
 *  a flat thread's (its top comment's); null when it is neither. */
export async function threadNodeId(nestId: string, threadId: string): Promise<string | null> {
  const t = await getThread(threadId);
  if (t) return t.nestId === nestId ? t.nodeId : null;
  const c = await getComment(threadId);
  return c && c.nestId === nestId && !c.parentId ? c.nodeId : null;
}

/** Leave a flat comment (REST POST …/comments, and an MCP reply in a flat
 *  thread) and fan it out: @mentions, watchers and reviewer stewards. An empty
 *  body or a parent not on this node is a ValidationError. */
export async function postFlatComment(params: {
  nestId: string;
  nodeId: string;
  author: string;
  body: string;
  version?: number;
  anchor?: { start?: number; end?: number; text?: string };
  parentId?: string;
  baseUrl?: string;
}): Promise<Comment> {
  let comment: Comment;
  try {
    comment = await createComment(params);
  } catch (err) {
    throw new ValidationError(err instanceof Error ? err.message : String(err));
  }
  // Outside the try: the fan-out swallows its own failures, and a
  // notification problem is not a bad request.
  await notifyComment({
    nestId: params.nestId,
    nodeId: params.nodeId,
    body: comment.body,
    actorEmail: params.author,
    baseUrl: params.baseUrl,
  });
  return comment;
}
