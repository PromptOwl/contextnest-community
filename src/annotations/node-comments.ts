/**
 * The comments of a node — one read, for every surface (PO-2076).
 *
 * A node's comments live in two stores. The annotation threads
 * (annotation_threads / annotation_comments) are what the web UI's comments
 * panel, the channels and MCP context_comment write. The older flat store
 * (`comments`, governance/comment-service.ts) is what REST POST …/comments
 * still writes. Each surface used to read only one of them, so a comment left
 * on one never reached the other: the factory app (MCP) saw none of the gate
 * comments its agents posted over REST.
 *
 * `readNodeComments` is the one read REST GET …/comments and MCP
 * context_comments both call. It carries the one access gate too, so the two
 * surfaces cannot drift apart on who sees what:
 *   - canReadNode (which already answers no to a server admin who is not a
 *     member, for chat, and to a reader of a never-approved draft),
 *   - archived and not the caller's to restore → gone,
 *   - a channel or a conversation while the nest's chat is off → gone.
 *
 * Two pure views shape the result for each surface: `asThreads` (MCP, and the
 * UI's thread shape; a flat comment and its replies become one whole-document
 * thread) and `asFlatComments` (REST's flat Comment list, where an annotation
 * thread's opening message is the root and the rest are its replies).
 *
 * Follow-up, not done here: fold the flat store into the annotation tables
 * with a migration (SQLite + Postgres) and point REST POST/resolve at them, so
 * there is one table, and the UI's panel shows the older rows too.
 */

import { canReadNode } from "../governance/access-guard.js";
import { listComments } from "../governance/comment-service.js";
import type { Comment } from "../governance/types.js";
import { isArchivedForCaller } from "../nodes/service.js";
import { isChannelNode } from "../channels/channel-node.js";
import { isConversationId } from "../chat/containers.js";
import { nestChatEnabled } from "../chat/settings.js";
import { listThreads } from "./service.js";
import type { AnnotationThread, ThreadStatus } from "./types.js";

export interface NodeComments {
  /** Annotation threads, as listThreads returns them. */
  threads: AnnotationThread[];
  /** Rows of the older flat comment store, chronological. */
  flat: Comment[];
}

/**
 * The caller's view of a node's comments, or why there is none:
 * "unreadable" (no read access: answered like a node with no comments, or a
 * miss) and "gone" (archived for this caller, or chat that is off).
 */
export async function readNodeComments(
  nestId: string,
  nodeId: string,
  caller: { userId: string; userEmail: string },
): Promise<NodeComments | "unreadable" | "gone"> {
  if (!(await canReadNode(nestId, nodeId, caller.userId, caller.userEmail))) return "unreadable";
  if (await isArchivedForCaller(nestId, nodeId, caller.userEmail)) return "gone";
  const chat = isConversationId(nodeId) || (await isChannelNode(nestId, nodeId));
  if (chat && !(await nestChatEnabled(nestId))) return "gone";
  const [threads, flat] = await Promise.all([listThreads(nestId, nodeId), listComments(nestId, nodeId)]);
  return { threads, flat };
}

/** Every comment as a thread, oldest first. A flat comment and its replies
 *  (at any depth) are one thread under the top comment's id; a highlighted
 *  span becomes the thread's quote, else it is a whole-document thread. */
export function asThreads(nc: NodeComments): AnnotationThread[] {
  const byId = new Map(nc.flat.map((c) => [c.id, c]));
  const rootOf = (c: Comment): Comment => {
    const seen = new Set<string>();
    let at = c;
    while (at.parentId && byId.has(at.parentId) && !seen.has(at.id)) {
      seen.add(at.id);
      at = byId.get(at.parentId)!;
    }
    return at;
  };
  const projected = new Map<string, AnnotationThread>();
  for (const c of nc.flat) {
    const root = rootOf(c);
    let t = projected.get(root.id);
    if (!t) {
      t = {
        id: root.id,
        nestId: root.nestId,
        nodeId: root.nodeId,
        snapshotVersion: root.version ?? null,
        anchor: root.anchor?.text ? { quote: root.anchor.text, before: "", after: "" } : null,
        status: root.status,
        createdBy: root.author,
        createdAt: root.createdAt,
        resolvedBy: root.resolvedBy ?? null,
        resolvedAt: root.resolvedAt ?? null,
        comments: [],
      };
      projected.set(root.id, t);
    }
    t.comments.push({ id: c.id, author: c.author, body: c.body, createdAt: c.createdAt });
  }
  // Both stores write "YYYY-MM-DD HH:MM:SS[.fff]" UTC, so text order is time order.
  return [...nc.threads, ...projected.values()].sort((a, b) =>
    a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0,
  );
}

/** Every comment in REST's flat shape, oldest first. Flat rows are returned
 *  as stored; an annotation thread's opening message is a root carrying the
 *  thread's anchor and status, and the rest reply to it. */
export function asFlatComments(nc: NodeComments, status?: ThreadStatus): Comment[] {
  const fromThreads: Comment[] = nc.threads.flatMap((t) => {
    const rootId = t.comments[0]?.id;
    return t.comments.map((m, i) => ({
      id: m.id,
      nestId: t.nestId,
      nodeId: t.nodeId,
      ...(t.snapshotVersion != null ? { version: t.snapshotVersion } : {}),
      ...(i === 0 && t.anchor?.quote ? { anchor: { text: t.anchor.quote } } : {}),
      ...(i > 0 && rootId ? { parentId: rootId } : {}),
      author: m.author,
      body: m.body,
      status: t.status,
      createdAt: m.createdAt,
      ...(t.resolvedBy ? { resolvedBy: t.resolvedBy } : {}),
      ...(t.resolvedAt ? { resolvedAt: t.resolvedAt } : {}),
    }));
  });
  return [...nc.flat, ...fromThreads]
    .filter((c) => !status || c.status === status)
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
}
