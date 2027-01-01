import { Hono } from "hono";
import { v4 as uuid } from "uuid";
import type { AuthEnv } from "../auth/middleware.js";
import { NotFoundError, ValidationError } from "../shared/errors.js";
import { applyArtifactSandboxHeaders } from "../shared/artifact-sandbox.js";
import { injectArtifactBridge } from "../shared/artifact-bridge.js";
import { resolveCallerEmail, canReadNode, canReadVersionNumber } from "../governance/access-guard.js";
import { engineCache } from "../nodes/engine.js";
import {
  createThread,
  addComment,
  setThreadStatus,
  listThreads,
  syncAnnotationsNode,
  readArtifact,
  versionParam,
  AWAITING_REVIEW_HTML,
  resolveHostedNodeId,
} from "./service.js";
import { deleteComment, editComment } from "./comment-edits.js";
import { addDocumentCommentReaction, removeDocumentCommentReaction } from "../channels/reactions.js";
import { ARTIFACT_NODE_TYPE, type AnnotationAnchor } from "./types.js";
import { isArchivedForCaller } from "../nodes/service.js";
import { requestBaseUrl } from "../shared/base-url.js";
import { attributeRequest } from "../shared/client-metadata.js";
import { channelPostRefusal, isNestMember } from "../channels/channel-service.js";
import { messageClient } from "../channels/message-meta.js";
import { fanOutPostedMessage } from "../channels/post-message.js";
import { inviteFields } from "../mentions/invite-offer.js";
import { attachmentsFor, parseAttachmentIds } from "../chat/attachments.js";
import { isChannelNode } from "../channels/channel-node.js";

/**
 * Routes for hosted-artifact annotations + sandboxed serving.
 *
 * Mounted at /nests/:nestId/nodes (BEFORE the greedy nodeRoutes catch-all).
 * Annotating is a READ-tier collaboration action: the per-nest middleware in
 * app.ts (isAnnotationAction) deliberately admits these POSTs at read so a
 * read-only reviewer can comment. Each handler therefore enforces node
 * read-access itself, so you can't annotate a node you can't see.
 *
 * On a channel node (agent team stream) the same routes are how people post,
 * and `channelPostRefusal` narrows them to people added to the nest; a
 * visibility-only reader never passes `canReadNode` for a channel at all.
 *
 * Posting answers `{ thread, comment_id, mentions }`: the message's id, and
 * what each @name in it reached (channels/post-message.ts).
 */
export const annotationRoutes = new Hono<AuthEnv>();

function getNodeId(c: any): string {
  const raw = c.req.param("nodeId") as string;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * The text and files of a post or reply. A chat message may be files alone
 * (PO-2017); a comment on a document is text and takes no file.
 */
async function messageInput(nestId: string, nodeId: string, input: { body?: unknown; attachments?: unknown }): Promise<{ body: string; ids: string[] }> {
  const body = typeof input.body === "string" ? input.body : "";
  const ids = parseAttachmentIds(input.attachments);
  if (ids.length && !nodeId.startsWith("nodes/conversations/") && !(await isChannelNode(nestId, nodeId))) {
    throw new ValidationError("Files can be attached to chat messages only, not to a comment on a document.");
  }
  if (!body.trim() && !ids.length) throw new ValidationError("body is required");
  return { body, ids };
}

/** `attachments` in the answer to a post that sent some. */
async function sentFiles(ids: string[], commentId: string) {
  return ids.length ? { attachments: (await attachmentsFor([commentId])).get(commentId) ?? [] } : {};
}

// GET /nests/:nestId/nodes/:nodeId/annotations — list threads
annotationRoutes.get("/:nodeId{.+}/annotations", async (c) => {
  const nestId = c.req.param("nestId")!;
  const nodeId = getNodeId(c);
  const userId = c.get("userId");
  const userEmail = await resolveCallerEmail(userId);
  if (!(await canReadNode(nestId, nodeId, userId, userEmail))) {
    return c.json({ error: "Access denied" }, 403);
  }
  if (await isArchivedForCaller(nestId, nodeId, userEmail)) throw new NotFoundError("Node not found");
  // Which view an app comment came through: for people added to the nest.
  return c.json({ threads: await listThreads(nestId, nodeId, { viaView: !!userId && (await isNestMember(nestId, userId)), viewerUserId: userId }) });
});

// POST /nests/:nestId/nodes/:nodeId/annotations — create a thread (anchored or whole-artifact)
annotationRoutes.post("/:nodeId{.+}/annotations", async (c) => {
  const nestId = c.req.param("nestId")!;
  const nodeId = getNodeId(c);
  const userId = c.get("userId");
  const userEmail = await resolveCallerEmail(userId);
  if (!(await canReadNode(nestId, nodeId, userId, userEmail))) {
    return c.json({ error: "Access denied" }, 403);
  }

  const input = await c.req.json<{
    body?: string;
    anchor?: Partial<AnnotationAnchor> | null;
    snapshotVersion?: number | null;
    attachments?: unknown;
    client?: unknown;
  }>();
  const { body, ids } = await messageInput(nestId, nodeId, input);

  // A channel takes posts from people added to the nest only (and refuses an
  // @channel the nest is too big for, before anything is written).
  const refusal = await channelPostRefusal(nestId, nodeId, userId, userEmail, body);
  if (refusal) return c.json({ error: refusal.error }, refusal.status);

  const thread = await createThread(
    nestId,
    nodeId,
    {
      body,
      anchor: (input.anchor as AnnotationAnchor) ?? null,
      snapshotVersion: input.snapshotVersion ?? null,
    },
    userEmail,
    // Who wrote it on the person's behalf, when the caller says so — the
    // channel timeline's "<agent>, on behalf of <human>". A bare key label is
    // kept beside it, not shown as an agent (message-meta.ts).
    messageClient(attributeRequest(c, input.client), input.client, c.get("apiKeyLabel")),
    { ids, userId },
  );
  const posted = await fanOutPostedMessage({
    nestId,
    nodeId,
    thread,
    isReply: false,
    body,
    authorEmail: userEmail,
    authorUserId: userId,
    baseUrl: requestBaseUrl(c.req.url),
  });
  return c.json({ thread, comment_id: posted.comment_id, ...(await sentFiles(ids, thread.comments[0].id)), mentions: posted.mentions, ...inviteFields(posted.invite) }, 201);
});

// POST /nests/:nestId/nodes/:nodeId/annotations/:threadId/comments — reply.
// The handler body is exported: RegExpRouter's greedy param merge routes this
// URL shape to the governance POST /:nodeId{.+}/comments route (the greedy
// nodeId swallows "…/annotations/<threadId>"), which detects the shape and
// delegates here. The direct registration below still serves routers that
// match it natively.
export async function handleAnnotationReply(
  c: any,
  nodeId: string,
  threadId: string,
): Promise<Response> {
  const nestId = c.req.param("nestId")!;
  const userId = c.get("userId");
  const userEmail = await resolveCallerEmail(userId);
  if (!(await canReadNode(nestId, nodeId, userId, userEmail))) {
    return c.json({ error: "Access denied" }, 403);
  }

  const input = (await c.req.json()) as { body?: string; attachments?: unknown; client?: unknown };
  const { body, ids } = await messageInput(nestId, nodeId, input);

  const refusal = await channelPostRefusal(nestId, nodeId, userId, userEmail, body);
  if (refusal) return c.json({ error: refusal.error }, refusal.status);

  const commentId = uuid();
  // addComment also reopens the thread when it was resolved.
  const thread = await addComment(
    nestId,
    nodeId,
    threadId,
    userEmail,
    body,
    messageClient(attributeRequest(c, input.client), input.client, c.get("apiKeyLabel")),
    commentId,
    { ids, userId },
  );
  // @mentions in the reply; on a document also everyone already in the
  // thread, its watchers and reviewer stewards.
  const posted = await fanOutPostedMessage({
    nestId,
    nodeId,
    thread,
    isReply: true,
    body,
    authorEmail: userEmail,
    authorUserId: userId,
    baseUrl: requestBaseUrl(c.req.url),
  });
  return c.json({ thread, comment_id: posted.comment_id, ...(await sentFiles(ids, commentId)), mentions: posted.mentions, ...inviteFields(posted.invite) });
}

annotationRoutes.post("/:nodeId{.+}/annotations/:threadId/comments", async (c) =>
  handleAnnotationReply(c, getNodeId(c), c.req.param("threadId")!),
);

// POST /nests/:nestId/nodes/:nodeId/annotations/:threadId/comments/:commentId/{edit,delete}
// The author's own comment (po-1229). POST, not PATCH/DELETE: those verbs on
// /nodes/** are write-tier document changes, and commenting is read tier.
for (const action of ["edit", "delete"] as const) {
  annotationRoutes.post(`/:nodeId{.+}/annotations/:threadId/comments/:commentId/${action}`, async (c) => {
    const nestId = c.req.param("nestId")!;
    const nodeId = getNodeId(c);
    const userId = c.get("userId");
    const userEmail = await resolveCallerEmail(userId);
    if (!(await canReadNode(nestId, nodeId, userId, userEmail))) {
      return c.json({ error: "Access denied" }, 403);
    }
    const input = await c.req
      .json<{ body?: unknown; client?: unknown }>()
      .catch((): { body?: unknown; client?: unknown } => ({}));
    const caller = {
      nestId,
      userId,
      userEmail,
      client: messageClient(attributeRequest(c, input.client), input.client, c.get("apiKeyLabel")),
    };
    const at = { nodeId, threadId: c.req.param("threadId")!, commentId: c.req.param("commentId")! };
    if (action === "edit") await editComment(caller, at, input.body, requestBaseUrl(c.req.url));
    else await deleteComment(caller, at);
    const thread = (await listThreads(nestId, nodeId, { viewerUserId: userId })).find((t) => t.id === at.threadId) ?? null;
    return c.json({ thread });
  });
}

// POST /nests/:nestId/nodes/:nodeId/annotations/:threadId/comments/:commentId/reactions
// POST /nests/:nestId/nodes/:nodeId/annotations/:threadId/comments/:commentId/reactions/remove
// React or unreact on a document annotation comment (po-1223, AC-RX-01).
// POST (not DELETE) so commenting/reacting stays at read tier like edit/delete.
// Someone who can't open the document gets 404, so a stranger can't tell it exists; an
// org or public reader gets 403. A chat message is 404: channels have their own route.
for (const [path, act] of [
  ["reactions", addDocumentCommentReaction],
  ["reactions/remove", removeDocumentCommentReaction],
] as const) {
  annotationRoutes.post(`/:nodeId{.+}/annotations/:threadId/comments/:commentId/${path}`, async (c) => {
    const userId = c.get("userId");
    const input = await c.req
      .json<{ emoji?: unknown; client?: unknown }>()
      .catch((): { emoji?: unknown; client?: unknown } => ({}));
    const caller = {
      nestId: c.req.param("nestId")!,
      userId,
      userEmail: await resolveCallerEmail(userId),
      client: messageClient(attributeRequest(c, input.client), input.client, c.get("apiKeyLabel")),
    };
    return c.json(await act(caller, getNodeId(c), c.req.param("threadId")!, c.req.param("commentId")!, input.emoji));
  });
}

// POST /nests/:nestId/nodes/:nodeId/annotations/:threadId/resolve
annotationRoutes.post("/:nodeId{.+}/annotations/:threadId/resolve", async (c) => {
  const nestId = c.req.param("nestId")!;
  const nodeId = getNodeId(c);
  const threadId = c.req.param("threadId")!;
  const userId = c.get("userId");
  const userEmail = await resolveCallerEmail(userId);
  if (!(await canReadNode(nestId, nodeId, userId, userEmail))) {
    return c.json({ error: "Access denied" }, 403);
  }
  const refusal = await channelPostRefusal(nestId, nodeId, userId, userEmail);
  if (refusal) return c.json({ error: refusal.error }, refusal.status);

  const thread = await setThreadStatus(nestId, nodeId, threadId, "resolved", userEmail);
  await syncAnnotationsNode(nestId, nodeId, userEmail);
  return c.json({ thread });
});

// POST /nests/:nestId/nodes/:nodeId/annotations/:threadId/reopen
annotationRoutes.post("/:nodeId{.+}/annotations/:threadId/reopen", async (c) => {
  const nestId = c.req.param("nestId")!;
  const nodeId = getNodeId(c);
  const threadId = c.req.param("threadId")!;
  const userId = c.get("userId");
  const userEmail = await resolveCallerEmail(userId);
  if (!(await canReadNode(nestId, nodeId, userId, userEmail))) {
    return c.json({ error: "Access denied" }, 403);
  }
  const refusal = await channelPostRefusal(nestId, nodeId, userId, userEmail);
  if (refusal) return c.json({ error: refusal.error }, refusal.status);

  const thread = await setThreadStatus(nestId, nodeId, threadId, "open", userEmail);
  await syncAnnotationsNode(nestId, nodeId, userEmail);
  return c.json({ thread });
});

// GET /nests/:nestId/nodes/:nodeId/hosted — serve the artifact HTML, sandboxed.
// The `sandbox` CSP directive forces an opaque origin (no access to host
// cookies/storage) even when embedded or opened directly. Scripts run, but
// can't reach the nest's session. Self-hosted contains blast radius further.
annotationRoutes.get("/:nodeId{.+}/hosted", async (c) => {
  const nestId = c.req.param("nestId")!;
  // Resolved BEFORE the access check, so the gate always sees the real id.
  const nodeId = await resolveHostedNodeId(nestId, getNodeId(c));
  const userId = c.get("userId");
  const userEmail = await resolveCallerEmail(userId);
  if (!(await canReadNode(nestId, nodeId, userId, userEmail))) {
    return c.json({ error: "Access denied" }, 403);
  }

  // Optional ?v=N pins a frozen snapshot; otherwise the approved version.
  const version = versionParam(c.req.query("v"));
  // A pinned snapshot is a read of that version (PO-1465): a visibility-only
  // reader may pin only a version the version list shows them.
  if (
    version !== undefined &&
    !(await canReadVersionNumber(nestId, nodeId, userId, userEmail, version, (await engineCache.get(nestId)).storage))
  ) {
    return c.json({ error: "Version not found" }, 404);
  }

  // readArtifact serves only a release (PO-1925): a draft `v` is refused, and
  // a page never approved runs nothing — it says it is waiting for review.
  const { html, version: served, type, refused } = await readArtifact(
    nestId,
    nodeId,
    version,
  );
  // Only genuine artifact nodes render through the HTML host path. A live doc
  // of another kind (ordinary markdown) is not served as HTML. When the live
  // doc is gone (type === null) we still serve the reconstructed snapshot.
  if (type !== null && type !== ARTIFACT_NODE_TYPE) {
    return c.json({ error: "Not a hosted artifact" }, 404);
  }
  if (version !== undefined && refused === "version_not_approved") return c.json({ error: "Version not found" }, 404);
  // Same URL swaps waiting page → approved page on approval: never cache.
  c.header("Cache-Control", "private, no-store");
  if (html === null) {
    applyArtifactSandboxHeaders(c);
    return c.html(AWAITING_REVIEW_HTML, 404);
  }
  // Strict, self-contained CSP — shared with the node `?format=raw` artifact
  // path so the sandbox policy can't drift between the two HTML-serving
  // surfaces. See src/shared/artifact-sandbox.ts for the full rationale.
  applyArtifactSandboxHeaders(c);
  if (served != null) c.header("X-Artifact-Snapshot", String(served));
  // ?embed=1 — the in-app viewer's iframe: append the place/highlight bridge
  // (see src/shared/artifact-bridge.ts). Everyone else gets the bytes as-is.
  // Exactly "1" on purpose: an internal flag only the viewer sends, so any
  // other value (embed=true, embed=) serves the plain page rather than guess.
  return c.html(c.req.query("embed") === "1" ? injectArtifactBridge(html) : html);
});
