/**
 * Shared resolution of the body a caller is permitted to read.
 *
 * Public readers may only ever see a node's APPROVED version body — never
 * the on-disk working copy, which can hold unapproved draft edits. For
 * collaborators/stewards the working body is authoritative. Callers must
 * have already gated the node (filterAccessible / canReadNode); this only
 * swaps in the approved bytes for public readers so the single-node read,
 * `/context`, and `/export` can't drift on what a public agent sees.
 */
import { parseDocument, type ContextNode } from "@promptowl/contextnest-engine";
import { engineCache } from "./engine.js";
import { toNodeResponse, type NodeResponse } from "./service.js";
import { isPublicReader } from "../shared/access.js";
import { isStewardshipEnabled } from "../nests/service.js";
import { getApprovedVersion, getApprovedVersions, SYSTEM_AUTHOR_LIKE } from "../governance/version-service.js";
import { getDb } from "../db/client.js";
import { reconstructApproved } from "../governance/approved-body.js";
import { liveVersions } from "../governance/access-log.js";
import { hiddenSurfaceEdits, isHidden as isSurfaceHidden, anyHidden as anySurfaceHidden } from "../surfaces/draft-visibility.js";
import { approvedOnlyFor, approvedOnlyIdsFor, withheldDrafts } from "../governance/access-guard.js";

/** The version resolveReadableBody serves each node at, for the activity log. */
export async function readableVersions(
  nestId: string,
  userId: string,
  nodes: Array<{ id: string; frontmatter: { version?: unknown } }>,
): Promise<Record<string, number | null>> {
  if (!(await isPublicReader(nestId, userId))) {
    // po-1568: a view-only member is served the approved version of a withheld draft.
    const withheld = await withheldDrafts(nestId, userId);
    if (withheld.size === 0) return liveVersions(nodes);
    const live: Record<string, number | null> = liveVersions(nodes);
    const approved = await getApprovedVersions(nestId);
    for (const n of nodes) if (withheld.has(n.id)) live[n.id] = approved.get(n.id) ?? null;
    return live;
  }
  const approved = await getApprovedVersions(nestId);
  return Object.fromEntries(nodes.map((n) => [n.id, approved.get(n.id) ?? null]));
}

export async function resolveReadableBody(
  nestId: string,
  nodeId: string,
  userId: string,
  workingBody: string,
): Promise<string> {
  // A pending Surfaces edit (chat-derived draft) is served approved-only to
  // callers below write, like a public reader (security round 2, M1d).
  if (!(await isPublicReader(nestId, userId)) && !(await approvedOnlyFor(nestId, nodeId, userId))) return workingBody;
  return approvedReadableBody(nestId, nodeId);
}

/** The approved version's body, or "" when there is none / it won't replay. */
export async function approvedReadableBody(nestId: string, nodeId: string): Promise<string> {
  return (await approvedBodyOrNull(nestId, nodeId)) ?? "";
}

/** The approved version's body, or null when there is none / it won't replay. */
export async function approvedBodyOrNull(nestId: string, nodeId: string): Promise<string | null> {
  return (await approvedNodeOrNull(nestId, nodeId))?.body ?? null;
}

/** The approved version as a whole document (frontmatter and body), or null
 *  when there is none / it won't replay. */
async function approvedNodeOrNull(nestId: string, nodeId: string): Promise<ContextNode | null> {
  const approved = await getApprovedVersion(nestId, nodeId);
  if (approved == null) return null;
  try {
    const { versions } = await engineCache.get(nestId);
    const { raw } = await reconstructApproved(versions, nestId, nodeId, approved);
    return parseDocument(`${nodeId}.md`, raw, nodeId);
  } catch {
    return null;
  }
}

/**
 * The version of an agent or skill that RUNS (rollup 6, W-11): what an
 * orchestrator pulls from /runnables. Approved only, for every caller — the
 * owner's key included — because whoever pulls it executes it, and "an
 * unapproved edit never takes effect". The working copy only where there is
 * no approval at all (an ungoverned nest), no pending Surfaces edit and no
 * unapproved version on top (workingCopyIsPublished). Null: nothing approved to run.
 */
export async function runnableVersion(nestId: string, node: NodeResponse, governed: boolean, hidden: Awaited<ReturnType<typeof hiddenSurfaceEdits>>): Promise<NodeResponse | null> {
  if (await workingCopyRuns(nestId, node.id, governed, hidden)) return node;
  const approved = await approvedNodeOrNull(nestId, node.id);
  return approved ? toNodeResponse(approved) : null;
}

/**
 * Does the working copy itself run, with no approved version to run instead?
 * Only on an ungoverned nest, with no pending Surfaces edit on the node and no
 * unapproved version on top (workingCopyIsPublished — no version rows at all,
 * as in a nest imported before rows were kept, counts as published). Shared
 * by runnableVersion and the artifact page check (annotations readArtifact,
 * PO-1925). `governed` / `hidden` may be passed when the caller has them.
 */
export async function workingCopyRuns(
  nestId: string,
  nodeId: string,
  governed?: boolean,
  hidden?: Awaited<ReturnType<typeof hiddenSurfaceEdits>>,
): Promise<boolean> {
  if (governed ?? (await isStewardshipEnabled(nestId))) return false;
  if (isSurfaceHidden(hidden ?? (await hiddenSurfaceEdits(nestId)), nodeId)) return false;
  return workingCopyIsPublished(nestId, nodeId);
}

/**
 * The instructions an agent runs on (security N6): its approved body —
 * resolveExportBody, which on an ungoverned nest is the working copy — except
 * while a Surfaces edit is pending on the agent document, when ONLY the
 * approved body counts: a chat-derived draft is never executed.
 */
export async function agentInstructionsBody(nestId: string, nodeId: string, workingBody: string): Promise<string | null> {
  if (isSurfaceHidden(await hiddenSurfaceEdits(nestId), nodeId)) return approvedBodyOrNull(nestId, nodeId);
  return resolveExportBody(nestId, nodeId, workingBody);
}

/**
 * Body for the nest EXPORT — approved-only for EVERY caller (owner, steward,
 * public). Drafts never leave via export, regardless of role.
 *
 * - Governed nest: return the approved version's body, or `null` when the node
 *   has no approved version yet (caller-agnostic — the node is dropped).
 * - Ungoverned nest: the working copy is the published state — unless a
 *   writer that always drafts (an org contributor's suggestion, an agent's
 *   proposal) left an unapproved version on top (workingCopyIsPublished;
 *   rollup 6 red team F-1). Then the approved body.
 */
export async function resolveExportBody(
  nestId: string,
  nodeId: string,
  workingBody: string,
): Promise<string | null> {
  if (!(await isStewardshipEnabled(nestId)) && (await workingCopyIsPublished(nestId, nodeId))) return workingBody;
  return approvedBodyOrNull(nestId, nodeId);
}

/**
 * Is the working copy the published version? On an ungoverned nest every
 * ordinary write publishes, but a writer that always drafts leaves a newest
 * version that is a draft, in review or sent back. Anything else (no version
 * rows, as in a nest imported before rows were kept; a published newest row)
 * is its working copy.
 */
export async function workingCopyIsPublished(nestId: string, nodeId: string): Promise<boolean> {
  const row = (await getDb().get(
    `SELECT status FROM node_versions WHERE nest_id = ? AND node_id = ? AND author NOT LIKE ? ESCAPE '\\' ORDER BY version DESC LIMIT 1`,
    [nestId, nodeId, SYSTEM_AUTHOR_LIKE],
  )) as { status: string } | undefined;
  return !row || !UNPUBLISHED.has(row.status);
}
const UNPUBLISHED = new Set(["draft", "pending_review", "rejected"]);

/**
 * For a caller below write, swap the working copy of every node with a
 * pending Surfaces edit for its approved body (security round 3, N4): the
 * one helper graph, views and tables use, the same rule as get/search.
 */
export async function swapSurfaceEditBodies<T extends { id: string; body?: string }>(nestId: string, userId: string, docs: T[]): Promise<T[]> {
  const edits = await approvedOnlyIdsFor(nestId, userId);
  if (!anySurfaceHidden(edits)) return docs;
  return Promise.all(docs.map(async (d) => (isSurfaceHidden(edits, d.id) ? { ...d, body: await approvedReadableBody(nestId, d.id) } : d)));
}
