/**
 * Comment Service — standalone collaboration comments (CU-wdqcpzudt3).
 *
 * Comments are deliberately NOT part of the engine version/hash chain. They
 * are rows of the annotation store (annotations/service.ts), here in the flat
 * REST shape, that live *alongside* a node:
 * threaded, attributed, anchored to a highlight span, and resolvable — the
 * "Comments" half of Word's Comments + Track Changes (Track Changes already
 * ships as the suggestion/review services).
 *
 * This service also assembles the per-node / per-nest activity log by
 * aggregating actor + timestamp fields that already exist on comments,
 * node_versions, and review_requests — a read-only view, no new write path.
 */

import { v4 as uuid } from "uuid";
import { getDb } from "../db/client.js";
import { nowExpr, nowMsExpr } from "../db/sql.js";
import { listNestExternalEdits } from "./external-edit-service.js";
import { listNodeChanges } from "../nodes/node-changes.js";
import { describeTaskActivity, listTaskActivity } from "../nodes/task-activity.js";
import { addComment, getThread, listThreads } from "../annotations/service.js";
import { clampAnchor } from "../annotations/projection.js";
import type { AnnotationThread } from "../annotations/types.js";
import { isChannelId } from "../channels/channel-node.js";
import type { Comment, CommentStatus, ActivityEntry } from "./types.js";

/** `t` (annotation_threads) is on a document. Chat keeps its messages in the
 *  same store under its own access rules; the REST list and the activity logs
 *  never carry them. Same rule as documentThreads. */
export const DOCUMENT_THREADS_SQL = `(t.node_id NOT LIKE 'nodes/conversations/%'
  AND (t.node_id NOT LIKE 'nodes/channels/%' OR t.node_id LIKE 'nodes/channels/%/%'))`;

// ─── Create ─────────────────────────────────────────────────────────────

export async function createComment(params: {
  nestId: string;
  nodeId: string;
  author: string;
  body: string;
  version?: number;
  anchor?: { start?: number; end?: number; text?: string };
  parentId?: string;
}): Promise<Comment> {
  const db = getDb();

  const body = (params.body ?? "").trim();
  if (!body) {
    throw new Error("Comment body is required");
  }

  const id = uuid();
  if (params.parentId) {
    // A reply must point at a real comment on the same node — otherwise the
    // thread would dangle (or cross-link two documents).
    const parent = await db.get(
      `SELECT c.thread_id
         FROM annotation_comments c JOIN annotation_threads t ON t.id = c.thread_id
        WHERE c.id = ? AND t.nest_id = ? AND t.node_id = ? AND c.deleted_at IS NULL`,
      [params.parentId, params.nestId, params.nodeId],
    ) as { thread_id: string } | undefined;
    if (!parent) {
      throw new Error("Parent comment not found on this node");
    }
    await addComment(params.nestId, params.nodeId, parent.thread_id, params.author, body, undefined, id);
    return (await getComment(id))!;
  }

  const { start, end, text } = params.anchor ?? {};
  const quoted = clampAnchor({ quote: text });
  const offsets = typeof start === "number" && typeof end === "number" ? { start, end } : null;
  const anchorJson =
    quoted || offsets ? JSON.stringify({ quote: "", before: "", after: "", ...quoted, ...offsets }) : null;
  // The thread takes the comment's id: clients keep that id for `parentId` and resolve.
  await db.transaction(async (tx) => {
    await tx.run(
      `INSERT INTO annotation_threads
         (id, nest_id, node_id, snapshot_version, anchor_json, status, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, 'open', ?, ${nowMsExpr(db)})`,
      [id, params.nestId, params.nodeId, params.version ?? null, anchorJson, params.author],
    );
    await tx.run(
      `INSERT INTO annotation_comments (id, thread_id, author, body, created_at)
       VALUES (?, ?, ?, ?, ${nowMsExpr(db)})`,
      [id, id, params.author, body],
    );
  });

  return (await getComment(id))!;
}

// ─── List ───────────────────────────────────────────────────────────────
//
// Channel and conversation threads are left out: they have their own routes.

async function documentThreads(nestId: string, nodeId: string): Promise<AnnotationThread[]> {
  if (isChannelId(nodeId) || nodeId.startsWith("nodes/conversations/")) return [];
  return listThreads(nestId, nodeId);
}

/** A thread's messages in the flat shape: the first is the parent of the rest. */
function flatComments(t: AnnotationThread): Comment[] {
  const anchor =
    t.anchor || t.offsets ? { ...t.offsets, ...(t.anchor ? { text: t.anchor.quote } : {}) } : undefined;
  return t.comments
    .filter((c) => !c.deleted)
    .map((c, i, all): Comment => ({
      id: c.id,
      nestId: t.nestId,
      nodeId: t.nodeId,
      ...(t.snapshotVersion != null ? { version: t.snapshotVersion } : {}),
      ...(i === 0 ? (anchor ? { anchor } : {}) : { parentId: all[0].id }),
      author: c.author,
      body: c.body,
      status: t.status,
      createdAt: c.createdAt,
      ...(t.resolvedBy ? { resolvedBy: t.resolvedBy } : {}),
      ...(t.resolvedAt ? { resolvedAt: t.resolvedAt } : {}),
    }));
}

/** Every comment on a node, oldest first, in the flat shape. */
export async function listComments(
  nestId: string,
  nodeId: string,
  opts: { status?: CommentStatus } = {},
): Promise<Comment[]> {
  return (await documentThreads(nestId, nodeId))
    .filter((t) => !opts.status || t.status === opts.status)
    .flatMap(flatComments)
    .sort((a, b) => ms(a.createdAt) - ms(b.createdAt));
}

export async function getComment(id: string): Promise<Comment | null> {
  const row = await getDb().get("SELECT thread_id FROM annotation_comments WHERE id = ?", [id]) as
    | { thread_id: string }
    | undefined;
  const thread = row ? await getThread(row.thread_id) : null;
  return (thread && flatComments(thread).find((c) => c.id === id)) ?? null;
}

// ─── Resolve ────────────────────────────────────────────────────────────

export async function resolveComment(params: {
  nestId: string;
  nodeId: string;
  commentId: string;
  resolvedBy: string;
}): Promise<Comment> {
  const db = getDb();
  // Scope the lookup to the node in the URL too — otherwise a nest-read user
  // could resolve a comment on ANY node in the nest (incl. steward-restricted
  // ones) by guessing a commentId, with the route's nodeId silently ignored.
  const existing = await db.get(
    `SELECT c.thread_id, t.status
       FROM annotation_comments c JOIN annotation_threads t ON t.id = c.thread_id
      WHERE c.id = ? AND t.nest_id = ? AND t.node_id = ? AND c.deleted_at IS NULL`,
    [params.commentId, params.nestId, params.nodeId],
  ) as
    | { thread_id: string; status: string }
    | undefined;
  if (!existing) {
    throw new Error("Comment not found");
  }
  // Don't let a re-resolve overwrite the original resolver/timestamp — that
  // would permanently lose who first resolved it.
  if (existing.status === "resolved") {
    throw new Error("Comment is already resolved");
  }
  await db.run(
    `UPDATE annotation_threads
        SET status = 'resolved', resolved_by = ?, resolved_at = ${nowExpr(db)}
      WHERE id = ?`,
    [params.resolvedBy, existing.thread_id],
  );
  return (await getComment(params.commentId))!;
}

// ─── Activity log ───────────────────────────────────────────────────────
// "Who did what" for a node (or a whole nest) — a read-only aggregation over
// comments + node_versions + review_requests, plus the pending external-edit
// suggestions (which live on disk, not SQLite). No new storage; we just project
// the actor/timestamp fields each source already records.
//
// Async because pending suggestions are read from nest storage on disk
// (external-edit-service), not the database.

export async function getActivity(params: {
  nestId: string;
  nodeId?: string;
  limit?: number;
}): Promise<ActivityEntry[]> {
  const db = getDb();
  // Guard NaN/garbage (a non-numeric ?limit= reaches here as NaN, and
  // `?? 100` does not catch NaN — slice(0, NaN) would return []).
  const limit =
    Number.isFinite(params.limit) && (params.limit as number) > 0
      ? Math.min(params.limit as number, 1000)
      : 100;
  const entries: ActivityEntry[] = [];

  const nodeFilter = params.nodeId ? " AND node_id = ?" : "";
  const baseArgs: any[] = params.nodeId
    ? [params.nestId, params.nodeId]
    : [params.nestId];

  // Each query is bounded by `ORDER BY <latest event> DESC LIMIT ?` so a busy
  // nest doesn't load every row to return a page. The global newest `limit`
  // entries are a subset of each table's newest `limit` rows, so capping per
  // table is correct (we over-fetch slightly because a row can emit 2 events).

  // Comments — both the leaving and the resolving are events. A thread is
  // resolved once, however many comments it holds, so the two are read apart.
  const threadFilter = `${params.nodeId ? " AND t.node_id = ?" : ""} AND ${DOCUMENT_THREADS_SQL}`;
  const commentRows = await db.all(
    `SELECT c.id, t.node_id, c.author, c.body, c.created_at
         FROM annotation_comments c JOIN annotation_threads t ON t.id = c.thread_id
        WHERE t.nest_id = ?${threadFilter} AND c.deleted_at IS NULL
        ORDER BY c.created_at DESC
        LIMIT ?`,
    [...baseArgs, limit],
  ) as any[];
  for (const r of commentRows) {
    entries.push({
      type: "comment",
      nodeId: r.node_id,
      actor: r.author,
      at: r.created_at,
      detail: excerpt(r.body),
      refId: r.id,
    });
  }
  const resolvedRows = await db.all(
    `SELECT * FROM (
       SELECT t.id, t.node_id, t.resolved_by, t.resolved_at,
              (SELECT c.body FROM annotation_comments c
                WHERE c.thread_id = t.id AND c.deleted_at IS NULL
                ORDER BY c.created_at ASC, CASE WHEN c.id = c.thread_id THEN 0 ELSE 1 END, c.id ASC LIMIT 1) AS body
         FROM annotation_threads t
        WHERE t.nest_id = ?${threadFilter}
          AND t.status = 'resolved' AND t.resolved_by IS NOT NULL AND t.resolved_at IS NOT NULL
     ) r WHERE body IS NOT NULL
        ORDER BY resolved_at DESC
        LIMIT ?`,
    [...baseArgs, limit],
  ) as any[];
  for (const r of resolvedRows) {
    entries.push({
      type: "comment_resolved",
      nodeId: r.node_id,
      actor: r.resolved_by,
      at: r.resolved_at,
      detail: excerpt(r.body),
      refId: r.id,
    });
  }

  // Edits — every node_versions row is an edit by its author.
  const versionRows = await db.all(
    `SELECT node_id, version, author, change_note, created_at
         FROM node_versions
        WHERE nest_id = ?${nodeFilter}
        ORDER BY created_at DESC
        LIMIT ?`,
    [...baseArgs, limit],
  ) as any[];
  for (const r of versionRows) {
    entries.push({
      type: "edit",
      nodeId: r.node_id,
      actor: r.author,
      at: r.created_at,
      detail: r.change_note || `v${r.version}`,
      refId: String(r.version),
    });
  }

  // Reviews — request + resolution are distinct events.
  const reviewRows = await db.all(
    `SELECT id, node_id, requested_by, requested_at, status, resolved_by, resolved_at
         FROM review_requests
        WHERE nest_id = ?${nodeFilter}
        ORDER BY COALESCE(resolved_at, requested_at) DESC
        LIMIT ?`,
    [...baseArgs, limit],
  ) as any[];
  for (const r of reviewRows) {
    entries.push({
      type: "review_requested",
      nodeId: r.node_id,
      actor: r.requested_by,
      at: r.requested_at,
      detail: "requested review",
      refId: r.id,
    });
    if (r.resolved_by && r.resolved_at) {
      entries.push({
        type: "review_resolved",
        nodeId: r.node_id,
        actor: r.resolved_by,
        at: r.resolved_at,
        detail: r.status, // approved | rejected | cancelled
        refId: r.id,
      });
    }
  }

  // Moves and tag changes (po-1400).
  for (const ch of await listNodeChanges({ nestId: params.nestId, nodeId: params.nodeId, limit })) {
    const agent = typeof ch.client?.agent === "string" ? ch.client.agent : undefined;
    entries.push({
      type: ch.kind,
      nodeId: ch.nodeId,
      actor: ch.actor,
      at: ch.at,
      detail: ch.detail,
      refId: ch.id,
      ...(agent ? { agent } : {}),
    });
  }

  // Task interactions — what agents (and people) logged with context_task_log.
  const taskRows = await listTaskActivity({
    nestId: params.nestId,
    nodeId: params.nodeId,
    limit,
  });
  for (const t of taskRows) {
    const agent = typeof t.client?.agent === "string" ? t.client.agent : undefined;
    entries.push({
      type: "task_activity",
      nodeId: t.nodeId,
      actor: t.actor,
      at: t.at,
      detail: [t.status, excerpt(t.note, 200)].filter(Boolean).join(" · "),
      refId: t.id,
      ...(t.status ? { status: t.status } : {}),
      ...(agent ? { agent } : {}),
      ...(t.key ? { key: t.key } : {}),
      summary: describeTaskActivity(t),
    });
  }

  // Proposed edits — pending external-edit suggestions ("Bob proposed an
  // edit"). These are NOT in SQLite: the engine stages them on disk inside
  // the nest, so we read them through the external-edit service. A storage
  // read failure must not break the rest of the feed, so we degrade to no
  // suggestions rather than throwing.
  try {
    const pending = await listNestExternalEdits(params.nestId);
    for (const e of pending) {
      // document_id is the node id; honour the per-node filter.
      if (params.nodeId && e.document_id !== params.nodeId) continue;
      entries.push({
        type: "edit_proposed",
        nodeId: e.document_id,
        actor: e.actor,
        at: e.detected_at,
        detail: e.note || `proposed an edit (${e.source})`,
        refId: e.suggestion_id,
      });
    }
  } catch (err) {
    console.error(
      `[comments] failed to load pending external edits for activity feed (nest ${params.nestId}):`,
      err,
    );
  }

  // Newest first, capped. Parse to epoch millis before comparing — the
  // timestamps come from two formats: SQLite datetime('now') ("2024-01-15
  // 10:30:00", space-separated) and engine suggestion detected_at (ISO 8601,
  // "…T…Z"). A raw string compare would sort EVERY space-form before EVERY
  // ISO-form (space 0x20 < 'T' 0x54), floating all edit_proposed entries to
  // the top regardless of real time. `${at} ` → treat SQLite's space form as
  // UTC so it lines up with the ISO values.
  entries.sort((a, b) => ms(b.at) - ms(a.at));
  return entries.slice(0, limit);
}

// ─── Helpers ────────────────────────────────────────────────────────────

/** A timestamp as epoch millis. SQLite datetime('now') is UTC but lacks the
 *  T/Z markers — V8 would parse it as LOCAL time, skewing it against ISO (UTC)
 *  values. Normalise the space form to explicit ISO-UTC so both parse on one
 *  clock. */
function ms(at: string): number {
  if (!at) return 0;
  const norm = at.includes("T") ? at : at.replace(" ", "T") + "Z";
  const t = Date.parse(norm);
  return Number.isNaN(t) ? 0 : t;
}

function excerpt(body: string, max = 80): string {
  const s = (body || "").replace(/\s+/g, " ").trim();
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}
