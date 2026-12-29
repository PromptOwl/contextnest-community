/**
 * Version Service — track node versions and handle conflict detection.
 *
 * Every edit creates a new version. AI queries always get the approved version.
 * Conflict detection via X-Base-Version header (optimistic concurrency).
 */

import { personaNames } from "../metacognition/managed.js";
import { createHash } from "crypto";
import { getDb } from "../db/client.js";
import type { Querier } from "../db/adapter.js";
import { insertOrReplace, nowExpr } from "../db/sql.js";
import { buildTitleMap } from "./title-resolver.js";
// Read at call time only, so the import cycle with stream-service is safe.
import { DOCUMENTS_ONLY_SQL } from "./stream-service.js";
import {
  serializeClient,
  deserializeClient,
  type ClientMetadata,
} from "../shared/client-metadata.js";
import type { DocumentVersion, DocumentLifecycleStatus } from "./types.js";

export function hashContent(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

/**
 * Author prefix for version rows minted by the auto-publish bump (engine
 * `publishDocument` side-effect, not a user-driven edit). Used to exclude
 * those rows from current-version + conflict-detection queries so the UI's
 * X-Base-Version stays aligned with the user's last saved version even
 * after publish bumps the engine version on disk.
 */
export const SYSTEM_AUTHOR_PREFIX = "system:auto-publish:";

/** `prefix` as a LIKE … ESCAPE '\\' pattern: the prefix matched literally (a
 *  `_` or `%` in it is not a wildcard), then anything. */
export function likePrefixPattern(prefix: string): string {
  return `${prefix.replace(/([\\%_])/g, "\\$1")}%`;
}

/** Bound with `author NOT LIKE ? ESCAPE '\\'` to skip auto-publish bump rows. */
export const SYSTEM_AUTHOR_LIKE = likePrefixPattern(SYSTEM_AUTHOR_PREFIX);

/** Wrap a real user email as a system-author marker. */
export function systemAuthor(email: string): string {
  return `${SYSTEM_AUTHOR_PREFIX}${email}`;
}

// ─── Create Version ─────────────────────────────────────────────────────

export async function createVersion(params: {
  nestId: string;
  nodeId: string;
  version: number;
  content: string;
  author: string;
  status: DocumentLifecycleStatus;
  changeNote?: string;
  tags?: string[];
  /** Caller attribution for the write that sealed this version (§9.4).
   *  A label on the row, never hashed and never read by an access check. */
  client?: ClientMetadata;
}): Promise<DocumentVersion> {
  const db = getDb();
  const contentHash = hashContent(params.content);

  await db.run(
    `INSERT INTO node_versions (nest_id, node_id, version, content_hash, author, status, change_note, tags_json, client_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      params.nestId,
      params.nodeId,
      params.version,
      contentHash,
      params.author,
      params.status,
      params.changeNote || null,
      params.tags ? JSON.stringify(params.tags) : null,
      serializeClient(params.client),
    ],
  );

  return {
    version: params.version,
    content: params.content,
    editedBy: params.author,
    editedAt: new Date().toISOString(),
    changeNote: params.changeNote,
    status: params.status,
    client: params.client,
  };
}

/**
 * Insert a version row, or update it in place if one already exists at
 * (nest, node, version).
 *
 * Needed because publishing a DRAFT through the engine transitions it to
 * published WITHOUT bumping the version number (draft N → published N). The
 * governance row that import (or a prior save) created at version N must then
 * be UPDATED, not re-INSERTed — a plain createVersion() hit
 * `UNIQUE(nest_id, node_id, version)` when a user edited an imported draft.
 */
export async function upsertVersion(params: {
  nestId: string;
  nodeId: string;
  version: number;
  content: string;
  author: string;
  status: DocumentLifecycleStatus;
  changeNote?: string;
  tags?: string[];
  /** See createVersion. */
  client?: ClientMetadata;
}): Promise<DocumentVersion> {
  const db = getDb();
  const contentHash = hashContent(params.content);
  const sql = insertOrReplace(
    db,
    `INSERT INTO node_versions (nest_id, node_id, version, content_hash, author, status, change_note, tags_json, client_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ["nest_id", "node_id", "version"],
    // Reset created_at on conflict too: SQLite's INSERT OR REPLACE deletes+
    // reinserts (created_at → now), so mirror that on Postgres — otherwise a
    // draft edited in place would keep its original (import-time) "edited at".
    `content_hash = excluded.content_hash, author = excluded.author, status = excluded.status, change_note = excluded.change_note, tags_json = excluded.tags_json, client_json = excluded.client_json, created_at = ${nowExpr(db)}`,
  );
  await db.run(sql, [
    params.nestId,
    params.nodeId,
    params.version,
    contentHash,
    params.author,
    params.status,
    params.changeNote || null,
    params.tags ? JSON.stringify(params.tags) : null,
    serializeClient(params.client),
  ]);

  return {
    version: params.version,
    content: params.content,
    editedBy: params.author,
    editedAt: new Date().toISOString(),
    changeNote: params.changeNote,
    status: params.status,
    client: params.client,
  };
}

// ─── Query Versions ─────────────────────────────────────────────────────

export async function getVersions(
  nestId: string,
  nodeId: string,
): Promise<DocumentVersion[]> {
  const db = getDb();
  const rows = (await db.all(
    `SELECT nv.*, sa.name AS system_name
       FROM node_versions nv
       LEFT JOIN users u ON u.email = nv.author
       LEFT JOIN system_accounts sa ON sa.user_id = u.id
      WHERE nv.nest_id = ? AND nv.node_id = ?
      ORDER BY nv.version DESC`,
    [nestId, nodeId],
  )) as any[];

  return namePersonas(rows.map(rowToVersion));
}

export async function getVersion(
  nestId: string,
  nodeId: string,
  version: number,
): Promise<DocumentVersion | null> {
  const db = getDb();
  const row = (await db.get(
    "SELECT * FROM node_versions WHERE nest_id = ? AND node_id = ? AND version = ?",
    [nestId, nodeId, version],
  )) as any;
  return row ? rowToVersion(row) : null;
}

/**
 * Who sealed one version — the human (`editedBy`, with the system account's
 * name when it is one) and the call's `client` block — without its body.
 * `version` omitted means the latest row that is an edit; with `version`,
 * the edit that produced it — that row, or the edit beneath it when it is an
 * auto-publish bump (bump rows are skipped, as in getCurrentVersion).
 * Backs the "last edited by" line on
 * the node detail and on context_get, so both name the same two writers the
 * version list does.
 */
export async function getVersionAttribution(
  nestId: string,
  nodeId: string,
  version?: number,
): Promise<DocumentVersion | null> {
  const row = (await getDb().get(
    `SELECT nv.version, nv.author, nv.created_at, nv.change_note, nv.status,
            nv.client_json, sa.name AS system_name
       FROM node_versions nv
       LEFT JOIN users u ON u.email = nv.author
       LEFT JOIN system_accounts sa ON sa.user_id = u.id
      WHERE nv.nest_id = ? AND nv.node_id = ? AND nv.author NOT LIKE ? ESCAPE '\\'${version === undefined ? "" : " AND nv.version <= ?"}
      ORDER BY nv.version DESC
      LIMIT 1`,
    version === undefined
      ? [nestId, nodeId, SYSTEM_AUTHOR_LIKE]
      : [nestId, nodeId, SYSTEM_AUTHOR_LIKE, version],
  )) as any;
  return row ? (await namePersonas([rowToVersion(row)]))[0] : null;
}

/** Binds getLatestVersionAttributions spends once per query: nest_id twice
 *  and the bump-row LIKE prefix. */
export const ATTRIBUTION_FIXED_BINDS = 3;
/** Binds it may spend on ids, keeping a chunk well under SQLite's old
 *  999-variable cap with the fixed binds on top. */
const ATTRIBUTION_ID_BIND_BUDGET = 750;

/** Ids per query: the IN list takes one bind per id, and a bound adds
 *  (node_id, version), so three. A bind added to the query belongs here, and
 *  the chunk shrinks with it instead of overflowing the cap. */
export function attributionChunkSize(bounded: boolean): number {
  const bindsPerId = bounded ? 3 : 1;
  return Math.floor(ATTRIBUTION_ID_BIND_BUDGET / bindsPerId);
}

/**
 * getVersionAttribution's latest row for each of `nodeIds`, in one query per
 * chunk of ids — the Documents list, the "Recently edited" feed and
 * context_list name the same two writers the node detail does, without a
 * read per row. Auto-publish bump rows (SYSTEM_AUTHOR_PREFIX) are skipped, as
 * in getCurrentVersions: they are not an edit. A node with no row is absent.
 *
 * `upTo` bounds each node to the version the caller is served (the approved
 * one, under stewardship), as getVersionAttribution's `version` does: the
 * latest edit at or below it. With `upTo`, a node it does not list is absent
 * — there is no served version to name.
 */
export async function getLatestVersionAttributions(
  nestId: string,
  nodeIds: string[],
  upTo?: Map<string, number>,
): Promise<Map<string, DocumentVersion>> {
  const out = new Map<string, DocumentVersion>();
  const ids = upTo ? nodeIds.filter((id) => upTo.has(id)) : nodeIds;
  const CHUNK = attributionChunkSize(!!upTo);
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    // The IN list is what lets the planner seek (nest_id, node_id) per node;
    // the bound alone (an OR chain) only narrows to the nest.
    const inList = `node_id IN (${chunk.map(() => "?").join(",")})`;
    const match = upTo
      ? `${inList} AND (${chunk.map(() => "(node_id = ? AND version <= ?)").join(" OR ")})`
      : inList;
    const matchArgs = upTo ? [...chunk, ...chunk.flatMap((id) => [id, upTo.get(id)!])] : chunk;
    const rows = (await getDb().all(
      `SELECT nv.node_id, nv.version, nv.author, nv.created_at, nv.change_note, nv.status,
              nv.client_json, sa.name AS system_name
         FROM node_versions nv
         JOIN (SELECT node_id, MAX(version) AS v
                 FROM node_versions
                WHERE nest_id = ? AND ${match}
                  AND author NOT LIKE ? ESCAPE '\\'
                GROUP BY node_id) latest
           ON latest.node_id = nv.node_id AND latest.v = nv.version
         LEFT JOIN users u ON u.email = nv.author
         LEFT JOIN system_accounts sa ON sa.user_id = u.id
        WHERE nv.nest_id = ?`,
      [nestId, ...matchArgs, SYSTEM_AUTHOR_LIKE, nestId],
    )) as any[];
    for (const row of rows) out.set(row.node_id, rowToVersion(row));
  }
  await namePersonas([...out.values()]);
  return out;
}

/** The `last_edit` block a read serves: the version's human and agent. Same
 *  shape on the node detail, the list, the census feed and context_list. */
export function toLastEdit(v: DocumentVersion): {
  version: number;
  edited_by: string;
  edited_by_system?: string;
  edited_at: string;
  client?: ClientMetadata;
} {
  return {
    version: v.version,
    edited_by: v.editedBy,
    ...(v.editedBySystem ? { edited_by_system: v.editedBySystem } : {}),
    edited_at: v.editedAt,
    ...(v.client ? { client: v.client } : {}),
  };
}

/** getCurrentVersion for many nodes of one nest, in one query. Missing → 0. */
export async function getCurrentVersions(
  nestId: string,
  nodeIds: string[],
): Promise<Map<string, number>> {
  const out = new Map<string, number>(nodeIds.map((id) => [id, 0]));
  if (nodeIds.length === 0) return out;
  const rows = (await getDb().all(
    `SELECT node_id, MAX(version) as v FROM node_versions
        WHERE nest_id = ? AND node_id IN (${nodeIds.map(() => "?").join(",")})
          AND author NOT LIKE ? ESCAPE '\\'
        GROUP BY node_id`,
    [nestId, ...nodeIds, SYSTEM_AUTHOR_LIKE],
  )) as Array<{ node_id: string; v: number | null }>;
  for (const r of rows) out.set(r.node_id, r.v || 0);
  return out;
}

/**
 * The node's head when it differs from the version the caller saw, else
 * null. A node with no recorded history (e.g. synced from disk) has nothing
 * to conflict with, as X-Base-Version has always treated it. The one rule for
 * every base-version check (PATCH, context_update, a view's rank move).
 */
export async function headConflict(nestId: string, nodeId: string, expected: number): Promise<number | null> {
  const current = await getCurrentVersion(nestId, nodeId);
  return current !== 0 && current !== expected ? current : null;
}

/** The one sentence a version conflict is told in, wherever it surfaces
 *  (MCP, PATCH, a view's rank move, so the app shows it too). */
export function conflictMessage(label: string, yours: number | undefined, current: number): string {
  return `"${label}" changed since v${yours}: it is now v${current}. Read it again and retry.`;
}

export async function getCurrentVersion(
  nestId: string,
  nodeId: string,
): Promise<number> {
  const db = getDb();
  const row = (await db.get(
    `SELECT MAX(version) as v FROM node_versions
        WHERE nest_id = ? AND node_id = ?
          AND author NOT LIKE ? ESCAPE '\\'`,
    [nestId, nodeId, SYSTEM_AUTHOR_LIKE],
  )) as { v: number | null };
  return row?.v || 0;
}

/**
 * Every node in a nest that already carries a real (non-system) version row.
 *
 * Import only needs the yes/no that getCurrentVersion answers, but asked it per
 * document — one round trip each before any work began. One scan answers it for
 * the whole nest, mirroring getApprovedVersions.
 */
export async function getTrackedNodeIds(nestId: string): Promise<Set<string>> {
  const db = getDb();
  const rows = (await db.all(
    `SELECT DISTINCT node_id FROM node_versions
        WHERE nest_id = ? AND author NOT LIKE ? ESCAPE '\\'`,
    [nestId, SYSTEM_AUTHOR_LIKE],
  )) as Array<{ node_id: string }>;
  return new Set(rows.map((r) => r.node_id));
}

// ─── Approved Version ───────────────────────────────────────────────────

export async function getApprovedVersion(
  nestId: string,
  nodeId: string,
): Promise<number | null> {
  const db = getDb();
  const row = (await db.get(
    "SELECT approved_version FROM approved_versions WHERE nest_id = ? AND node_id = ?",
    [nestId, nodeId],
  )) as { approved_version: number } | undefined;
  return row?.approved_version ?? null;
}

/**
 * Every node's approved version in one nest, keyed by node id.
 *
 * The per-node lookup above run in a loop is what listing a public nest used to
 * do — once to decide which nodes are visible at all, then again to fetch each
 * one's body — so a 500-node nest paid 1000 sequential round trips. Scanning the
 * nest once mirrors resolveAuthorship, and avoids an IN list long enough to hit
 * SQLite's bound-parameter ceiling.
 */
export async function getApprovedVersions(
  nestId: string,
): Promise<Map<string, number>> {
  const db = getDb();
  const rows = (await db.all(
    "SELECT node_id, approved_version FROM approved_versions WHERE nest_id = ?",
    [nestId],
  )) as Array<{ node_id: string; approved_version: number }>;
  return new Map(rows.map((r) => [r.node_id, r.approved_version]));
}

export async function setApprovedVersion(
  nestId: string,
  nodeId: string,
  version: number,
  approvedBy: string,
): Promise<void> {
  const db = getDb();
  // SQLite OR REPLACE resets approved_at to its default (now); mirror that on
  // Postgres by setting approved_at in the conflict update.
  const sql = insertOrReplace(
    db,
    `INSERT INTO approved_versions (nest_id, node_id, approved_version, approved_by)
     VALUES (?, ?, ?, ?)`,
    ["nest_id", "node_id"],
    `approved_version = excluded.approved_version, approved_by = excluded.approved_by, approved_at = ${nowExpr(db)}`,
  );
  await db.run(sql, [nestId, nodeId, version, approvedBy]);
}

/** Rows per multi-row INSERT — well under SQLite's and Postgres's parameter limits. */
const BATCH_ROWS = 200;

/** `createVersion` for many rows of one nest: one INSERT per chunk, not per row. */
export async function createVersions(
  rows: Array<Parameters<typeof createVersion>[0]>,
  q: Querier = getDb(),
): Promise<void> {
  for (let i = 0; i < rows.length; i += BATCH_ROWS) {
    const chunk = rows.slice(i, i + BATCH_ROWS);
    await q.run(
      `INSERT INTO node_versions (nest_id, node_id, version, content_hash, author, status, change_note, tags_json, client_json)
       VALUES ${chunk.map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?)").join(", ")}`,
      chunk.flatMap((p) => [
        p.nestId,
        p.nodeId,
        p.version,
        hashContent(p.content),
        p.author,
        p.status,
        p.changeNote || null,
        p.tags ? JSON.stringify(p.tags) : null,
        serializeClient(p.client),
      ]),
    );
  }
}

/** `setApprovedVersion` for many nodes of one nest, one upsert per chunk. */
export async function setApprovedVersions(
  nestId: string,
  rows: Array<{ nodeId: string; version: number }>,
  approvedBy: string,
  q: Querier = getDb(),
): Promise<void> {
  const db = getDb();
  for (let i = 0; i < rows.length; i += BATCH_ROWS) {
    const chunk = rows.slice(i, i + BATCH_ROWS);
    const sql = insertOrReplace(
      db,
      `INSERT INTO approved_versions (nest_id, node_id, approved_version, approved_by)
       VALUES ${chunk.map(() => "(?, ?, ?, ?)").join(", ")}`,
      ["nest_id", "node_id"],
      `approved_version = excluded.approved_version, approved_by = excluded.approved_by, approved_at = ${nowExpr(db)}`,
    );
    await q.run(sql, chunk.flatMap((r) => [nestId, r.nodeId, r.version, approvedBy]));
  }
}

/** approved_by for a pin the server moved itself — never a reviewer's name. */
export const APPROVED_HEAL_AUTHOR = "system:approved-heal";

/**
 * Move an unrebuildable approval from `from` to `to` and note it on `to`'s
 * history row. Compare-and-swap on the old pin, so concurrent reads record the
 * move once; true when this call made it. (CU-wdqcq02vet)
 */
export async function moveApprovedVersion(
  nestId: string,
  nodeId: string,
  from: number,
  to: number,
): Promise<boolean> {
  const db = getDb();
  const moved = await db.run(
    `UPDATE approved_versions
        SET approved_version = ?, approved_by = ?, approved_at = ${nowExpr(db)}
      WHERE nest_id = ? AND node_id = ? AND approved_version = ?`,
    [to, APPROVED_HEAL_AUTHOR, nestId, nodeId, from],
  );
  if (moved.changes === 0) return false;
  const note = `Approved version moved from v${from} to v${to} — v${from} could not be rebuilt`;
  await db.run(
    `UPDATE node_versions
        SET change_note = CASE WHEN change_note IS NULL OR change_note = '' THEN ? ELSE change_note || ' · ' || ? END
      WHERE nest_id = ? AND node_id = ? AND version = ?`,
    [note, note, nestId, nodeId, to],
  );
  return true;
}

/**
 * The newest version this node has SEALED — the approved pin, else the newest
 * published/approved row. Drafts never seal (they no longer reach the engine's
 * hash chain), so this is the version a discard restores to. Null means the
 * node has never been published: there is nothing to fall back to.
 */
export async function getSealedVersion(
  nestId: string,
  nodeId: string,
): Promise<number | null> {
  const approved = await getApprovedVersion(nestId, nodeId);
  if (approved != null) return approved;
  const db = getDb();
  const row = (await db.get(
    `SELECT MAX(version) as v FROM node_versions
      WHERE nest_id = ? AND node_id = ? AND status IN ('published', 'approved')`,
    [nestId, nodeId],
  )) as { v: number | null } | undefined;
  return row?.v ?? null;
}

/**
 * Drop the draft rows a newer draft supersedes.
 *
 * A draft revision is not a release: it is never appended to the engine's hash
 * chain, so the only place its bytes exist is the live file, and the row left
 * behind describes content nothing can reconstruct. Keeping one row per node
 * (the current one) is what stops a drafting session from filling the version
 * panel with entries that render "(no content)".
 *
 * Status is the whole guard — a published/approved/pending_review row is sealed
 * or under review and is never touched, whatever its version number.
 */
export async function deleteSupersededDrafts(
  nestId: string,
  nodeId: string,
  belowVersion: number,
): Promise<void> {
  const db = getDb();
  await db.run(
    // A version that went to review was sealed when it was submitted, and a
    // send-back leaves it a draft (#768 W-3): it is history, not a superseded
    // working copy, so its row stays with its verdict.
    `DELETE FROM node_versions
      WHERE nest_id = ? AND node_id = ? AND status = 'draft' AND version < ?
        AND NOT EXISTS (
          SELECT 1 FROM review_requests rr
           WHERE rr.nest_id = node_versions.nest_id AND rr.node_id = node_versions.node_id
             AND rr.version = node_versions.version)`,
    [nestId, nodeId, belowVersion],
  );
}

/** The highest version number a discard threw away on this document, or 0. The
 *  engine's numbering reads it through the nest's storage (nodes/engine.ts), so
 *  no draft, publish or approval gives the number out again (po-2157). */
export async function getDiscardedVersionMark(nestId: string, nodeId: string): Promise<number> {
  const row = (await getDb().get(
    "SELECT max_version FROM node_version_marks WHERE nest_id = ? AND node_id = ?",
    [nestId, nodeId],
  )) as { max_version: number } | undefined;
  return Number(row?.max_version ?? 0);
}

/** Every unsealed row above `sealedVersion` — what discarding a draft throws
 *  away. Sealed rows at or below the pin are left alone. The highest number
 *  thrown away is remembered in the same transaction (po-2157), unless the
 *  caller is `replacing` the draft and writes it again under that number. */
export async function deleteUnsealedVersions(
  nestId: string,
  nodeId: string,
  sealedVersion: number,
  opts: { replacing?: boolean } = {},
): Promise<void> {
  const discarded = `FROM node_versions
      WHERE nest_id = ? AND node_id = ? AND version > ?
        AND status IN ('draft', 'rejected', 'pending_review')`;
  const args = [nestId, nodeId, sealedVersion];
  await getDb().transaction(async (tx) => {
    if (!opts.replacing) {
      // GROUP BY: no rows to discard writes no mark.
      await tx.run(
        `INSERT INTO node_version_marks (nest_id, node_id, max_version)
         SELECT nest_id, node_id, MAX(version) ${discarded}
          GROUP BY nest_id, node_id
         ON CONFLICT (nest_id, node_id) DO UPDATE SET max_version = excluded.max_version
          WHERE excluded.max_version > node_version_marks.max_version`,
        args,
      );
    }
    await tx.run(`DELETE ${discarded}`, args);
  });
}

/** True when the node's newest row is an unsealed revision — i.e. the live file
 *  is somebody's working copy, not the last published bytes. */
export async function hasUnsealedDraft(
  nestId: string,
  nodeId: string,
): Promise<boolean> {
  const db = getDb();
  const row = (await db.get(
    `SELECT status FROM node_versions
      WHERE nest_id = ? AND node_id = ?
      ORDER BY version DESC LIMIT 1`,
    [nestId, nodeId],
  )) as { status: string } | undefined;
  return (
    row?.status === "draft" ||
    row?.status === "rejected" ||
    row?.status === "pending_review"
  );
}

// ─── Conflict Detection ─────────────────────────────────────────────────

export interface ConflictCheckResult {
  conflict: boolean;
  currentVersion: number;
  currentHash: string;
  updatedBy?: string;
  updatedAt?: string;
}

export async function checkConflict(
  nestId: string,
  nodeId: string,
  baseVersion: number,
): Promise<ConflictCheckResult> {
  const db = getDb();
  const current = (await db.get(
    `SELECT version, content_hash, author, created_at
         FROM node_versions
        WHERE nest_id = ? AND node_id = ?
          AND author NOT LIKE ? ESCAPE '\\'
        ORDER BY version DESC
        LIMIT 1`,
    [nestId, nodeId, SYSTEM_AUTHOR_LIKE],
  )) as
    | {
        version: number;
        content_hash: string;
        author: string;
        created_at: string;
      }
    | undefined;

  if (!current) {
    return { conflict: false, currentVersion: 0, currentHash: "" };
  }

  if (current.version !== baseVersion) {
    return {
      conflict: true,
      currentVersion: current.version,
      currentHash: current.content_hash,
      updatedBy: current.author,
      updatedAt: current.created_at,
    };
  }

  return {
    conflict: false,
    currentVersion: current.version,
    currentHash: current.content_hash,
  };
}

// ─── Get Tags ───────────────────────────────────────────────────────────

export async function getNodeTags(
  nestId: string,
  nodeId: string,
): Promise<string[]> {
  const db = getDb();
  const row = (await db.get(
    "SELECT tags_json FROM node_versions WHERE nest_id = ? AND node_id = ? ORDER BY version DESC LIMIT 1",
    [nestId, nodeId],
  )) as { tags_json: string | null } | undefined;
  if (!row?.tags_json) return [];
  try {
    return JSON.parse(row.tags_json);
  } catch {
    return [];
  }
}

// ─── Display Status ─────────────────────────────────────────────────────
//
// Single source of truth for the workflow state shown in the UI. The .md
// frontmatter `status:` field is intentionally NOT consulted — it would
// get rewritten on every workflow transition, churning the on-disk file
// and bloating git diffs. Compute from DB instead so the file stays
// stable across draft → pending → approved cycles.

export type DisplayStatus =
  | "draft"
  | "pending_review"
  | "approved"
  | "published"
  | "rejected";

/**
 * The decision itself, given the three facts it needs. Shared by the
 * single-node and whole-nest resolvers so the two can never disagree.
 */
export function decideDisplayStatus(
  hasPendingReview: boolean,
  current: { version: number; status: string } | undefined,
  approvedVersion: number | undefined,
  /** The current version's review was declined for good (kind "reject"). */
  rejectedForGood = false,
): DisplayStatus {
  // 1. Any pending review wins — even if the current version row says
  // something else, an open review request is the live workflow state.
  if (hasPendingReview) return "pending_review";
  if (!current) return "draft";

  // 2. Terminal "published" / "approved" only when the latest version is
  // the one pinned in approved_versions. After an author edits past it,
  // the new (latest) version is a draft even though an older row is
  // still serving LLM traffic — display reflects the latest row.
  if (current.status === "published" || current.status === "approved") {
    if (approvedVersion === current.version) {
      return current.status === "published" ? "published" : "approved";
    }
    return "draft";
  }
  // 3. A send-back is not a document status: the document is a draft again,
  // and "Sent back" is how its review ended (PO-1723 EX-1, glossary). Only a
  // reject for good leaves it rejected. A row written "rejected" by a
  // send-back before #768 is read the same way, so no data is rewritten.
  return shownStatus(current.status, rejectedForGood) === "rejected" ? "rejected" : "draft";
}

/** How a closed review that did not publish ended: "reject" only for a reject
 *  for good; a send-back, and a NULL kind written before kinds, is "changes".
 *  The one place a stored resolution_kind is read. */
export function verdictKind(kind: string | null | undefined): "changes" | "reject" {
  return kind === "reject" ? "reject" : "changes";
}

/** A version's stored status as people see it: `rejected` only when a reject
 *  for good closed it; a send-back (and a row a send-back wrote `rejected`
 *  before #768) is a draft. The one place this rule lives (decideDisplayStatus,
 *  My Drafts, the Stream). */
export function shownStatus(stored: string, rejectedForGood: boolean): string {
  return stored === "rejected" && !rejectedForGood ? "draft" : stored;
}

/** Was version `v` closed by a reject for good? */
const REJECTED_FOR_GOOD = `SELECT 1 FROM review_requests rr
  WHERE rr.nest_id = ? AND rr.node_id = ? AND rr.version = ?
    AND rr.status = 'rejected' AND rr.resolution_kind = 'reject' LIMIT 1`;

/** Was this version's review declined for good (Reject), not sent back? */
async function wasRejectedForGood(nestId: string, nodeId: string, version: number): Promise<boolean> {
  return !!(await getDb().get(REJECTED_FOR_GOOD, [nestId, nodeId, version]));
}

/**
 * How the document's newest review ended, when it ended without publishing
 * and nothing is in review now: "changes" (sent back; a NULL kind) or
 * "reject" (declined for good). null otherwise. "Sent back" is this, on a
 * document whose status is draft.
 */
export async function getLastVerdict(nestId: string, nodeId: string): Promise<"changes" | "reject" | null> {
  return (await lastVerdicts([{ nest_id: nestId, node_id: nodeId }])).get(`${nestId}\u0000${nodeId}`) ?? null;
}

export async function getDisplayStatus(
  nestId: string,
  nodeId: string,
): Promise<DisplayStatus> {
  const db = getDb();

  const pending = (await db.get(
    "SELECT 1 FROM review_requests WHERE nest_id = ? AND node_id = ? AND status = 'pending' LIMIT 1",
    [nestId, nodeId],
  )) as { 1: number } | undefined;

  const current = (await db.get(
    `SELECT version, status FROM node_versions
       WHERE nest_id = ? AND node_id = ?
       ORDER BY version DESC LIMIT 1`,
    [nestId, nodeId],
  )) as { version: number; status: string } | undefined;

  const approved =
    current && (current.status === "published" || current.status === "approved")
      ? ((await db.get(
          "SELECT approved_version FROM approved_versions WHERE nest_id = ? AND node_id = ?",
          [nestId, nodeId],
        )) as { approved_version: number } | undefined)
      : undefined;

  const forGood =
    !pending && current?.status === "rejected" ? await wasRejectedForGood(nestId, nodeId, current.version) : false;
  return decideDisplayStatus(!!pending, current, approved?.approved_version, forGood);
}

/**
 * Display status for EVERY document in a nest, in three queries instead of
 * two or three per node — a 400-document listing was paying ~1000 of them.
 * Nodes with no version row are absent; callers default those to "draft".
 */
export async function getDisplayStatuses(
  nestId: string,
): Promise<Map<string, DisplayStatus>> {
  return (await getDisplayState(nestId)).statuses;
}

/** getDisplayStatuses plus the live (approved) version per node, which the same
 *  queries already read — a row whose newer version is in review or sent back
 *  is still serving this one. */
export async function getDisplayState(
  nestId: string,
): Promise<{ statuses: Map<string, DisplayStatus>; approved: Map<string, number> }> {
  const db = getDb();
  const [pendingRows, currentRows, approvedRows, forGoodRows] = await Promise.all([
    db.all(
      "SELECT DISTINCT node_id FROM review_requests WHERE nest_id = ? AND status = 'pending'",
      [nestId],
    ) as Promise<Array<{ node_id: string }>>,
    // The latest version per node, via a grouped self-join — portable across
    // the SQLite and Postgres adapters (no window functions, no row values).
    db.all(
      `SELECT nv.node_id, nv.version, nv.status
         FROM node_versions nv
         JOIN (SELECT node_id, MAX(version) AS max_version
                 FROM node_versions WHERE nest_id = ? GROUP BY node_id) latest
           ON latest.node_id = nv.node_id AND latest.max_version = nv.version
        WHERE nv.nest_id = ?`,
      [nestId, nestId],
    ) as Promise<Array<{ node_id: string; version: number; status: string }>>,
    db.all(
      "SELECT node_id, approved_version FROM approved_versions WHERE nest_id = ?",
      [nestId],
    ) as Promise<Array<{ node_id: string; approved_version: number }>>,
    db.all(
      "SELECT node_id, version FROM review_requests WHERE nest_id = ? AND status = 'rejected' AND resolution_kind = 'reject'",
      [nestId],
    ) as Promise<Array<{ node_id: string; version: number }>>,
  ]);
  const forGood = new Set(forGoodRows.map((r) => `${r.node_id}@${Number(r.version)}`));

  const pending = new Set(pendingRows.map((r) => r.node_id));
  const approved = new Map(
    approvedRows.map((r) => [r.node_id, r.approved_version]),
  );
  const current = new Map(currentRows.map((r) => [r.node_id, r]));
  const statuses = new Map<string, DisplayStatus>();
  for (const nodeId of new Set([...pending, ...current.keys()])) {
    statuses.set(
      nodeId,
      decideDisplayStatus(
        pending.has(nodeId),
        current.get(nodeId),
        approved.get(nodeId),
        forGood.has(`${nodeId}@${Number(current.get(nodeId)?.version)}`),
      ),
    );
  }
  return { statuses, approved };
}

// ─── My Drafts ──────────────────────────────────────────────────────────

export interface MyDraft {
  nestId: string;
  nodeId: string;
  title: string;
  /** "rejected" only when its review was declined for good; a send-back is
   *  a draft (PO-1723 EX-1). */
  status: "draft" | "rejected";
  /** Its newest review was sent back for changes and it hasn't been
   *  submitted since: My Work's Sent back list (glossary "Sent back"). */
  sentBack: boolean;
  /** The version that would go to review — what the submit dialog names. */
  version: number;
  updatedAt: string;
}

/**
 * Every unsubmitted (or rejected) document this person left behind, across
 * the nests they can see.
 *
 * The gap this closes: a draft that was never submitted has no
 * review_requests row, so it shows up in no queue and no inbox — the author
 * had no way to find it again short of remembering its title.
 *
 * Mirrors getDisplayStatus: the LATEST version row decides, and an open
 * review request means pending (that belongs in /me/work), not a draft.
 *
 * A draft's title lives on disk, not in SQL (buildTitleMap resolves it), so
 * neither a title search nor a title sort can be expressed in the query. Rather
 * than keep a SQL-paged path beside an in-memory one and have the two disagree
 * on how many drafts there are, every mode reads the whole matching set —
 * capped, and a person's own drafts are a bounded list — then filters, sorts
 * and slices the page in memory. `total` is therefore always the number of
 * drafts whose document still exists, which is what the list shows.
 */
export async function listMyDrafts(params: {
  authorEmail: string;
  nestIds: string[];
  limit?: number;
  offset?: number;
  /** Free text matched against title, nest name and node id (case-insensitive). */
  q?: string;
  sort?: "updated" | "title";
  /** Nest id → display name, so `q` can match the nest a draft lives in. */
  nestNames?: Map<string, string>;
}): Promise<{ drafts: MyDraft[]; total: number }> {
  if (params.nestIds.length === 0) return { drafts: [], total: 0 };
  const db = getDb();
  const nestPlaceholders = params.nestIds.map(() => "?").join(",");
  // author + status leads the WHERE so idx_versions_author_status (migration
  // 034) carries it — that pair is far more selective than nest_id, and it
  // keeps this off a full scan of every version row on the server. Compared
  // with plain `=`: every email-storing column is written lowercased
  // (normalizeEmail on registration, migration 009 for legacy rows), and
  // LOWER() on the column would defeat the index.
  const where = `
      WHERE v.author = ?
        AND v.status IN ('draft', 'rejected')
        AND v.nest_id IN (${nestPlaceholders})
        AND v.version = (
          SELECT MAX(v2.version) FROM node_versions v2
           WHERE v2.nest_id = v.nest_id AND v2.node_id = v.node_id)
        AND NOT EXISTS (
          SELECT 1 FROM review_requests r
           WHERE r.nest_id = v.nest_id AND r.node_id = v.node_id
             AND r.status = 'pending')
        -- A conversation or a channel is chat, not a draft to submit (po-1797).
        AND ${DOCUMENTS_ONLY_SQL}`;
  const args = [params.authorEmail.toLowerCase(), ...params.nestIds];

  const limit = Math.min(Math.max(params.limit ?? 25, 1), 100);
  const offset = Math.max(params.offset ?? 0, 0);
  const q = params.q?.trim().toLowerCase() || "";
  // Ceiling on the scan: one person's own unsubmitted drafts, not a nest's
  // documents. A list past this is already telling them to clean up.
  const SCAN_CAP = 500;

  // ONE path for every sort and search. There used to be two — a SQL-paged one
  // for the default view and an in-memory one for title search/sort — and they
  // disagreed on `total`: SQL counted rows, the in-memory path counted rows
  // whose document still exists on disk. A single draft deleted outside the app
  // leaves its version row behind, so the same list reported 104 sorted by date
  // and 103 sorted by title (CU-wdqcq01cb3). The count a person reads has to be
  // the count of what they can actually see, so the existence filter now decides
  // it in every mode, and the SQL COUNT is gone rather than made to agree.
  const rows = (await db.all(
    `SELECT v.nest_id, v.node_id, v.status, v.version, v.created_at
       FROM node_versions v ${where}
      ORDER BY v.created_at DESC
      LIMIT ?`,
    [...args, SCAN_CAP],
  )) as Array<{
    nest_id: string;
    node_id: string;
    status: "draft" | "rejected";
    version: number;
    created_at: string;
  }>;

  // One title map per nest that actually has draft rows — never per node, and
  // never for a nest with nothing in the list (buildTitleMap scans the vault
  // directory). In parallel: the scans are independent I/O.
  const titlesByNest = new Map(
    await Promise.all(
      [...new Set(rows.map((r) => r.nest_id))].map(
        async (nestId): Promise<[string, Map<string, string>]> => [
          nestId,
          await buildTitleMap(nestId),
        ],
      ),
    ),
  );

  // How each document's newest review ended, in one read for the whole list.
  const verdicts = await lastVerdicts(rows);

  let drafts = rows
    // Deleting a document leaves its version rows behind (only nest deletion
    // clears the table), so the title map doubles as the existence check —
    // without it the list fills with ghosts of deleted drafts.
    .filter((r) => titlesByNest.get(r.nest_id)?.has(r.node_id))
    .map((r) => {
      const verdict = verdicts.get(`${r.nest_id}\u0000${r.node_id}`);
      return {
        nestId: r.nest_id,
        nodeId: r.node_id,
        title: titlesByNest.get(r.nest_id)!.get(r.node_id) || r.node_id,
        status: shownStatus(r.status, verdict === "reject") as MyDraft["status"],
        sentBack: verdict === "changes",
        // Number(): Postgres returns INTEGER columns fine, but stay explicit —
        // the modal renders this straight into copy.
        version: Number(r.version),
        updatedAt: r.created_at,
      };
    });

  if (q) {
    drafts = drafts.filter((d) =>
      [d.title, params.nestNames?.get(d.nestId) ?? "", d.nodeId].some((s) =>
        s.toLowerCase().includes(q),
      ),
    );
  }
  if (params.sort === "title") {
    drafts.sort((a, b) => a.title.localeCompare(b.title));
  }
  return { drafts: drafts.slice(offset, offset + limit), total: drafts.length };
}

// ─── Helpers ────────────────────────────────────────────────────────────

/** How each document's newest review ended without publishing ("changes" or
 *  "reject"), keyed nest+node; absent otherwise. getLastVerdict is this for one. */
async function lastVerdicts(
  docs: ReadonlyArray<{ nest_id: string; node_id: string }>,
): Promise<Map<string, "changes" | "reject">> {
  const out = new Map<string, "changes" | "reject">();
  const nests = [...new Set(docs.map((d) => d.nest_id))];
  for (const nestId of nests) {
    const ids = [...new Set(docs.filter((d) => d.nest_id === nestId).map((d) => d.node_id))];
    if (!ids.length) continue;
    const rows = (await getDb().all(
      `SELECT node_id, status, resolution_kind, requested_at FROM review_requests
        WHERE nest_id = ? AND node_id IN (${ids.map(() => "?").join(",")}) AND COALESCE(resolved_by, '') <> 'system:superseded'
        ORDER BY requested_at DESC, version DESC`,
      [nestId, ...ids],
    )) as Array<{ node_id: string; status: string; resolution_kind: string | null }>;
    const seen = new Set<string>();
    for (const r of rows) {
      if (seen.has(r.node_id)) continue;
      seen.add(r.node_id);
      if (r.status === "rejected") out.set(`${nestId}\u0000${r.node_id}`, verdictKind(r.resolution_kind));
    }
  }
  return out;
}

/** An agent's persona is named as a system account is: by its name, never its internal address. */
async function namePersonas(list: DocumentVersion[]): Promise<DocumentVersion[]> {
  const names = await personaNames(list.map((v) => v.editedBy));
  for (const v of list) v.editedBySystem ??= names.get(v.editedBy);
  return list;
}

function rowToVersion(row: any): DocumentVersion {
  return {
    version: row.version,
    content: "", // Content lives on disk, not in the versions table
    editedBy: row.author,
    editedBySystem: row.system_name ?? undefined,
    editedAt: row.created_at,
    changeNote: row.change_note || undefined,
    status: row.status,
    client: deserializeClient(row.client_json),
  };
}

/**
 * po-1568: ids whose newest non-system version row is unpublished (draft, in
 * review or sent back): the list form of readable-body's workingCopyIsPublished.
 * With `nodeId`, one indexed lookup for that node only.
 */
export async function unpublishedNodeIds(nestId: string, nodeId?: string): Promise<string[]> {
  const one = nodeId ? " AND node_id = ?" : "";
  const rows = (await getDb().all(
    `SELECT nv.node_id AS id
       FROM node_versions nv
       JOIN (SELECT node_id, MAX(version) AS v
               FROM node_versions
              WHERE nest_id = ?${one} AND author NOT LIKE ? ESCAPE '\\'
              GROUP BY node_id) latest
         ON latest.node_id = nv.node_id AND latest.v = nv.version
      WHERE nv.nest_id = ? AND nv.status IN ('draft', 'pending_review', 'rejected')`,
    [nestId, ...(nodeId ? [nodeId] : []), SYSTEM_AUTHOR_LIKE, nestId],
  )) as Array<{ id: string }>;
  return rows.map((r) => r.id);
}
