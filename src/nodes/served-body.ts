/**
 * The body a caller is served for one node — the shared read path (PO-1855).
 * context_get, search and the other MCP reads pick their body here, and so do
 * include_links and the document page's embed (GET …/nodes/:id/embed), so the
 * rules live once: the per-node gate, the approved version under stewardship,
 * a never-approved draft only for the people the UI shows it to, never a
 * headless key or a hired agent.
 */
import { parseDocument, type ContextNode, type VersionManager } from "@promptowl/contextnest-engine";
import { agentPrincipalOf, parseAgentPrincipalEmail } from "../agents/principals.js";
import { getDb } from "../db/client.js";
import { workingCopyIsPublished } from "./readable-body.js";
import { reconstructApproved } from "../governance/approved-body.js";
import * as versions from "../governance/version-service.js";
import { approvedOnlyFor, canReadNode, seesOwnDraft } from "../governance/access-guard.js";
import { ownsWorkingDraft } from "../governance/org-contribution.js";
import { isStewardshipEnabled } from "../nests/service.js";
import { isPublicReader, resolveNestAccess } from "../shared/access.js";
import { resolveNodeGrant } from "../governance/grants-service.js";
import { isHeadlessIdentity } from "../auth/headless.js";
import { getNodeForCaller } from "./service.js";
import type { ReadLinked } from "./wiki-embeds.js";
import { projectHiddenLinks } from "./hidden-links.js";

/** Who is reading, and where the call records what it served. */
export interface BodyReadContext {
  nestId: string;
  userId: string;
  userEmail: string;
  versionManager: VersionManager;
  capability?: "read" | "write";
  /** node id → the version served (the activity log reads it back). */
  servedVersions?: Map<string, number>;
  /** node id → bytes served. */
  servedBytes?: Map<string, number>;
}

// Resolve the LLM-visible body for a node. When the nest enforces
// stewardship, the LLM must NEVER see post-approval edits — return the
// reconstructed approved version. Without stewardship, the latest
// on-disk body is fine (every save is auto-approved). Returns null
// when stewardship is on but the node has no approved version yet, so
// callers can skip it instead of leaking draft content.
/**
 * What a caller that has ALREADY gated a whole list can hand resolveLlmBody so
 * it does no per-node lookups of its own. `filterAccessible` is the batched
 * form of `canReadNode` (same resolution, one query set for the list), so a
 * node that came out of it needs no second check; the nest's stewardship flag
 * and its approved-version map are one read each for the whole nest. Build
 * with `batchedBodyGate`.
 */
export interface BatchedBodyGate {
  /** The node passed filterAccessible for this caller. */
  accessChecked: true;
  stewardshipEnabled: boolean;
  /** node id → approved version; null when stewardship is off. */
  approvedVersions: Map<string, number> | null;
}

export async function batchedBodyGate(nestId: string): Promise<BatchedBodyGate> {
  const stewardshipEnabled = await isStewardshipEnabled(nestId);
  return {
    accessChecked: true,
    stewardshipEnabled,
    approvedVersions: stewardshipEnabled
      ? await versions.getApprovedVersions(nestId)
      : null,
  };
}

export async function resolveLlmBody(
  ctx: BodyReadContext,
  node: ContextNode,
  gate?: BatchedBodyGate,
): Promise<string | null> {
  const got = await resolveLlmBodyGated(ctx, node, gate);
  const body = got === null ? null : await projectHiddenLinks(got.text, {
    nestId: ctx.nestId, id: node.id, userEmail: ctx.userEmail,
    version: ctx.servedVersions?.get(node.id) ?? null,
  }, linkedReader(ctx));
  if (body !== null) ctx.servedBytes?.set(node.id, Buffer.byteLength(body, "utf8"));
  return body;
}

/** Is `nodeId` under the calling agent principal's own memory folder? The
 *  address is checked first (pure), the identity only on a match. */
async function isOwnAgentMemory(ctx: BodyReadContext, nodeId: string): Promise<boolean> {
  const who = parseAgentPrincipalEmail(ctx.userEmail);
  if (!who || who.nestId !== String(ctx.nestId).toLowerCase()) return false;
  if (!nodeId.startsWith(`nodes/agents/${who.handle}/memory/`)) return false;
  const p = await agentPrincipalOf(ctx.userId);
  if (!p || p.handle !== who.handle || p.nestId !== who.nestId) return false;
  // The folder is writable by any editor: only text the agent wrote itself
  // skips review. One version by anyone else (system stamps aside) withholds it.
  const v = (await getDb().get(
    `SELECT MAX(CASE WHEN LOWER(author) = ? THEN 1 ELSE 0 END) AS mine,
            MAX(CASE WHEN LOWER(author) <> ? AND author NOT LIKE 'system:%' THEN 1 ELSE 0 END) AS other
       FROM node_versions WHERE nest_id = ? AND node_id = ?`,
    [p.email, p.email, ctx.nestId, nodeId],
  )) as { mine: number | null; other: number | null } | undefined;
  return Number(v?.mine) === 1 && Number(v?.other) !== 1;
}

/** A never-approved node's live draft, for whoever the UI shows it to (PO-1493):
 *  a member, or a visibility-only reader on their own draft. Never a headless
 *  key or a hired agent; a pending Surfaces edit stays hidden below write. */
export async function liveDraftForCaller(ctx: BodyReadContext, node: ContextNode): Promise<string | null> {
  const { nestId, userId, userEmail } = ctx;
  if ((await versions.getApprovedVersion(nestId, node.id)) != null) return null;
  if (!(await canReadNode(nestId, node.id, userId, userEmail))) return null;
  if ((await isHeadlessIdentity(userId)) || (await agentPrincipalOf(userId))) return null;
  if (await approvedOnlyFor(nestId, node.id, userId)) return null;
  if ((await isPublicReader(nestId, userId)) && !(await seesOwnDraft(nestId, node.id, userId, userEmail))) {
    return null;
  }
  const live = Number(node.frontmatter?.version);
  if (Number.isInteger(live) && live > 0) ctx.servedVersions?.set(node.id, live);
  return node.body || "";
}

/** The body context_get serves this caller for `node`, and its version; null
 *  when it is withheld (no approved version they may read, no draft of theirs).
 *  `body` is always the document's body: an approved version, replayed as the
 *  whole stored file, is parsed, never guessed at. `raw` is what context_get
 *  hands an agent (the whole file for an approved version).
 *  One choice for context_get, include_links and the document page's embed. */
export async function servedBodyFor(
  ctx: BodyReadContext,
  node: ContextNode,
): Promise<{ body: string; raw: string; version: number | null; draft: boolean; whole: boolean } | null> {
  ctx.servedVersions ??= new Map();
  const got = await resolveLlmBodyGated(ctx, node);
  if (got !== null) {
    ctx.servedBytes?.set(node.id, Buffer.byteLength(got.text, "utf8"));
    const body = got.whole ? (parseDocument(`${node.id}.md`, got.text, node.id).body ?? "") : got.text;
    return { body, raw: got.text, version: ctx.servedVersions.get(node.id) ?? null, draft: false, whole: got.whole };
  }
  // Never approved: the caller's draft, by id only — search, query and
  // resolve still skip it.
  const draft = await liveDraftForCaller(ctx, node);
  if (draft === null) return null;
  ctx.servedBytes?.set(node.id, Buffer.byteLength(draft, "utf8"));
  return { body: draft, raw: draft, version: ctx.servedVersions.get(node.id) ?? null, draft: true, whole: false };
}

/** How a linked node reads for this caller: context_get's read — the same
 *  gate (archived is not there) and the same body. `ownDraft`: the page's
 *  embed also shows a person their own working draft, as the page does. */
export function linkedReader(ctx: BodyReadContext, opts: { ownDraft?: boolean } = {}): ReadLinked {
  return async (id) => {
    // Internal link reads have no REST middleware. An ungoverned nest's
    // canReadNode assumes that outer gate ran; reproduce it for scoped guests.
    const access = await resolveNestAccess(ctx.nestId, ctx.userId);
    if (access.permission === "none" && !(await resolveNodeGrant(ctx.nestId, ctx.userId, id))) return null;
    let node: ContextNode;
    try {
      node = await getNodeForCaller(ctx.nestId, { id }, ctx.userId, ctx.userEmail);
    } catch {
      return null;
    }
    if (
      opts.ownDraft &&
      ctx.capability !== "read" &&
      !(await isHeadlessIdentity(ctx.userId)) &&
      !(await agentPrincipalOf(ctx.userId)) &&
      (await ownsWorkingDraft(ctx.nestId, node.id, ctx.userEmail))
    ) {
      return { node, body: node.body || "", version: Number(node.frontmatter.version) || null, own: true };
    }
    const served = await servedBodyFor(ctx, node);
    return served && { node, body: served.body, version: served.version, own: false };
  };
}

async function resolveLlmBodyGated(
  ctx: BodyReadContext,
  node: ContextNode,
  gate?: BatchedBodyGate,
): Promise<{ text: string; whole: boolean } | null> {
  if (!gate?.accessChecked) {
    const access = await resolveNestAccess(ctx.nestId, ctx.userId);
    if (access.permission === "none" && !(await resolveNodeGrant(ctx.nestId, ctx.userId, node.id))) return null;
  }
  // Enforce the SAME per-node access gate as the REST retrieval path. This was
  // missing here — MCP callers bypassed canUserAccess and could read every
  // approved node's body regardless of document/tag/steward scope. Route through
  // canReadNode (the REST helper); deny → return null so callers skip the node
  // instead of leaking it. Strictly more restrictive; can only remove access.
  // A caller that already ran the list through filterAccessible (the batched
  // form of the same check) says so with `gate`, and skips the per-node query.
  if (
    !gate?.accessChecked &&
    !(await canReadNode(ctx.nestId, node.id, ctx.userId, ctx.userEmail))
  ) {
    return null;
  }
  const stewardship = gate
    ? gate.stewardshipEnabled
    : await isStewardshipEnabled(ctx.nestId);
  if (!stewardship) {
    // A pending Surfaces edit is a chat-derived draft: below write, the
    // approved body only (security round 2, M1d).
    // So is an unapproved version a writer that always drafts left on top
    // (an org contributor's suggestion; rollup 6 red team F-1).
    if ((await approvedOnlyFor(ctx.nestId, node.id, ctx.userId)) || !(await workingCopyIsPublished(ctx.nestId, node.id))) {
      const approvedV = await versions.getApprovedVersion(ctx.nestId, node.id);
      if (approvedV == null) return null;
      try {
        const raw = (await reconstructApproved(ctx.versionManager, ctx.nestId, node.id, approvedV)).raw;
        ctx.servedVersions?.set(node.id, approvedV);
        return { text: raw, whole: true };
      } catch {
        return null;
      }
    }
    // Ungoverned: the live body, which is the document's current version.
    const live = Number(node.frontmatter?.version);
    if (Number.isInteger(live) && live > 0) ctx.servedVersions?.set(node.id, live);
    return { text: node.body || "", whole: false };
  }
  // A hired agent's own memory (agents/principals.ts): the agent reads the
  // whole working copy of what it was told, in review or not, under
  // nodes/agents/<its handle>/memory/ — and nothing else unapproved.
  if (await isOwnAgentMemory(ctx, node.id)) {
    const live = Number(node.frontmatter?.version);
    if (Number.isInteger(live) && live > 0) ctx.servedVersions?.set(node.id, live);
    return { text: node.body || "", whole: false };
  }
  const approved = gate
    ? (gate.approvedVersions?.get(node.id) ?? null)
    : await versions.getApprovedVersion(ctx.nestId, node.id);
  if (approved == null) return null;
  try {
    const raw = (await reconstructApproved(ctx.versionManager, ctx.nestId, node.id, approved)).raw;
    ctx.servedVersions?.set(node.id, approved);
    return { text: raw, whole: true };
  } catch (err) {
    console.error("reconstructVersion failed", node.id, approved, err);
    return null;
  }
}

