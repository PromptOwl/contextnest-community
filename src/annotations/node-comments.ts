/**
 * Leaving a comment in the flat REST shape (POST …/comments). It is stored as
 * an annotation thread, like every other comment (po-2169).
 */

import { createComment } from "../governance/comment-service.js";
import { notifyComment } from "../governance/mention-notify.js";
import { ValidationError } from "../shared/errors.js";
import type { Comment } from "../governance/types.js";

/** Leave a comment (REST POST …/comments) and fan it out: @mentions, watchers and reviewer stewards. An empty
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
