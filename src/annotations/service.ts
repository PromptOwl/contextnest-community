/**
 * Annotation service — the structured source of truth (SQLite), plus the
 * projection that re-materializes a node's threads into a derived markdown node
 * the nest/MCP already pulls. Deliberately separate from version-service: these
 * rows are never hash-chained.
 */

import { v4 as uuid } from "uuid";
import { getDb } from "../db/client.js";
import { nowMsExpr } from "../db/sql.js";
import { nowExpr } from "../db/sql.js";
import * as versions from "../governance/version-service.js";
import { isChannelNode } from "../channels/channel-node.js";
import { reactionsFor } from "../channels/message-extras.js";
import { engineCache } from "../nodes/engine.js";
import { createNode, updateNode, bodyOnly } from "../nodes/service.js";
import { isPublicReader } from "../shared/access.js";
import { ConflictError, NotFoundError } from "../shared/errors.js";
import { deserializeClient, serializeClient, type ClientMetadata } from "../shared/client-metadata.js";
import { clampAnchor, projectThreadsToMarkdown } from "./projection.js";
import { unwrapHtmlFence } from "../nodes/html-artifact.js";
import { workingCopyRuns } from "../nodes/readable-body.js";
import { ARTIFACT_NODE_TYPE } from "./types.js";
import type {
  AnnotationAnchor,
  AnnotationComment,
  AnnotationThread,
  CommentModerationStatus,
  CommentOrigin,
  CreateThreadInput,
  ThreadStatus,
} from "./types.js";

interface ThreadRow {
  id: string;
  nest_id: string;
  node_id: string;
  snapshot_version: number | null;
  anchor_json: string | null;
  status: ThreadStatus;
  created_by: string;
  created_at: string;
  resolved_by: string | null;
  resolved_at: string | null;
  moderation_status?: CommentModerationStatus;
  origin?: CommentOrigin;
}

interface CommentRow {
  id: string;
  thread_id: string;
  author: string;
  body: string;
  created_at: string;
  run_id: string | null;
  edited_at?: string | null;
  deleted_at?: string | null;
  client_json?: string | null;
  moderation_status?: CommentModerationStatus;
  origin?: CommentOrigin;
}

/** What a comment's stored `client` shows a nest member (`listThreads` with
 *  `viaView`): only `via_view`, the view a live app's bridge posted it from.
 *  The rest of the attribution is not returned on this list. */
function visibleClient(raw: string | null | undefined): { via_view: string } | undefined {
  const via = (deserializeClient(raw) as { via_view?: unknown } | undefined)?.via_view;
  return typeof via === "string" ? { via_view: via } : undefined;
}

/** A REST comment opens a thread under its own id, so on a tied timestamp
 *  that row comes first. */
async function loadComments(threadId: string, viaView = false): Promise<AnnotationComment[]> {
  const db = getDb();
  const rows = await db
    .all(
      "SELECT id, author, body, created_at, run_id, edited_at, deleted_at, client_json, moderation_status, origin FROM annotation_comments WHERE thread_id = ? ORDER BY created_at ASC, CASE WHEN id = thread_id THEN 0 ELSE 1 END, id ASC",
      [threadId],
    ) as Array<Omit<CommentRow, "thread_id">>;
  return rows.map((r) => {
    const client = viaView ? visibleClient(r.client_json) : undefined;
    return {
      id: r.id,
      author: r.author,
      body: r.body,
      createdAt: r.created_at,
      ...(client ? { client } : {}),
      ...(r.run_id ? { runId: r.run_id } : {}),
      ...(r.edited_at ? { editedAt: r.edited_at } : {}),
      ...(r.deleted_at ? { deleted: true as const } : {}),
      moderationStatus: (r.moderation_status ?? "approved") as CommentModerationStatus,
      origin: (r.origin ?? "member") as CommentOrigin,
    };
  });
}

async function rowToThread(row: ThreadRow, viaView = false): Promise<AnnotationThread> {
  let anchor: AnnotationAnchor | null = null;
  let offsets: AnnotationThread["offsets"];
  if (row.anchor_json) {
    try {
      const { start, end, ...stored } = JSON.parse(row.anchor_json) as AnnotationAnchor & { start?: unknown; end?: unknown };
      // Offsets with no quote can't be placed: a whole-document comment.
      anchor = stored.quote ? stored : null;
      if (typeof start === "number" && typeof end === "number") offsets = { start, end };
    } catch {
      anchor = null;
    }
  }
  return {
    id: row.id,
    nestId: row.nest_id,
    nodeId: row.node_id,
    snapshotVersion: row.snapshot_version,
    anchor,
    ...(offsets ? { offsets } : {}),
    status: row.status,
    createdBy: row.created_by,
    createdAt: row.created_at,
    resolvedBy: row.resolved_by,
    resolvedAt: row.resolved_at,
    moderationStatus: (row.moderation_status ?? "approved") as CommentModerationStatus,
    origin: (row.origin ?? "member") as CommentOrigin,
    comments: await loadComments(row.id, viaView),
  };
}

async function getThreadRow(threadId: string): Promise<ThreadRow | undefined> {
  return await getDb()
    .get("SELECT * FROM annotation_threads WHERE id = ?", [threadId]) as ThreadRow | undefined;
}

export async function getThread(threadId: string): Promise<AnnotationThread | null> {
  const row = await getThreadRow(threadId);
  return row ? await rowToThread(row) : null;
}

export interface NodeCommentCounts {
  count: number;
  open: number;
  comments: number;
  lastAt: string | null;
}

/**
 * Per-node comment counts for a whole nest — used to sort document lists by
 * "most comments", and for the Board card's comment badge, without N per-node
 * queries. `count` is THREADS (each a distinct discussion), `open` the
 * unresolved ones, `comments` every message in them; deleted messages are out.
 */
export async function countThreadsByNode(
  nestId: string,
): Promise<Record<string, NodeCommentCounts>> {
  const rows = (await getDb().all(
    `SELECT t.node_id,
              CAST(COUNT(DISTINCT t.id) AS INTEGER) AS count,
              CAST(COUNT(DISTINCT CASE WHEN t.status = 'open' THEN t.id END) AS INTEGER) AS open_count,
              CAST(COUNT(*) AS INTEGER) AS comments,
              MAX(t.created_at) AS last_at
         FROM annotation_threads t
         JOIN annotation_comments c ON c.thread_id = t.id AND c.deleted_at IS NULL
        WHERE t.nest_id = ? AND c.moderation_status = 'approved' AND t.moderation_status = 'approved'
        GROUP BY t.node_id`,
    [nestId],
  )) as Array<{ node_id: string; count: number; open_count: number; comments: number; last_at: string | null }>;
  const out: Record<string, NodeCommentCounts> = {};
  for (const r of rows) out[r.node_id] = { count: r.count, open: r.open_count, comments: r.comments, lastAt: r.last_at };
  return out;
}

/** `viaView`: show each comment's `client.via_view` — for nest members only
 *  (callers decide; off by default). `viewerUserId`: attach each comment's
 *  reactions as that person sees them (po-1223). */
export async function listThreads(
  nestId: string,
  nodeId: string,
  opts: { viaView?: boolean; viewerUserId?: string } = {},
): Promise<AnnotationThread[]> {
  const rows = await getDb()
    .all(
      "SELECT * FROM annotation_threads WHERE nest_id = ? AND node_id = ? ORDER BY created_at ASC, id ASC",
      [nestId, nodeId],
    ) as ThreadRow[];
  const threads = await Promise.all(rows.map((r) => rowToThread(r, !!opts.viaView)));
  // Attach reactions in one batched query when a viewer is known (po-1223).
  // Not for a public reader: the Stream hides reactions from them too.
  if (opts.viewerUserId && threads.length > 0 && !(await isPublicReader(nestId, opts.viewerUserId))) {
    const commentIds = threads.flatMap((t) => t.comments.map((c) => c.id));
    if (commentIds.length > 0) {
      const byComment = await reactionsFor(opts.viewerUserId, commentIds);
      for (const t of threads) {
        for (const c of t.comments) {
          c.reactions = c.deleted ? [] : byComment.get(c.id) ?? [];
        }
      }
    }
  }
  // A channel keeps a deleted message's place; on a document it is gone, and a
  // thread with nothing left goes with it.
  if (nodeId.startsWith("nodes/conversations/") || (await isChannelNode(nestId, nodeId))) return threads;
  return threads
    .map((t) => ({ ...t, comments: t.comments.filter((c) => !c.deleted) }))
    .filter((t) => t.comments.length > 0);
}

/** A public reader's comment waits for a steward; a member's does not. */
const initialStatus = (origin: CommentOrigin): CommentModerationStatus =>
  origin === "public_reader" ? "pending" : "approved";

export async function createThread(
  nestId: string,
  nodeId: string,
  input: CreateThreadInput,
  authorEmail: string,
  /** Caller attribution for the opening message (§9.4) — the agent label a
   *  channel timeline shows. A label, never an identity. */
  client?: ClientMetadata,
  origin: CommentOrigin = "member",
): Promise<AnnotationThread> {
  const body = (input.body ?? "").trim();
  if (!body) {
    throw new Error("comment body is required");
  }
  const db = getDb();
  const id = uuid();
  const anchor = clampAnchor(input.anchor);
  const snapshot =
    input.snapshotVersion ?? (await versions.getApprovedVersion(nestId, nodeId)) ?? null;
  const moderationStatus = initialStatus(origin);

  await db.transaction(async (tx) => {
    // created_at written explicitly, to the millisecond, rather than left to
    // the column default's second resolution — see nowMsExpr. Threads and
    // their comments are both ordered by it.
    await tx.run(
      `INSERT INTO annotation_threads
         (id, nest_id, node_id, snapshot_version, anchor_json, status, created_by, created_at, origin, moderation_status)
       VALUES (?, ?, ?, ?, ?, 'open', ?, ${nowMsExpr(db)}, ?, ?)`,
      [
        id,
        nestId,
        nodeId,
        snapshot,
        anchor ? JSON.stringify(anchor) : null,
        authorEmail,
        origin,
        moderationStatus,
      ],
    );
    await tx.run(
      `INSERT INTO annotation_comments (id, thread_id, author, body, created_at, client_json, origin, moderation_status)
       VALUES (?, ?, ?, ?, ${nowMsExpr(db)}, ?, ?, ?)`,
      [uuid(), id, authorEmail, body, serializeClient(client), origin, moderationStatus],
    );
  });

  return rowToThread((await getThreadRow(id))!);
}

/**
 * Load a thread and assert it belongs to the URL's nest+node. The route only
 * authorizes the URL node via `canReadNode`; without this check a caller with
 * read access to one node could mutate a thread in another nest/node just by
 * knowing its UUID (IDOR). Treat a scope mismatch as not-found so we don't leak
 * the existence of threads the caller can't see.
 */
async function getScopedThreadRow(
  threadId: string,
  nestId: string,
  nodeId: string,
): Promise<ThreadRow> {
  const row = await getThreadRow(threadId);
  if (!row || row.nest_id !== nestId || row.node_id !== nodeId) {
    throw new NotFoundError(`Thread not found: ${threadId}`);
  }
  return row;
}

export async function addComment(
  nestId: string,
  nodeId: string,
  threadId: string,
  authorEmail: string,
  body: string,
  /** See createThread. */
  client?: ClientMetadata,
  commentId: string = uuid(),
  origin: CommentOrigin = "member",
): Promise<AnnotationThread> {
  const trimmed = (body ?? "").trim();
  if (!trimmed) {
    throw new Error("comment body is required");
  }
  await getScopedThreadRow(threadId, nestId, nodeId);

  const moderationStatus = initialStatus(origin);
  const db = getDb();
  await db.transaction(async (tx) => {
    await tx.run(
      `INSERT INTO annotation_comments (id, thread_id, author, body, created_at, client_json, origin, moderation_status)
       VALUES (?, ?, ?, ?, ${nowMsExpr(db)}, ?, ?, ?)`,
      [commentId, threadId, authorEmail, trimmed, serializeClient(client), origin, moderationStatus],
    );
    // Only an approved reply reopens a resolved thread — a pending public
    // comment waiting for moderation must not alter thread state yet.
    if (moderationStatus === "approved") {
      await tx.run(
        "UPDATE annotation_threads SET status = 'open', resolved_by = NULL, resolved_at = NULL WHERE id = ? AND status = 'resolved'",
        [threadId],
      );
    }
  });

  return rowToThread((await getThreadRow(threadId))!);
}

/** Is this the comment that opened its thread? */
export async function isOpeningComment(threadId: string, commentId: string): Promise<boolean> {
  const first = (await getDb().get(
    "SELECT id FROM annotation_comments WHERE thread_id = ? ORDER BY created_at ASC, id ASC LIMIT 1",
    [threadId],
  )) as { id: string } | undefined;
  return first?.id === commentId;
}

/**
 * Approve or reject a public reader's comment. A thread takes the status of
 * the comment that opened it. Members' comments are not moderated.
 */
export async function moderateComment(params: {
  nestId: string;
  nodeId: string;
  threadId: string;
  commentId: string;
  decision: "approved" | "rejected";
  /** The text the moderator read; a different one now refuses the approval. */
  seenBody?: string;
  moderatedBy: string;
}): Promise<AnnotationThread> {
  await getScopedThreadRow(params.threadId, params.nestId, params.nodeId);
  const db = getDb();
  const row = (await db.get(
    "SELECT body, origin FROM annotation_comments WHERE id = ? AND thread_id = ? AND deleted_at IS NULL",
    [params.commentId, params.threadId],
  )) as { body: string; origin: CommentOrigin } | undefined;
  if (!row) throw new NotFoundError(`Comment not found: ${params.commentId}`);
  if (row.origin !== "public_reader") {
    throw new ConflictError("Only a public reader's comment can be approved or rejected.");
  }
  const isOpening = await isOpeningComment(params.threadId, params.commentId);

  await db.transaction(async (tx) => {
    const updated = await tx.run(
      `UPDATE annotation_comments
          SET moderation_status = ?, moderated_by = ?, moderated_at = ${nowExpr(db)}
        WHERE id = ? AND body = ? AND deleted_at IS NULL`,
      [params.decision, params.moderatedBy, params.commentId, params.seenBody ?? row.body],
    );
    if (updated.changes === 0) {
      throw new ConflictError("This comment changed since you read it. Reload and decide again.");
    }
    if (isOpening) {
      await tx.run(
        "UPDATE annotation_threads SET moderation_status = ? WHERE id = ?",
        [params.decision, params.threadId],
      );
    } else if (params.decision === "approved") {
      await tx.run(
        "UPDATE annotation_threads SET status = 'open', resolved_by = NULL, resolved_at = NULL WHERE id = ? AND status = 'resolved'",
        [params.threadId],
      );
    }
  });

  return rowToThread((await getThreadRow(params.threadId))!);
}

export interface PendingPublicComment {
  id: string;
  threadId: string;
  nestId: string;
  nestName: string;
  nodeId: string;
  title: string;
  author: string;
  body: string;
  createdAt: string;
}

/** Pending public-reader comments, oldest first (callers scope them to what
 *  the person may decide: public-comments.ts pendingCommentsFor). */
export async function listPendingPublicComments(): Promise<PendingPublicComment[]> {
  const rows = (await getDb().all(
    `SELECT c.id, c.thread_id, t.nest_id, n.name AS nest_name, t.node_id, i.title, c.author, c.body, c.created_at
       FROM annotation_comments c
       JOIN annotation_threads t ON t.id = c.thread_id
       JOIN nests n ON n.id = t.nest_id
       LEFT JOIN node_index i ON i.nest_id = t.nest_id AND i.node_id = t.node_id
      WHERE c.moderation_status = 'pending' AND c.deleted_at IS NULL
      ORDER BY c.created_at ASC, c.id ASC`,
  )) as Array<Record<"id" | "thread_id" | "nest_id" | "nest_name" | "node_id" | "author" | "body" | "created_at", string> & { title: string | null }>;
  return rows.map((r) => ({
    id: r.id,
    threadId: r.thread_id,
    nestId: r.nest_id,
    nestName: r.nest_name,
    nodeId: r.node_id,
    title: r.title || r.node_id,
    author: r.author,
    body: r.body,
    createdAt: r.created_at,
  }));
}

export async function setThreadStatus(
  nestId: string,
  nodeId: string,
  threadId: string,
  status: ThreadStatus,
  byEmail: string,
): Promise<AnnotationThread> {
  await getScopedThreadRow(threadId, nestId, nodeId);

  const db = getDb();
  if (status === "resolved") {
    await db.run(
      `UPDATE annotation_threads SET status = 'resolved', resolved_by = ?, resolved_at = ${nowExpr(db)} WHERE id = ?`,
      [byEmail, threadId],
    );
  } else {
    await db.run(
      "UPDATE annotation_threads SET status = 'open', resolved_by = NULL, resolved_at = NULL WHERE id = ?",
      [threadId],
    );
  }
  return rowToThread((await getThreadRow(threadId))!);
}

/**
 * The node id a hosted-artifact URL addresses.
 *
 * The route is mounted under `/nests/:id/nodes`, and a structured nest's ids
 * already start with `nodes/` — so the honest URL for one names the segment
 * once (`…/nodes/<slug>/hosted`), and the doubled form keeps working too.
 *
 * Which layout the nest uses is already recorded (`is_imported`), so the
 * likely id is formed rather than probed: this runs on every artifact view,
 * and guessing wrong the other way meant a read that always failed before the
 * real one. Storage is only consulted when the first form turns out to be
 * wrong — an imported vault that happens to keep its documents under nodes/.
 */
export async function resolveHostedNodeId(
  nestId: string,
  nodeId: string,
): Promise<string> {
  if (nodeId.startsWith("nodes/")) return nodeId;
  const row = (await getDb().get(
    "SELECT is_imported FROM nests WHERE id = ?",
    [nestId],
  )) as { is_imported?: number } | undefined;
  if (!row?.is_imported) return `nodes/${nodeId}`;

  const { storage } = await engineCache.get(nestId);
  try {
    await storage.readDocument(nodeId);
    return nodeId;
  } catch {
    return `nodes/${nodeId}`;
  }
}

/** Version rows that were releases when they were cut. */
const RELEASE_STATUSES = new Set(["published", "approved"]);

/** Why `readArtifact` serves nothing runnable. */
export type ArtifactRefusal = "not_approved" | "version_not_approved";

/** What a page shows instead of code it may not run (PO-1925). Plain HTML,
 *  no script. */
export const AWAITING_REVIEW_HTML =
  '<!doctype html><html><head><meta charset="utf-8"><title>Waiting for review</title></head>' +
  '<body style="font:15px/1.5 system-ui,sans-serif;color:#444;margin:2rem">' +
  "<p>This page is waiting for review. It runs once a reviewer approves it.</p></body></html>";

/**
 * The one check for serving a page as code (PO-1925).
 * Every surface where an artifact runs (/hosted, a view's html-block frame,
 * /p, ?format=raw) reads it through here, keyed on the ARTIFACT, never on
 * whatever points at it.
 *
 * Which snapshot it serves:
 *   1. explicit `version`, only when it is a release: the approved version or
 *      an earlier approved/published one (the snapshot an annotation is pinned
 *      to). A draft or pending version is refused (`html: null`,
 *      reason "version_not_approved");
 *   2. else the node's approved version;
 *   3. never the live draft: a page with no approved version runs nothing
 *      (`html: null`, reason "not_approved") — except on an ungoverned nest
 *      whose working copy is the published state (workingCopyRuns: e.g. no
 *      version rows at all, as in a nest imported before rows were kept).
 *      That copy is served with `version: null` and `approved: false`, as
 *      before, so /p and the frame trust rule treat it as they always did.
 *
 * A version is materialized via the engine's `reconstructVersion` (the same
 * path public LLM reads use) so the served HTML never drifts from what
 * annotations were anchored against — the frozen-snapshot guarantee, NOT a
 * live link. Returns the resolved `version` so the caller can pin newly
 * created threads to it, plus the node `type` for kind enforcement. Reading a
 * draft as a document (node read, version history) does not come here.
 */
/** `?v=N` as /hosted and `?format=raw` read it: a positive integer, else none. */
export function versionParam(raw: string | undefined): number | undefined {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : undefined;
}

export async function readArtifact(
  nestId: string,
  nodeId: string,
  version?: number | null,
): Promise<{
  title: string;
  /** The page to serve, or null: nothing here may run (see `refused`). */
  html: string | null;
  version: number | null;
  type: string | null;
  /** True when the served bytes ARE the node's approved version — false for
   *  an earlier release pinned by `version`, or when nothing is served. A
   *  view's html-block frame needs it for the trust rule. */
  approved: boolean;
  refused?: ArtifactRefusal;
}> {
  const { storage, versions: versionManager } = await engineCache.get(nestId);

  const approvedVersion = await versions.getApprovedVersion(nestId, nodeId);

  // Title/type from the on-disk doc (cheap, stable label). Missing doc is only
  // fatal when there is also no snapshot to serve.
  let title = nodeId;
  let type: string | null = null;
  let liveHtml = "";
  let liveVersion: number | null = null;
  let liveExists = true;
  try {
    const node = await storage.readDocument(nodeId);
    title = node.frontmatter?.title || nodeId;
    type = (node.frontmatter?.type as string) || null;
    liveHtml = node.body || "";
    liveVersion = typeof node.frontmatter?.version === "number" ? node.frontmatter.version : null;
  } catch {
    liveExists = false;
  }
  // An artifact stored with its HTML inside a code fence (written before the
  // write guard, or by a path the guard does not cover) is served as the page
  // it is, not as the literal fence (PO-1336). Artifacts only: a markdown
  // document that is one html block stays a code sample.
  const page = (body: string) =>
    type === ARTIFACT_NODE_TYPE ? (unwrapHtmlFence(body) ?? body) : body;
  const none = (refused: ArtifactRefusal) => {
    if (!liveExists) throw new NotFoundError(`Artifact not found: ${nodeId}`);
    return { title, html: null, version: null, type, approved: false, refused };
  };

  if (approvedVersion == null) {
    if (liveExists && version == null && (await workingCopyRuns(nestId, nodeId))) {
      return { title, html: page(liveHtml), version: null, type, approved: false };
    }
    return none("not_approved");
  }
  // A pinned version runs only if it is a release: the approved one, or an
  // earlier version that was approved/published when it was cut.
  if (version != null && version !== approvedVersion) {
    const row = version < approvedVersion ? await versions.getVersion(nestId, nodeId, version) : null;
    if (!row || !RELEASE_STATUSES.has(String(row.status))) return none("version_not_approved");
  }
  const target = version ?? approvedVersion;

  const served = (html: string) => ({
    title,
    html: page(html),
    version: target,
    type,
    approved: target === approvedVersion,
  });

  try {
    return served(bodyOnly(nodeId, await versionManager.reconstructVersion(nodeId, target)));
  } catch (err) {
    console.error(`[annotations] reconstruct v${target} failed for ${nestId}/${nodeId}:`, err);
  }
  // The chain could not rebuild it: the on-disk copy stands in only when it
  // IS that release: same version number and the body hash the row sealed
  // (an out-of-band edit does not bump the version).
  if (liveExists && target === approvedVersion && liveVersion === target) {
    const row = (await getDb().get(
      "SELECT content_hash FROM node_versions WHERE nest_id = ? AND node_id = ? AND version = ?",
      [nestId, nodeId, target],
    )) as { content_hash: string } | undefined;
    if (row?.content_hash === versions.hashContent(liveHtml)) return served(liveHtml);
  }
  return none("version_not_approved");
}

/**
 * Deterministic id for an artifact's derived annotations node, keyed off the
 * SOURCE node id (unique within the nest) — NOT its human-readable title. This
 * avoids two failure modes: (a) collisions when two artifacts have titles that
 * slug to the same value, and (b) silent duplicate nodes if the node-service
 * title→slug algorithm ever changes. Passed as an explicit id to createNode so
 * create and update agree on the same id forever.
 */
export function derivedAnnotationsId(sourceNodeId: string): string {
  const base = sourceNodeId.replace(/^nodes\//, "");
  return `nodes/${base}--annotations`;
}

/**
 * Re-project a node's threads into a derived markdown node so the existing
 * MCP/context assembly pulls the feedback into the next iteration.
 *
 * Best-effort: a projection failure must never fail the underlying comment
 * mutation (the thread is already persisted).
 */
export async function syncAnnotationsNode(
  nestId: string,
  nodeId: string,
  userEmail: string,
): Promise<void> {
  try {
    let title = nodeId;
    let type: string | null = null;
    try {
      const { storage } = await engineCache.get(nestId);
      const node = await storage.readDocument(nodeId);
      title = node.frontmatter?.title || nodeId;
      type = (node.frontmatter?.type as string) || "document";
    } catch {
      /* artifact gone — still project an empty/placeholder doc */
    }

    // Only artifacts feed the regen/MCP loop through a derived node — an agent
    // regenerates the artifact from this feedback. Plain documents keep their
    // comments in SQLite only: no derived `— Annotations` node (which would
    // itself be annotatable → recursion, and clutter the nest). A failed read
    // (type === null) is a deleted node — fall through so any existing derived
    // node still gets its placeholder refresh.
    if (type !== null && type !== "artifact") return;

    const threads = await listThreads(nestId, nodeId);
    // Bound the source title so the suffix can't push this past the node
    // service's title cap. createNode would throw into the outer best-effort
    // catch and the projection would silently stop being created — and source
    // titles predating the cap are arbitrarily long. Cosmetic only: the
    // derived id keys off the source node id, not this string.
    const derivedTitle = `${title.slice(0, 100)} — Annotations`;
    const markdown = projectThreadsToMarkdown(title, threads);
    const derivedId = derivedAnnotationsId(nodeId);

    try {
      // A projection, not a person's writing: its `@names` were already
      // notified where they were typed (see WriteOptions).
      await updateNode(
        nestId,
        derivedId,
        { content: markdown },
        userEmail,
        { notifyMentions: false },
      );
    } catch (err) {
      if (err instanceof NotFoundError) {
        await createNode(
          nestId,
          {
            id: derivedId,
            title: derivedTitle,
            content: markdown,
            type: "document",
            tags: ["annotations"],
          },
          userEmail,
          { notifyMentions: false, creatorReviews: false },
        );
      } else {
        throw err;
      }
    }
  } catch (err) {
    console.warn(
      `[annotations] failed to sync derived node for ${nestId}/${nodeId}:`,
      err,
    );
  }
}
