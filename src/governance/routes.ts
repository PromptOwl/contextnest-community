/**
 * Governance Routes — API endpoints for stewardship, reviews, and versions.
 *
 * Two route sets:
 * - governanceRoutes: mounted at /nests/:nestId (stewards, review-queue)
 * - governanceNodeRoutes: mounted at /nests/:nestId/nodes BEFORE nodeRoutes catch-all
 */

import { displayNames } from "../channels/message-meta.js";
import { personaNames } from "../metacognition/managed.js";
import { DECISION_FILTERS, nestDecisions, parseDecisionFilter, parseDecisionPaging } from "./decision-service.js";
import { isChannelId, isChannelNode } from "../channels/channel-node.js";
import { Hono } from "hono";
import { recordNodeAccess } from "./access-log.js";
import type { AuthEnv } from "../auth/middleware.js";
import { isPublicReader, resolveNestAccess } from "../shared/access.js";
import { isCommentGuest } from "../annotations/public-comments.js";
import { config } from "../config.js";
import { ANON_USER_ID } from "../shared/constants.js";
import {
  orgContributorRequesters,
  submitReviewVerdict,
  credentialMayContribute,
} from "./org-contribution.js";
import {
  CodedError,
  ValidationError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from "../shared/errors.js";
import { canSeeRoster, listNestPeople } from "../nests/people-service.js";
import { assertSafeNodeId } from "../shared/node-id.js";
import { requestBaseUrl } from "../shared/base-url.js";
import { attributeRequest, readClient } from "../shared/client-metadata.js";
import { getDb } from "../db/client.js";
import * as stewardship from "./stewardship-service.js";
import * as reviews from "./review-service.js";
import { scopedReviewQueue } from "./scoped-review-queue.js";
import * as feed from "./feed-service.js";
import * as comments from "./comment-service.js";
import * as versions from "./version-service.js";
import * as externalEdits from "./external-edit-service.js";
import { loadStewardsConfig } from "./stewards-parser.js";
import { isSuperAdmin } from "./access-service.js";
import { engineCache } from "../nodes/engine.js";
import { isPrimeDocument } from "./prime-service.js";
import { personalNestRefusal, surfacesPersonalOwner } from "../surfaces/draft-visibility.js";
import { adminFolderRefusal } from "../surfaces/admin-folders.js";
import {
  updateNode,
  bodyOnly,
  propertiesOfNode,
  propertiesOfRaw,
  deleteNode,
  deleteFolder,
  isIdUnderFolder,
  vaultFolderExists,
} from "../nodes/service.js";
import * as agentActivity from "./agent-activity-service.js";
import { logTaskInteraction } from "../nodes/task-log.js";
import { listTaskActivity } from "../nodes/task-activity.js";
import { trackEvent } from "../telemetry/tracker.js";
import { deleteNest, archiveNest } from "../nests/service.js";
import {
  canReadNode,
  canSeeToDecide,
  callerCanReadNode,
  filterAccessible,
  resolveCallerEmail,
  canRequestDeletion,
  versionHistoryScope,
  versionVisible,
  liveVersionOf,
  canReadVersionNumber,
  type VersionHistoryScope,
} from "./access-guard.js";
import { handleAnnotationReply } from "../annotations/routes.js";
import { notifyComment } from "./mention-notify.js";
import { isArchivedForCaller } from "../nodes/service.js";
import { readableDeletionRequests } from "./access-guard.js";

const CHANNEL_USES_THREADS =
  "A channel takes messages as threads: POST …/nodes/<channel id>/annotations (reply: …/annotations/<thread>/comments), or MCP context_comment.";

// ═════════════════════════════════════════════════════════════════════════
// Nest-level routes (mounted at /:nestId)
// ═════════════════════════════════════════════════════════════════════════

/** Parse a ?limit= query into a sane bound. A non-numeric value (e.g. "abc")
 *  is truthy, so `|| "100"` never fires and parseInt yields NaN — which then
 *  slips through `?? 100` and makes slice(0, NaN) return an empty list. Guard
 *  NaN / out-of-range explicitly and cap at 1000. */
function parseLimit(raw: string | undefined, def = 100, max = 1000): number {
  const n = parseInt(raw ?? "", 10);
  if (Number.isNaN(n) || n < 1) return def;
  return Math.min(n, max);
}

export const governanceRoutes = new Hono<AuthEnv>();

// GET /nests/:nestId/stewards?scope=tag&search=architect
governanceRoutes.get("/stewards", async (c) => {
  const nestId = c.req.param("nestId")!;
  const scope = c.req.query("scope") as any;
  const search = c.req.query("search");
  const stewards = await stewardship.listStewards({
    nestId,
    scope: scope || undefined,
    search: search || undefined,
  });
  // Annotate each row with the user's collaborator access and merged
  // effective roles so the UI can show the full picture (a steward may also
  // be a write collaborator, etc.). Cached per email across rows.
  const cache = new Map<
    string,
    { collaboratorRole: string | null; roles: string[] }
  >();
  const enriched = [];
  for (const s of stewards) {
    const key = s.userEmail.toLowerCase();
    let merged = cache.get(key);
    if (!merged) {
      merged = {
        collaboratorRole: await stewardship.getCollaboratorRole(nestId, s.userEmail),
        roles: await stewardship.resolveUserRoles(nestId, s.userEmail),
      };
      cache.set(key, merged);
    }
    enriched.push({ ...s, ...merged });
  }
  const ownerEmail = await stewardship.getNestOwnerEmail(nestId);
  return c.json({ stewards: enriched, ownerEmail });
});

// POST /nests/:nestId/stewards
// Accepts two shapes:
//   1) Multi-user: { scope, documentId?|tagName?, users: [{email, role}] }
//   2) Legacy single-user (fallback): { scope, email, role, nodePattern?, tagName? }
governanceRoutes.post("/stewards", async (c) => {
  const nestId = c.req.param("nestId")!;
  const body = await c.req.json<any>();
  const assignedBy = await getUserEmail(c);

  if (!body.scope) throw new ValidationError("scope is required");
  if (body.scope === "folder") {
    throw new ValidationError(
      "folder scope is no longer supported — use 'nest' or 'document'",
    );
  }

  // New shape: users[] array
  if (Array.isArray(body.users)) {
    const created = await stewardship.createStewardRecord({
      nestId,
      scope: body.scope,
      documentId: body.documentId,
      tagName: body.tagName,
      users: body.users,
      assignedBy,
      baseUrl: requestBaseUrl(c.req.url),
    });
    return c.json({ stewards: created }, 201);
  }

  // Legacy shape: single email
  if (!body.email) {
    throw new ValidationError("users[] or email is required");
  }
  const created = await stewardship.createStewardRecord({
    nestId,
    scope: body.scope,
    documentId: body.scope === "document" ? body.nodePattern : undefined,
    tagName: body.scope === "tag" ? body.tagName : undefined,
    users: [
      {
        email: body.email,
        role: body.role,
      },
    ],
    assignedBy,
    baseUrl: requestBaseUrl(c.req.url),
  });
  return c.json({ steward: created[0] }, 201);
});

// PATCH /nests/:nestId/stewards/:stewardId — change a steward's role and/or scope
governanceRoutes.patch("/stewards/:stewardId", async (c) => {
  const stewardId = c.req.param("stewardId")!;
  const body = await c.req.json<{
    role?: string;
    scope?: string;
    nodePattern?: string;
    tagName?: string;
  }>();
  if (!body.role && !body.scope) {
    throw new ValidationError("role or scope is required");
  }
  const steward = await stewardship.updateSteward(stewardId, {
    role: body.role as any,
    scope: body.scope as any,
    documentId: body.nodePattern,
    tagName: body.tagName,
  });
  return c.json({ steward });
});

// DELETE /nests/:nestId/stewards/:stewardId — soft-remove one row
governanceRoutes.delete("/stewards/:stewardId", async (c) => {
  const stewardId = c.req.param("stewardId")!;
  await stewardship.removeSteward(stewardId);
  return c.json({ removed: true });
});

// POST /nests/:nestId/stewards/sync
governanceRoutes.post("/stewards/sync", async (c) => {
  const nestId = c.req.param("nestId")!;
  const stewardsConfig = loadStewardsConfig(nestId);
  if (!stewardsConfig) {
    return c.json({ synced: 0, message: "No stewards.yaml found" });
  }
  const count = await stewardship.syncFromConfig(nestId, stewardsConfig);
  return c.json({ synced: count });
});

/** One page of a share holder's or document steward's narrowed queue (B-2). */
async function scopedPage(params: Parameters<typeof scopedReviewQueue>[0], limit: number, offset: number) {
  const { requests } = await scopedReviewQueue(params);
  return { requests: requests.slice(offset, offset + limit), total: requests.length };
}

// GET /nests/:nestId/review-queue[?status=&limit=&offset=&node=]
governanceRoutes.get("/review-queue", async (c) => {
  const nestId = c.req.param("nestId")!;
  const status = c.req.query("status") || "pending";
  const limit = parseInt(c.req.query("limit") || "50", 10);
  const offset = parseInt(c.req.query("offset") || "0", 10);
  const email = await getUserEmail(c);

  // A visibility-only reader (anyone reaching the nest only because it is
  // 'org' or 'public' — an org contributor among them) sees their OWN
  // requests here, not everyone's: a request names an unapproved draft, and
  // drafts are private to the people who work on the nest (CU-wdqcq05rz6).
  const ownOnly = await isPublicReader(nestId, c.get("userId"));
  // ?node= — one document's request: the review pane reads the request it
  // shows, which a page in priority order may not hold (PO-1686).
  const node = c.req.query("node") ? assertSafeNodeId(c.req.query("node")!) : undefined;
  // A document the caller can't read answers like one with no request, so
  // naming an id is no existence or title oracle (red team R2-F2).
  if (node && (await cannotRead(c, nestId, node, email))) return c.json({ requests: [], total: 0 });
  // Someone who reaches the nest only through a share or a document/tag
  // steward row (walk-through 2, B-2) sees the requests they may decide and
  // their own, never the nest's whole queue (scopedReviewQueue, one rule with
  // My Work). Paged after the narrowing, so the total is theirs.
  const result = (await resolveNestAccess(nestId, c.get("userId"))).permission === "none"
    ? await scopedPage({ nestId, email, status: status as any, nodeId: node }, limit, offset)
    : await reviews.getReviewQueue({
        nestId,
        status: status as any,
        ...(ownOnly ? { requestedByEmail: email.toLowerCase() } : {}),
        ...(node ? { nodeId: node } : {}),
        limit,
        offset,
      });

  // Annotate each request with the caller's authoritative review capability
  // (the SAME check approve/reject enforce — handles admin/owner/steward scope
  // + separation-of-duties). The UI gates the Review button + queue off this
  // instead of re-deriving steward scope client-side, which diverged for
  // reviewer-stewards reaching the nest via public visibility (CU-wdqcpzudt3
  // follow-up). Resolved for the whole page at once, not per row.
  const verdicts = await stewardship.canUserApproveMany(
    nestId,
    result.requests.map((r) => r.nodeId),
    email,
  );
  // "Org contributor (not a collaborator)": the requester reaches this nest
  // only through the org-contributions setting — the reviewer should know the
  // author isn't someone they added.
  const agentNames = await personaNames(result.requests.map((r) => r.requestedBy));
  // People by display name too (PO-1640), so the pane never shows an email
  // for someone who set a name.
  const peopleNames = await displayNames(result.requests.map((r) => r.requestedBy));
  const contributors = await orgContributorRequesters(
    nestId,
    result.requests.map((r) => r.requestedBy),
  );
  const requests = result.requests.map((r) => ({
    ...r,
    canReview: verdicts.get(r.nodeId)?.allowed ?? false,
    requestedByOrgContributor: contributors.has(r.requestedBy.toLowerCase()),
    ...(agentNames.has(r.requestedBy)
      ? { requestedByName: agentNames.get(r.requestedBy) }
      : peopleNames.has(r.requestedBy.toLowerCase())
        ? { requestedByName: peopleNames.get(r.requestedBy.toLowerCase()) }
        : {}),
  }));

  return c.json({ ...result, requests });
});

/**
 * POST /nests/:nestId/review-queue/bulk — approve or reject several pending
 * documents in one call.
 *
 * A wrapper over the single-document operations, never a parallel one: each
 * item runs through the same `approve`/`reject` the one-at-a-time flow uses,
 * so permission resolution, state validation, history and notifications are
 * identical per document. Partial success is the normal outcome — one item's
 * refusal (not a steward for it, already resolved, changed since the queue was
 * loaded) must not roll back or block the rest, so every item is reported.
 *
 * Sequential on purpose: these writes land in one vault, and firing them
 * together would just contend for the same write lock.
 */
const BULK_REVIEW_LIMIT = 50;

governanceRoutes.post("/review-queue/bulk", async (c) => {
  const nestId = c.req.param("nestId")!;
  const body = await c.req.json<{
    nodeIds?: string[];
    action?: "approve" | "reject";
    note?: string;
    /** Reject only: "reject" declines for good; absent or "changes" sends
     *  back for changes (the single route's default). */
    kind?: "changes" | "reject";
    /** Approve only: the version of each document the reviewer was shown. */
    baseVersions?: Record<string, number>;
    client?: unknown;
  }>();
  const baseVersions = body.baseVersions;
  if (
    baseVersions !== undefined &&
    (typeof baseVersions !== "object" || baseVersions === null || Array.isArray(baseVersions) || !Object.values(baseVersions).every(Number.isInteger))
  ) {
    throw new ValidationError("baseVersions must map a document id to the integer version you were shown");
  }
  // Every route that turns a caller-supplied id into a storage read goes
  // through this chokepoint. The pending-review row lookup would refuse a
  // traversal id anyway, but that is an implicit guard the next refactor could
  // lose — the explicit one costs nothing here.
  const nodeIds = [...new Set(body.nodeIds ?? [])].map(assertSafeNodeId);
  if (nodeIds.length === 0) {
    throw new ValidationError("Select at least one document to review");
  }
  if (nodeIds.length > BULK_REVIEW_LIMIT) {
    throw new ValidationError(
      `Up to ${BULK_REVIEW_LIMIT} documents at a time — you selected ${nodeIds.length}.`,
    );
  }
  if (body.action !== "approve" && body.action !== "reject") {
    throw new ValidationError("action must be approve or reject");
  }
  // Same rule as the single-document route: a rejection says why.
  if (body.action === "reject" && !body.note) {
    throw new ValidationError("Rejection note is required");
  }

  const userEmail = await getUserEmail(c);
  // Same answer as the single routes: a document the caller can't read is
  // "not in review", never decided (red team R2-F1, R2-F3).
  const unreadable = new Set<string>();
  for (const id of nodeIds) if (await cannotRead(c, nestId, id, userEmail)) unreadable.add(id);
  const decidable = nodeIds.filter((id) => !unreadable.has(id));
  // Keyed by the same decoded id the documents are (red team R2-F5).
  const seen = baseVersions && Object.fromEntries(Object.entries(baseVersions).map(([k, v]) => [assertSafeNodeId(k), v]));
  const baseUrl = requestBaseUrl(c.req.url);
  // One batch is one call: validated once, recorded on the batch's trace row,
  // and carried onto every version the approvals seal (§9.4).
  const client = attributeRequest(c, body.client);
  let results: Array<{ nodeId: string; ok: boolean; error?: string }> = [];
  if (decidable.length === 0) {
    // nothing this caller may decide
  } else if (body.action === "approve") {
    // One engine publish for the whole batch — one checkpoint, one index rebuild.
    results = await reviews.approveMany({
      nestId,
      nodeIds: decidable,
      approvedBy: userEmail,
      deciderKeyId: c.get("apiKeyId") ?? null,
      note: body.note,
      baseVersions: seen,
      baseUrl,
      client,
    });
  } else {
    for (const nodeId of decidable) {
      try {
        await reviews.reject({
          nestId,
          nodeId,
          rejectedBy: userEmail,
          deciderKeyId: c.get("apiKeyId") ?? null,
          note: body.note!,
          kind: body.kind === "reject" ? "reject" : "changes",
          baseUrl,
        });
        results.push({ nodeId, ok: true });
      } catch (err: any) {
        results.push({ nodeId, ok: false, error: err?.message || "Failed" });
      }
    }
  }
  // In the order asked, the unreadable ones answered like missing ones.
  const byId = new Map(results.map((r) => [r.nodeId, r]));
  results = nodeIds.map((id) => byId.get(id) ?? { nodeId: id, ok: false, error: reviews.NOT_IN_REVIEW });
  // No override path here: forcing past a refusal is a per-document decision.
  return c.json({
    action: body.action,
    succeeded: results.filter((r) => r.ok).length,
    failed: results.filter((r) => !r.ok).length,
    results,
  });
});

// ─── Deletion requests ──────────────────────────────────────────────────

/**
 * Owner/admin gate for the bulk deletions the middleware only holds at
 * 'write' — that tier is calibrated for ONE document (DELETE /nodes/:id).
 * Deleting a folder or a nest destroys many at once, so it sits with nest
 * management instead.
 *
 * One helper, not a check per branch: the direct route and the honour path
 * must assert the same policy, or honouring a request becomes the way around
 * the direct route. Returns an error response, or null to proceed.
 */
function denyUnlessNestManager(c: any, what: string) {
  const permission = c.get("nestPermission");
  if (permission === "owner" || permission === "admin") return null;
  return c.json(
    {
      error: `Only the nest owner or an admin can delete ${what}. Request its deletion instead, or ask an admin to action it.`,
    },
    403,
  );
}
/** Editor gate for the two request-deletion routes (see canRequestDeletion). */
async function mayRequestDeletion(c: any, nestId: string, nodeId: string) {
  return canRequestDeletion({
    nestId,
    userId: c.get("userId"),
    userEmail: await getUserEmail(c),
    nodeId,
    // The middleware promotes open-mode callers; resolving fresh would miss it.
    permission: c.get("nestPermission"),
  });
}

/** 403 unless the caller may request this deletion. */
function denyUnlessEditor(allowed: boolean, c: any, what: string) {
  if (allowed) return null;
  return c.json(
    {
      error: `Only an editor, a nest admin, or the nest owner can request the deletion of ${what}.`,
    },
    403,
  );
}

// Resolving a request is write-tier — the middleware already requires 'write'
// for those paths, the same gate DELETE /nodes/:id passes, so no extra check.

// POST /nests/:nestId/delete-folder — delete a folder and every document
// under it. Owner/admin only: a folder delete is many document deletes at
// once, so it sits at the same tier as deleting the nest, not at 'write'.
governanceRoutes.post("/delete-folder", async (c) => {
  const nestId = c.req.param("nestId")!;
  const denied = denyUnlessNestManager(c, "a folder");
  if (denied) return denied;
  const body = await c.req.json<{ folder?: string }>().catch(() => ({}) as any);
  if (!body.folder?.trim()) {
    throw new ValidationError("folder is required");
  }
  const deleted = await deleteFolder(
    nestId,
    body.folder.trim(),
    await getUserEmail(c),
  );
  return c.json({ deleted: deleted.length, nodeIds: deleted });
});

// POST /nests/:nestId/request-deletion — flag a whole FOLDER or the NEST.
// The middleware admits read-tier here (the path suffix matches its
// request-deletion exception), so the editor gate below is what actually
// decides: a viewer who can see the nest still cannot propose destroying part
// of it. A folder or nest flag needs a NEST-scope editor row specifically.
// Per-document flags keep their own route under /nodes/:nodeId.
governanceRoutes.post("/request-deletion", async (c) => {
  const nestId = c.req.param("nestId")!;
  const denied = denyUnlessEditor(
    await mayRequestDeletion(c, nestId, ""),
    c,
    "a folder or a nest",
  );
  if (denied) return denied;
  const body = await c.req
    .json<{ targetType?: string; target?: string; reason?: string }>()
    .catch(() => ({}) as any);
  const reason = body.reason?.trim();
  if (!reason) {
    throw new ValidationError("A reason for the deletion request is required");
  }
  if (
    body.targetType !== "folder" &&
    body.targetType !== "nest" &&
    body.targetType !== "nest_archive"
  ) {
    throw new ValidationError(
      'targetType must be "folder", "nest" or "nest_archive" — flag a single document via POST /nests/:nestId/nodes/:nodeId/request-deletion',
    );
  }

  // Normalize the target so two people flagging "api/limits" and "/api/limits/"
  // collide on the pending index instead of raising two requests.
  const target = reviews.isNestTarget(body.targetType)
    ? nestId
    : (body.target || "").trim().replace(/^\/+|\/+$/g, "").replace(/^nodes\//, "");
  if (body.targetType === "folder" && !target) {
    throw new ValidationError("target (the folder path) is required");
  }

  // Refuse a flag on a folder that isn't there (no documents under it and no
  // empty directory), or the queue fills with requests that delete nothing.
  if (body.targetType === "folder") {
    const { storage } = await engineCache.get(nestId);
    const docs = await storage.discoverDocuments();
    if (
      !docs.some((d) => isIdUnderFolder(d.id, target)) &&
      !(await vaultFolderExists(nestId, target))
    ) {
      return c.json({ error: `Folder not found: ${target}` }, 404);
    }
  }

  const request = await reviews.requestDeletion({
    nestId,
    nodeId: target,
    targetType: body.targetType,
    requestedBy: await getUserEmail(c),
    reason,
    baseUrl: requestBaseUrl(c.req.url),
  });
  return c.json({ request }, 201);
});

// GET /nests/:nestId/deletion-requests?status=pending|declined
governanceRoutes.get("/deletion-requests", async (c) => {
  const nestId = c.req.param("nestId")!;
  const raw = c.req.query("status");
  const status =
    raw === "declined" || raw === "all" ? raw : "pending";
  // Only requests about what the caller can read: each one names its target
  // and carries who asked and why (PO-1192).
  const userId = c.get("userId");
  const requests = await readableDeletionRequests(
    nestId,
    userId,
    await resolveCallerEmail(userId),
    await reviews.listDeletionRequests({ nestId, status }),
  );
  // Memory's Forget digests (document_archive), open and decided, as their
  // reviewer (and the nest's owners and admins) see them: lines, headline, outcomes.
  const { digestsFor } = await import("../memory/service.js");
  const digests = await digestsFor(nestId, userId);
  return c.json({ requests: [...requests, ...digests], total: requests.length + digests.length });
});

// POST /nests/:nestId/deletion-requests/:id/delete — honour the request.
governanceRoutes.post("/deletion-requests/:id/delete", async (c) => {
  const nestId = c.req.param("nestId")!;
  const request = await reviews.getDeletionRequest(c.req.param("id")!);
  if (!request || request.nestId !== nestId || request.status !== "pending") {
    return c.json({ error: "Deletion request not found" }, 404);
  }
  // Resolve the label BEFORE the delete — afterwards there's no document (or
  // nest) left to read one from, and the verdict notification needs it.
  const actor = await getUserEmail(c);
  const docTitle = await reviews.deletionTargetTitle(request);

  // Honouring must clear the SAME bar as deleting the thing directly — a
  // request is not a side door around /delete-folder or DELETE /nests/:id.
  if (reviews.isNestTarget(request.targetType) || request.targetType === "folder") {
    const denied = denyUnlessNestManager(
      c,
      request.targetType === "folder" ? "a folder" : "a nest",
    );
    if (denied) return denied;
  }

  if (request.targetType === "nest_archive") {
    // The editor asked for the nest to be put away, not destroyed. archiveNest
    // clears the pending nest_archive rows itself — it has to, since the owner
    // may archive directly instead of coming through this queue — so this row
    // is already gone and needs no explicit drop.
    await archiveNest(nestId);
  } else if (request.targetType === "nest") {
    // Nest rows cascade with the nest, so the request row goes with it.
    await deleteNest(nestId);
  } else if (request.targetType === "folder") {
    await deleteFolder(nestId, request.nodeId, actor);
    // A folder isn't node-keyed, so no purge took this row — drop it here so
    // an honoured request leaves the queue like the other two kinds.
    await reviews.dropDeletionRequest(request.id);
  } else {
    // deleteNode owns the review lock + tombstone, and its purge takes this row
    // with the node's other rows — so an honoured request leaves the queue.
    await deleteNode(nestId, request.nodeId, actor);
  }
  // Only the requester can learn the outcome from a notification — the
  // document (and its request row) are gone from every other surface.
  await reviews.notifyDeletionResolved({
    nestId,
    nodeId: request.nodeId,
    docTitle,
    outcome: "deleted",
    requestedBy: request.requestedBy,
    resolvedBy: actor,
    requestId: request.id,
    targetType: request.targetType,
    baseUrl: requestBaseUrl(c.req.url),
  });
  return c.json({ deleted: true, nodeId: request.nodeId });
});

// POST /nests/:nestId/deletion-requests/:id/decline
governanceRoutes.post("/deletion-requests/:id/decline", async (c) => {
  const nestId = c.req.param("nestId")!;
  const body = await c.req.json<{ note?: string }>().catch(() => ({}) as any);
  if (!body.note?.trim()) {
    throw new ValidationError("A note is required when declining");
  }
  const request = await reviews.declineDeletion({
    nestId,
    id: c.req.param("id")!,
    declinedBy: await getUserEmail(c),
    note: body.note.trim(),
    baseUrl: requestBaseUrl(c.req.url),
  });
  if (!request) return c.json({ error: "Deletion request not found" }, 404);
  return c.json({ request });
});

// POST /nests/:nestId/deletion-requests/:id/withdraw — requester cancels own request
governanceRoutes.post("/deletion-requests/:id/withdraw", async (c) => {
  const nestId = c.req.param("nestId")!;
  const request = await reviews.withdrawDeletionRequest({
    nestId,
    id: c.req.param("id")!,
    withdrawnBy: await getUserEmail(c),
  });
  if (!request) return c.json({ error: "Deletion request not found or not yours" }, 404);
  return c.json({ withdrawn: true, request });
});

// GET /nests/:nestId/feed?filter=all|changes|comments&limit=&offset=&resolved=include
// Comment activity on resolved threads is left out unless resolved=include.
// Activity feed: pending change submissions (the same rows the review queue
// shows, every field intact) interleaved with annotation activity (new
// comment threads + replies), newest first. ADDITIVE sibling of
// /review-queue — that endpoint (and the MCP context_review_queue tool)
// keep their exact shape. Comment items are access-filtered to documents
// the caller can read.
governanceRoutes.get("/feed", async (c) => {
  const nestId = c.req.param("nestId")!;
  const filterRaw = c.req.query("filter");
  const filter =
    filterRaw === "changes" || filterRaw === "comments" ? filterRaw : "all";
  const limit = parseLimit(c.req.query("limit"), 50, 200);
  // Cap offset: each source over-fetches offset+limit rows for the merge, so
  // an unbounded offset would grow that window (and the sort) without bound.
  const offsetRaw = parseInt(c.req.query("offset") ?? "", 10);
  const offset =
    Number.isNaN(offsetRaw) || offsetRaw < 0
      ? 0
      : Math.min(offsetRaw, 10_000);
  const userId = c.get("userId");
  // Same identity resolution as the review-queue handler above — the feed's
  // canReview must agree with the queue's for the same caller (the
  // access-guard resolver falls back to a different anonymous identity).
  const userEmail = await getUserEmail(c);

  const result = await feed.getNestFeed({
    nestId,
    userId,
    userEmail,
    filter,
    limit,
    offset,
    includeResolved: c.req.query("resolved") === "include",
  });
  return c.json({ ...result, filter, limit, offset });
});

// GET /nests/:nestId/stream?filter=needs|everything|documents|apps|agents|outside|people
//   &limit=&offset=            a page of changes (30, at most 100); the next
//                              page starts at the answer's activity_next_offset
//   &pending_limit=&pending_offset=   a page of what is pending (50, at most 100)
// The nest's Stream (PO-1629): drafts in review and edits made outside the
// app with whether the caller may decide each, the deletion and access
// requests the caller decides, the latest verdicts, and the nest's document
// stream, filtered to documents the caller can read. `needs_decision` counts
// only what the caller may decide (decision-service `waitingOn`). ?count=1
// answers with that count alone, for the Stream badge.
governanceRoutes.get("/stream", async (c) => {
  const nestId = c.req.param("nestId")!;
  const raw = c.req.query("filter");
  const filter = raw === undefined ? "everything" : parseDecisionFilter(raw);
  if (!filter) throw new ValidationError(`filter must be one of ${DECISION_FILTERS.join(", ")}`);
  const countOnly = c.req.query("count") === "1";
  const result = await nestDecisions({
    nestId,
    userId: c.get("userId"),
    userEmail: await getUserEmail(c),
    filter,
    countOnly,
    paging: parseDecisionPaging({
      limit: c.req.query("limit"),
      offset: c.req.query("offset"),
      pending_limit: c.req.query("pending_limit"),
      pending_offset: c.req.query("pending_offset"),
    }),
  });
  if (countOnly) return c.json({ needs_decision: result.needs_decision });
  return c.json(result);
});

// GET /nests/:nestId/agent-activity?scope=agents|all&agent=&limit=&offset=
// What agents did to this nest — every write whose `client` names an agent,
// plus deletions — newest first, each with an undo verdict. Owners, admins and
// reviewers only: the list holds just the documents the caller could undo.
governanceRoutes.get("/agent-activity", async (c) => {
  const nestId = c.req.param("nestId")!;
  const scope = c.req.query("scope") === "all" ? "all" : "agents";
  const agent = c.req.query("agent")?.trim() || undefined;
  const limit = parseLimit(c.req.query("limit"), 50, 200);
  const offsetRaw = parseInt(c.req.query("offset") ?? "", 10);
  const offset = Number.isNaN(offsetRaw) || offsetRaw < 0 ? 0 : Math.min(offsetRaw, 10_000);
  const userEmail = await getUserEmail(c);
  const page = await agentActivity.getAgentActivity({ nestId, userEmail, scope, agent, limit, offset });
  return c.json({ ...page, scope, ...(agent ? { agent } : {}) });
});

// POST /nests/:nestId/agent-activity/undo — body { nodeId, version }.
// Undo one change through the normal write paths (restore the previous
// version as a new one / discard a draft / delete a created document). 409
// with the reason when the document changed since or the change is in review.
governanceRoutes.post("/agent-activity/undo", async (c) => {
  const nestId = c.req.param("nestId")!;
  const body = await c.req
    .json<{ nodeId?: unknown; version?: unknown; client?: unknown }>()
    .catch(() => ({}) as { nodeId?: unknown; version?: unknown; client?: unknown });
  const nodeId = typeof body.nodeId === "string" ? assertSafeNodeId(body.nodeId) : "";
  const version = Number(body.version);
  const userEmail = await getUserEmail(c);
  const result = await agentActivity.undoChange({
    nestId,
    nodeId,
    version,
    userEmail,
    client: attributeRequest(c, body.client),
  });
  await trackEvent("node.undo_agent_change", { nestId, nodeId, version, effect: result.effect });
  return c.json({ ok: true, nodeId, undone: version, ...result });
});

// GET /nests/:nestId/external-edits
// List pending external (direct filesystem) edits awaiting approval.
// ?count=1 answers with the total only — for the tab badge, which has no use
// for the entries (the list is ~40 kB on a busy nest).
governanceRoutes.get("/external-edits", async (c) => {
  const nestId = c.req.param("nestId")!;
  // A rescan stages what it finds, which is a write, so it takes the tier
  // POST …/external-edits/scan takes. Below that the list is served as it
  // stands (PO-1192).
  const permission = c.get("nestPermission");
  const refresh =
    c.req.query("refresh") === "true" &&
    (permission === "owner" || permission === "admin" || permission === "write");
  if (refresh) {
    await externalEdits.scanNestForDrift(nestId, "user:refresh");
  }
  const entries = await readableExternalEdits(
    c,
    nestId,
    await externalEdits.listNestExternalEdits(nestId),
  );
  if (c.req.query("count") === "1") return c.json({ total: entries.length });
  return c.json({ entries, total: entries.length });
});

// POST /nests/:nestId/external-edits/scan
// Force a drift scan and return what was newly staged.
governanceRoutes.post("/external-edits/scan", async (c) => {
  const nestId = c.req.param("nestId")!;
  const actor = await getUserEmail(c);
  const result = await externalEdits.scanNestForDrift(nestId, actor);
  return c.json(result);
});

// GET /nests/:nestId/activity
// Nest-wide activity log — who did what across every node in the nest.
governanceRoutes.get("/activity", async (c) => {
  const nestId = c.req.param("nestId")!;
  const limit = parseLimit(c.req.query("limit"));
  const all = await comments.getActivity({ nestId, limit });
  // Only what the caller can read: an entry names a node, who touched it and
  // an excerpt, so a visibility-only reader gets approved documents' entries
  // and never a channel's, and a share grantee only their shared ones.
  const userId = c.get("userId");
  const readable = new Set(
    (
      await filterAccessible(
        nestId,
        userId,
        await resolveCallerEmail(userId),
        [...new Set(all.map((e) => e.nodeId))].map((id) => ({ id })),
      )
    ).map((n) => n.id),
  );
  return c.json({ activity: all.filter((e) => readable.has(e.nodeId)) });
});

// ═════════════════════════════════════════════════════════════════════════
// Node-level routes (mounted at /:nestId/nodes, BEFORE the CRUD catch-all)
// ═════════════════════════════════════════════════════════════════════════

export const governanceNodeRoutes = new Hono<AuthEnv>();

// GET /nests/:nestId/nodes/:nodeId/stewards
governanceNodeRoutes.get("/:nodeId{.+}/stewards", async (c) => {
  const nestId = c.req.param("nestId")!;
  const nodeId = c.req.param("nodeId")!;

  // Same node-level gate as /versions below: a document the caller cannot
  // open must not hand out who stewards it (that names it, and its people).
  const userId = c.get("userId");
  const userEmail = await resolveCallerEmail(userId);
  if (!(await canReadNode(nestId, nodeId, userId, userEmail))) {
    return c.json(
      { error: "Access denied — no steward assignment for this node" },
      403,
    );
  }

  const { stewards: resolved, fallbackToOwner, ownerEmail } =
    await stewardship.resolveStewardsWithFallback(nestId, nodeId);
  // Members see who reviews their work; a public reader is an outsider and
  // gets the roles without anyone's email address.
  const hideEmails = await isPublicReader(nestId, userId);
  return c.json({
    nodeId,
    stewards: resolved.map((r) => ({
      ...(hideEmails ? {} : { email: r.steward.userEmail }),
      role: r.steward.role,
      scope: r.steward.scope,
      ...(hideEmails ? {} : { source: r.source }),
      priority: r.priority,
    })),
    fallbackToOwner,
    ownerEmail: hideEmails ? null : ownerEmail,
  });
});

/** The version-history scope for this request's caller and credential. */
async function callerVersionScope(
  c: { get(key: "keyCapability"): unknown },
  nestId: string,
  nodeId: string,
  userId: string,
  userEmail: string,
  storage: Parameters<typeof liveVersionOf>[0],
): Promise<VersionHistoryScope> {
  return versionHistoryScope(nestId, nodeId, userId, userEmail, {
    readOnlyKey: c.get("keyCapability") === "read",
    liveVersion: () => liveVersionOf(storage, nodeId),
  });
}

/** A version row without who wrote it (and through which agent). */
function withoutEditor<T extends { editedBy?: string; editedBySystem?: string; client?: unknown }>(
  v: T,
): Omit<T, "editedBy" | "editedBySystem" | "client"> {
  const { editedBy: _e, editedBySystem: _s, client: _c, ...rest } = v;
  return rest;
}

// GET /nests/:nestId/nodes/:nodeId/versions
governanceNodeRoutes.get("/:nodeId{.+}/versions", async (c) => {
  const nestId = c.req.param("nestId")!;
  const nodeId = c.req.param("nodeId")!;

  // Same node-level gate the document read itself takes: the nest middleware
  // only clears the nest, and this route hands out every version's change log.
  // A public reader is limited to nodes with an approved version, so a doc that
  // never cleared review must not leak its drafts through its history.
  const userId = c.get("userId");
  const userEmail = await resolveCallerEmail(userId);
  if (!(await canReadNode(nestId, nodeId, userId, userEmail))) {
    return c.json(
      { error: "Access denied — no steward assignment for this node" },
      403,
    );
  }
  if (await isArchivedForCaller(nestId, nodeId, userEmail)) throw new NotFoundError("Node not found");

  // getVersions returns content:"" (bodies live on disk, not the table). Attach
  // each version's stored change log — the unified diff from the version before
  // it — which is one small file read apiece. Reconstructing every body here
  // instead would replay the chain once per row and ship N full copies of the
  // document just to open the history panel; the single body a caller actually
  // previews or restores is fetched by GET .../versions/:version.
  const { storage, versions: versionManager } = await engineCache.get(nestId);

  // Passing the node gate is not the same as reading every version (PO-1465):
  // a visibility-only reader sees the approved versions only (plus their own
  // draft), and identities stay with members on a full credential.
  const scope = await callerVersionScope(c, nestId, nodeId, userId, userEmail, storage);
  const allVersions = (await versions.getVersions(nestId, nodeId)).filter((v) =>
    versionVisible(scope, v),
  );
  const approved = await versions.getApprovedVersion(nestId, nodeId);

  // Who approved/rejected each version, and why — the row's "approved by X"
  // hint and the reviewer's reason render from this.
  const byVersion = await reviews.versionResolutions(nestId, nodeId);
  // People by display name, the email only on hover (#768 W3-2).
  const names = scope.identities
    ? await displayNames([...allVersions.map((v) => v.editedBy), ...[...byVersion.values()].map((r) => r.resolvedBy)].filter(Boolean))
    : new Map<string, string>();
  const nameOf = (email: string | null | undefined) => (email ? names.get(email.toLowerCase()) : undefined);

  const enriched = await Promise.all(
    allVersions.map(async (version) => {
      const r = byVersion.get(version.version);
      const v = scope.identities ? { ...version, editedByName: nameOf(version.editedBy) } : withoutEditor(version);
      const resolution = r
        ? {
            ...(scope.identities ? { resolvedBy: r.resolvedBy, resolvedByName: nameOf(r.resolvedBy) } : {}),
            resolutionStatus: r.status,
            // Reviewer notes are the team's discussion, not approved content.
            ...(scope.approvedOnly ? {} : { resolutionNote: r.resolutionNote }),
            resolutionKind: r.resolutionKind,
          }
        : {};
      // A change log is the diff from the version before, which may be one
      // this caller cannot see; they compare bodies they can fetch instead.
      if (scope.approvedOnly) return { ...v, ...resolution };
      try {
        const diff = await versionManager.getDiff(nodeId, version.version);
        return { ...v, ...resolution, diff: diff ?? undefined };
      } catch {
        return { ...v, ...resolution };
      }
    }),
  );

  return c.json({
    versions: enriched,
    approvedVersion: approved,
    currentVersion: allVersions[0]?.version || 0,
    // Verdicts on out-of-band edits. A rejection commits no content, so it has
    // no version row to hang off — it lives in the engine's chain-event log and
    // rides alongside the version list rather than inside it.
    externalEditVerdicts: scope.approvedOnly
      ? []
      : (await externalEdits.listExternalEditVerdicts(nestId, nodeId)).map((v) => {
          if (scope.identities) return v;
          const { actor: _actor, ...rest } = v;
          return rest;
        }),
  });
});

// GET /nests/:nestId/nodes/:nodeId/versions/:version — one version's full body,
// reconstructed on demand (keyframe + replay). Split out from the list above so
// opening the history panel costs N small diff reads instead of N chain replays.
governanceNodeRoutes.get("/:nodeId{.+}/versions/:version{[0-9]+}", async (c) => {
  const nestId = c.req.param("nestId")!;
  const nodeId = c.req.param("nodeId")!;
  const version = Number(c.req.param("version"));

  // Reconstructs a full historical body, so it takes the node read gate — a
  // public reader must not pull an unapproved version out of the chain.
  const userId = c.get("userId");
  const userEmail = await resolveCallerEmail(userId);
  if (!(await canReadNode(nestId, nodeId, userId, userEmail))) {
    return c.json(
      { error: "Access denied — no steward assignment for this node" },
      403,
    );
  }
  if (await isArchivedForCaller(nestId, nodeId, userEmail)) throw new NotFoundError("Node not found");

  const { storage, versions: versionManager } = await engineCache.get(nestId);
  // The node gate clears the document, not every version of it (PO-1465): a
  // visibility-only reader gets only what the version list shows them. Any
  // other version answers like one that does not exist.
  if (!(await canReadVersionNumber(nestId, nodeId, userId, userEmail, version, storage))) {
    return c.json({ error: "Version not found" }, 404);
  }
  // A historical version's full body is a read of that version: record it in
  // the activity log like any other read (fire-and-forget).
  const recordVersionRead = () =>
    recordNodeAccess({
      nestId,
      nodeIds: [nodeId],
      action: "read",
      surface: "api",
      userId,
      userEmail,
      client: readClient(c),
      versions: { [nodeId]: version },
      detail: "version",
    });
  try {
    const raw = await versionManager.reconstructVersion(nodeId, version);
    recordVersionRead();
    // The version's properties ride along (PO-1678): the review pane lists
    // what changed in title, tags and fields beside the body diff.
    return c.json({ version, content: bodyOnly(nodeId, raw), properties: propertiesOfRaw(nodeId, raw) });
  } catch (err) {
    // The unreviewed draft on top is never in the chain (see the draft branch
    // of updateNode) — its bytes are the live file, so serve those. This is the
    // one version reconstruct can't answer for that still has content.
    try {
      const node = await storage.readDocument(nodeId);
      if ((node.frontmatter.version ?? 1) === version) {
        recordVersionRead();
        return c.json({ version, content: node.body ?? "", properties: propertiesOfNode(node) });
      }
    } catch {
      /* fall through to the no-content answer below */
    }
    // A version whose chain no longer replays is a real state, not a 500 —
    // the panel renders "(no content)" for it and Restore stays disabled.
    console.error("reconstructVersion failed", nestId, nodeId, version, err);
    return c.json({ version, content: null }, 200);
  }
});

// GET /nests/:nestId/nodes/:nodeId/reviews
governanceNodeRoutes.get("/:nodeId{.+}/reviews", async (c) => {
  const nestId = c.req.param("nestId")!;
  const nodeId = c.req.param("nodeId")!;
  // Review notes can carry draft-derived text (e.g. a hidden Surfaces draft).
  const userId = c.get("userId");
  if (!(await callerCanReadNode(nestId, nodeId, userId))) {
    return c.json({ error: "Access denied — no steward assignment for this node" }, 403);
  }

  const history = await reviews.getReviewHistory(nestId, nodeId);
  return c.json({ reviews: history });
});

// GET /nests/:nestId/nodes/:nodeId/comments?status=open
// List comments on a node. Open to anyone with nest-read access (a reviewer
// must be able to read + leave comments without write permission).
governanceNodeRoutes.get("/:nodeId{.+}/comments", async (c) => {
  const nestId = c.req.param("nestId")!;
  const nodeId = c.req.param("nodeId")!;
  const status = c.req.query("status") as "open" | "resolved" | undefined;
  // A node the caller can't read answers like one with no comments (which is
  // also what a node that doesn't exist answers).
  const userId = c.get("userId");
  if (!(await callerCanReadNode(nestId, nodeId, userId))) {
    return c.json({ comments: [] });
  }
  if (await isArchivedForCaller(nestId, nodeId, await resolveCallerEmail(userId))) throw new NotFoundError("Node not found");
  const list = await comments.listComments(nestId, nodeId, {
    status: status === "open" || status === "resolved" ? status : undefined,
  });
  return c.json({ comments: list });
});

// POST /nests/:nestId/nodes/:nodeId/comments
// Leave a comment. Body: { body, version?, anchor?{start,end,text?}, parentId? }
governanceNodeRoutes.post("/:nodeId{.+}/comments", async (c) => {
  const nestId = c.req.param("nestId")!;
  const nodeId = c.req.param("nodeId")!;
  // Annotation thread replies (…/:nodeId/annotations/:threadId/comments) land
  // here too: RegExpRouter merges the greedy :nodeId across both patterns and
  // the greedy capture wins, so this route sees
  // nodeId = "<realNodeId>/annotations/<threadId>". Detect and delegate.
  const annotationReply = nodeId.match(/^(.+)\/annotations\/([^/]+)$/);
  if (annotationReply) {
    return handleAnnotationReply(c, annotationReply[1], annotationReply[2]);
  }
  const author = await getUserEmail(c);
  // A channel's messages are its threads, under the channel's own access
  // rule; this older flat store takes nothing for a channel, from anyone
  // (PO-1190). Someone who can't read under nodes/channels/ gets one answer
  // whether or not a channel is there, so this is no way to list them.
  if (isChannelId(nodeId)) {
    if (!(await canReadNode(nestId, nodeId, c.get("userId"), author))) return c.json({ error: "Not found" }, 404);
    if (await isChannelNode(nestId, nodeId)) return c.json({ error: CHANNEL_USES_THREADS }, 409);
  }
  const body = await c.req.json<{
    body?: string;
    version?: number;
    anchor?: { start?: number; end?: number; text?: string };
    parentId?: string;
  }>();
  let comment;
  // A comment lands only on a node its author can read: the same rule as
  // reading the node's comments (PO-1192).
  const userId = c.get("userId");
  if (!(await canReadNode(nestId, nodeId, userId, await resolveCallerEmail(userId)))) {
    return c.json({ error: "Not found" }, 404);
  }
  // Reader comments go through the moderated annotation threads instead.
  if (await isCommentGuest(nestId, nodeId, userId)) {
    return c.json({ error: "Reader comments must use the discussion thread endpoint." }, 403);
  }
  try {
    comment = await comments.createComment({
      nestId,
      nodeId,
      author,
      body: body.body ?? "",
      version: body.version,
      anchor: body.anchor,
      parentId: body.parentId,
    });
  } catch (err) {
    // Empty body / dangling parent are user errors, not 500s.
    throw new ValidationError(
      err instanceof Error ? err.message : String(err),
    );
  }
  // Tagging someone in a comment reaches them: inbox row + configured
  // channels; the document's watchers and reviewer stewards get a "new
  // comment" row too (never the author). Outside the try above, whose catch turns anything thrown into a
  // 400 — the fan-out swallows its own failures, and a notification problem is
  // not a bad request. Awaited like the document-save fan-out: a local insert
  // is cheaper than returning before it lands.
  await notifyComment({
    nestId,
    nodeId,
    body: comment.body,
    actorEmail: author,
    baseUrl: requestBaseUrl(c.req.url),
  });
  return c.json({ comment }, 201);
});

// POST /nests/:nestId/nodes/:nodeId/comments/:commentId/resolve
governanceNodeRoutes.post(
  "/:nodeId{.+}/comments/:commentId/resolve",
  async (c) => {
    const nestId = c.req.param("nestId")!;
    const nodeId = c.req.param("nodeId")!;
    const commentId = c.req.param("commentId")!;
    // A node the caller can't read answers like a comment that isn't there, and
    // so does every node for a public reader, who resolves nothing here.
    const userId = c.get("userId");
    if (
      !(await canReadNode(nestId, nodeId, userId, await resolveCallerEmail(userId))) ||
      (await isCommentGuest(nestId, nodeId, userId))
    ) {
      return c.json({ error: "Comment not found" }, 404);
    }
    const resolvedBy = await getUserEmail(c);
    if (isChannelId(nodeId)) {
      if (!(await canReadNode(nestId, nodeId, c.get("userId"), resolvedBy))) return c.json({ error: "Not found" }, 404);
      if (await isChannelNode(nestId, nodeId)) return c.json({ error: CHANNEL_USES_THREADS }, 409);
    }
    try {
      const comment = await comments.resolveComment({
        nestId,
        nodeId,
        commentId,
        resolvedBy,
      });
      return c.json({ comment });
    } catch (err: any) {
      // Only the known user-errors map to 4xx; anything else (SQLite locked,
      // I/O) must surface as a 500 via the global handler, not be masked as 404.
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === "Comment not found") return c.json({ error: msg }, 404);
      if (msg === "Comment is already resolved")
        return c.json({ error: msg }, 409);
      throw err;
    }
  },
);

// GET /nests/:nestId/nodes/:nodeId/activity
// Per-node activity log — who did what (comments + edits + reviews).
governanceNodeRoutes.get("/:nodeId{.+}/activity", async (c) => {
  const nestId = c.req.param("nestId")!;
  const nodeId = c.req.param("nodeId")!;
  const limit = parseLimit(c.req.query("limit"));
  const userId = c.get("userId");
  if (!(await callerCanReadNode(nestId, nodeId, userId))) {
    return c.json({ activity: [] });
  }
  const activity = await comments.getActivity({ nestId, nodeId, limit });
  return c.json({ activity });
});

// POST /nests/:nestId/nodes/:nodeId/task-log
// Register an interaction on a task — body { note, status?, claim?, client? }.
// Attributed to the caller; an API-key call also records the key (see
// src/nodes/task-activity.ts). Same core as MCP context_task_log.
governanceNodeRoutes.post("/:nodeId{.+}/task-log", async (c) => {
  const nestId = c.req.param("nestId")!;
  const nodeId = assertSafeNodeId(c.req.param("nodeId")!);
  const body = await c.req
    .json<{ note?: unknown; status?: unknown; claim?: unknown; client?: unknown }>()
    .catch(() => ({}) as Record<string, unknown>);
  if (body.claim !== undefined && typeof body.claim !== "boolean") {
    throw new ValidationError("claim must be a boolean");
  }
  const result = await logTaskInteraction({
    nestId,
    nodeId,
    userEmail: await getUserEmail(c),
    userId: c.get("userId"),
    note: body.note,
    status: body.status,
    claim: body.claim === true,
    surface: "api",
    apiKeyId: c.get("apiKeyId") ?? null,
    client: attributeRequest(c, body.client),
  });
  return c.json(result, 201);
});

// GET /nests/:nestId/nodes/:nodeId/task-log — the logged interactions alone,
// newest first. The full timeline (edits, reviews, comments too) is /activity.
governanceNodeRoutes.get("/:nodeId{.+}/task-log", async (c) => {
  const nestId = c.req.param("nestId")!;
  const nodeId = c.req.param("nodeId")!;
  const limit = parseLimit(c.req.query("limit"));
  // A slice of the node's activity, so the same rule as …/activity above.
  const userId = c.get("userId");
  if (!(await callerCanReadNode(nestId, nodeId, userId))) {
    return c.json({ entries: [] });
  }
  return c.json({ entries: await listTaskActivity({ nestId, nodeId, limit }) });
});

// POST /nests/:nestId/nodes/:nodeId/submit-review
governanceNodeRoutes.post("/:nodeId{.+}/submit-review", async (c) => {
  const nestId = c.req.param("nestId")!;
  const nodeId = c.req.param("nodeId")!;
  const body = await c.req.json<{
    note?: string;
    priority?: string;
    client?: unknown;
  }>();

  const currentVersion = await versions.getCurrentVersion(nestId, nodeId);
  if (currentVersion === 0) {
    throw new ValidationError("Node has no versions to review");
  }

  const userEmail = await getUserEmail(c);

  // This route is admitted at read tier, so the edit question is asked here,
  // before submitForReview writes anything: the same one context_submit_review
  // asks (PO-1721). A reader could otherwise push anyone's draft into the
  // queue under their own name, and flip a rejected file back to "in review".
  // A document the caller can't read answers as one with nothing to review,
  // which is what a document that doesn't exist answers above.
  const verdict = await submitReviewVerdict({
    nestId,
    nodeId,
    userId: c.get("userId"),
    userEmail,
    contributorCredential: credentialMayContribute(c),
  });
  if (!verdict.allowed) {
    if (verdict.hidden) throw new ValidationError("Node has no versions to review");
    throw new ForbiddenError(`You don't have permission to submit this document for review: ${verdict.reason}`);
  }

  let request;
  try {
    request = await reviews.submitForReview({
      nestId,
      nodeId,
      version: currentVersion,
      requestedBy: userEmail,
      note: body.note,
      priority: body.priority as any,
      baseUrl: requestBaseUrl(c.req.url),
      // Submitting seals the draft into the engine's append-only chain, so the
      // block lands on that entry as well as on this request's trace row.
      client: attributeRequest(c, body.client),
    });
  } catch (err) {
    // The service throws a plain Error for duplicate submissions —
    // translate the known message into a 409 so the client can react
    // without surfacing a generic 500 to the user.
    const msg = err instanceof Error ? err.message : String(err);
    if (/already pending/i.test(msg)) {
      throw new ConflictError(msg);
    }
    throw err;
  }

  const resolved = await stewardship.resolveStewardsForNode(nestId, nodeId);

  return c.json(
    {
      review: request,
      stewards: resolved.map((r) => ({
        email: r.steward.userEmail,
        role: r.steward.role,
        source: r.source,
      })),
    },
    201,
  );
});

// POST /nests/:nestId/nodes/:nodeId/request-deletion
// Editor-tier: below that, a reader who cannot change a document should not be
// proposing it be destroyed either (see canRequestDeletion).
governanceNodeRoutes.post("/:nodeId{.+}/request-deletion", async (c) => {
  const nestId = c.req.param("nestId")!;
  const nodeId = c.req.param("nodeId")!;
  const body = await c.req.json<{ reason?: string }>().catch(() => ({}) as any);
  const reason = body.reason?.trim();
  if (!reason) {
    throw new ValidationError("A reason for the deletion request is required");
  }

  const userEmail = await getUserEmail(c);
  if (!(await canReadNode(nestId, nodeId, c.get("userId"), userEmail))) {
    // Same message for "gone" and "no access" — no existence oracle.
    return c.json({ error: `Node not found: ${nodeId}` }, 404);
  }
  // Access checked first: a stranger gets the same 404 as for a missing node,
  // and only someone who can already see it learns they lack the rights.
  const denied = denyUnlessEditor(
    await mayRequestDeletion(c, nestId, nodeId),
    c,
    "a document",
  );
  if (denied) return denied;
  // Existence check so a typo'd id can't park a row nobody can ever resolve.
  const { storage } = await engineCache.get(nestId);
  try {
    await storage.readDocument(nodeId);
  } catch {
    return c.json({ error: `Node not found: ${nodeId}` }, 404);
  }

  const request = await reviews.requestDeletion({
    nestId,
    nodeId,
    requestedBy: userEmail,
    reason,
    baseUrl: requestBaseUrl(c.req.url),
  });
  return c.json({ request }, 201);
});

/**
 * Who may decide an external edit (PO-1193). The nest middleware admits these
 * two routes at read tier, like every review action, so the handler is the
 * gate. A document the caller can't open answers like one that isn't there;
 * one they can open but may not decide is refused with the reason the
 * version-review routes give (externalEdits.canDecideExternalEdit).
 */
async function externalEditDecisionRefusal(
  c: any,
  nestId: string,
  nodeId: string,
  actor: string,
  decision: "approve" | "reject",
) {
  const notFound = () => c.json({ error: `Node not found: ${nodeId}` }, 404);
  if (!(await canReadNode(nestId, nodeId, c.get("userId"), actor))) return notFound();
  // An id that names no document gets the same answer BEFORE the caller's
  // rights are judged, so "hidden from you" and "not there" can't be told apart.
  try {
    const { storage } = await engineCache.get(nestId);
    await storage.readDocument(assertSafeNodeId(nodeId));
  } catch {
    return notFound();
  }
  const verdict = await externalEdits.canDecideExternalEdit(nestId, nodeId, actor, decision);
  return verdict.allowed ? null : c.json({ error: verdict.reason }, 403);
}

// External-edit approve/reject MUST be registered before the generic
// /:nodeId{.+}/approve and /reject review routes below: the greedy `{.+}`
// nodeId otherwise swallows `.../external-edits/:suggestionId` and matches the
// review route first (returning "No pending review for this node"). Hono runs
// the first-registered matching handler, so specific-before-generic wins.

// POST /nests/:nestId/nodes/:nodeId/external-edits/:suggestionId/approve
governanceNodeRoutes.post(
  "/:nodeId{.+}/external-edits/:suggestionId/approve",
  async (c) => {
    const nestId = c.req.param("nestId")!;
    const nodeId = c.req.param("nodeId")!;
    const suggestionId = c.req.param("suggestionId")!;
    const body = await c.req
      .json<{ comment?: string }>()
      .catch(() => ({}) as { comment?: string });
    const actor = await getUserEmail(c);
    const refused = await externalEditDecisionRefusal(c, nestId, nodeId, actor, "approve");
    if (refused) return refused;
    // A seed's admin-only folders: nest admins only (S7-R3 R2-L3).
    const adminOnly = await adminFolderRefusal(nestId, nodeId, actor);
    if (adminOnly) return c.json({ error: adminOnly }, 403);
    try {
      const result = await externalEdits.approveExternalEdit({
        nestId,
        documentId: nodeId,
        suggestionId,
        actor,
        comment: body.comment,
      });
      return c.json({
        approved: true,
        version: result.versionEntry.version,
        chainEvent: result.chainEvent.event_id,
        // As on reject: false means the verdict never reached the audit log.
        historyRecorded: result.historyRecorded,
      });
    } catch (err: any) {
      console.error(
        `[external-edit-route] approve failed nest=${nestId} node=${nodeId} suggestion=${suggestionId}`,
        { message: err?.message, name: err?.name, stack: err?.stack },
      );
      return c.json(
        { error: err.message, name: err?.name },
        400,
      );
    }
  },
);

// POST /nests/:nestId/nodes/:nodeId/external-edits/:suggestionId/reject
governanceNodeRoutes.post(
  "/:nodeId{.+}/external-edits/:suggestionId/reject",
  async (c) => {
    const nestId = c.req.param("nestId")!;
    const nodeId = c.req.param("nodeId")!;
    const suggestionId = c.req.param("suggestionId")!;
    const body = await c.req
      .json<{ reason?: string }>()
      .catch(() => ({}) as { reason?: string });
    const actor = await getUserEmail(c);
    const refused = await externalEditDecisionRefusal(c, nestId, nodeId, actor, "reject");
    if (refused) return refused;
    if (!body.reason) {
      throw new ValidationError("Rejection reason is required");
    }
    try {
      const result = await externalEdits.rejectExternalEdit({
        nestId,
        documentId: nodeId,
        suggestionId,
        actor,
        reason: body.reason,
      });
      return c.json({
        rejected: true,
        chainEvent: result.chainEvent.event_id,
        // False means the edit was rejected but the audit entry did not land —
        // the caller is not shown a clean success (server log carries why).
        historyRecorded: result.historyRecorded,
      });
    } catch (err: any) {
      return c.json({ error: err.message }, 400);
    }
  },
);

// POST /nests/:nestId/nodes/:nodeId/approve
governanceNodeRoutes.post("/:nodeId{.+}/approve", async (c) => {
  const nestId = c.req.param("nestId")!;
  const nodeId = c.req.param("nodeId")!;
  const body = await c.req.json<{
    note?: string;
    override?: boolean;
    /** The version the reviewer was shown: a newer one is refused with 409. */
    baseVersion?: number;
    client?: unknown;
  }>();
  if (body.baseVersion !== undefined && !Number.isInteger(body.baseVersion)) {
    throw new ValidationError("baseVersion must be an integer");
  }

  const userEmail = await getUserEmail(c);
  const isAdmin = isSuperAdmin(userEmail);
  if (await cannotRead(c, nestId, nodeId, userEmail)) return c.json(notInReview, 403);

  try {
    const request = await reviews.approve({
      nestId,
      nodeId,
      approvedBy: userEmail,
      deciderKeyId: c.get("apiKeyId") ?? null,
      note: body.note,
      override: body.override && isAdmin,
      baseVersion: body.baseVersion,
      baseUrl: requestBaseUrl(c.req.url),
      client: attributeRequest(c, body.client),
    });
    return c.json({ review: request });
  } catch (err: any) {
    // The document changed since the reviewer opened it: 409, with its code.
    if (err instanceof CodedError) throw err;
    return c.json({ error: err.message, ...(err?.code ? { code: err.code } : {}) }, 403);
  }
});

// POST /nests/:nestId/nodes/:nodeId/approve-with-edits
//   { title?, content?, tags?, changeNote?, note? }
//
// A reviewer fixes a small problem and approves in one step instead of
// rejecting it back (CU-wdqcq04wnw). Only for someone who can already both
// edit and approve the document. The edit lands as a new version under the
// reviewer's name and the open review repoints to it — the submitter stays the
// author, so separation of duties is unchanged. Refused on prime documents
// (before or after the edit): prime means every change is seen by two people,
// and the reviewer's own edit would be seen by one.
governanceNodeRoutes.post("/:nodeId{.+}/approve-with-edits", async (c) => {
  const nestId = c.req.param("nestId")!;
  const nodeId = c.req.param("nodeId")!;
  const body = await c.req
    .json<{
      title?: string;
      content?: string;
      tags?: string[];
      changeNote?: string;
      note?: string;
      /** The version the reviewer opened — refuses a write over a newer author edit. */
      baseVersion?: number;
      client?: unknown;
    }>()
    .catch(() => {
      throw new ValidationError("Request body must be JSON");
    });
  for (const k of ["title", "content", "changeNote", "note"] as const) {
    if (body[k] !== undefined && typeof body[k] !== "string") {
      throw new ValidationError(`${k} must be a string`);
    }
  }
  if (body.tags !== undefined && !(Array.isArray(body.tags) && body.tags.every((t) => typeof t === "string"))) {
    throw new ValidationError("tags must be an array of strings");
  }
  if (body.baseVersion !== undefined && !Number.isInteger(body.baseVersion)) {
    throw new ValidationError("baseVersion must be an integer");
  }
  const userEmail = await getUserEmail(c);

  // Surfaces personal (DM) nests: the owner alone reviews (Misha, 2026-11-01).
  const personal = await surfacesPersonalOwner(nestId);
  if (personal && personal.email.toLowerCase() !== userEmail.toLowerCase()) throw new ForbiddenError(personalNestRefusal(personal));
  const adminOnly = await adminFolderRefusal(nestId, nodeId, userEmail);
  if (adminOnly) throw new ForbiddenError(adminOnly);
  const pending = (await cannotRead(c, nestId, nodeId, userEmail)) ? null : await reviews.getPendingReview(nestId, nodeId);
  if (!pending) throw new ConflictError("No pending review for this document");
  if (pending.requestedBy.toLowerCase() === userEmail.toLowerCase()) {
    throw new ForbiddenError("This is your own submission — save your edits instead");
  }
  const [edit, approval] = await Promise.all([
    stewardship.canUserEdit(nestId, nodeId, userEmail),
    stewardship.canUserApprove(nestId, nodeId, userEmail, { requestedBy: pending.requestedBy }),
  ]);
  if (!edit.allowed || !approval.allowed) {
    throw new ForbiddenError("Edit and publish needs both edit and reviewer rights on this document");
  }
  const { storage } = await engineCache.get(nestId);
  const before = await storage.readDocument(nodeId);
  const tagsBefore = (before.frontmatter.tags || []) as string[];
  const metadata = before.frontmatter.metadata;
  if (
    (await isPrimeDocument(nestId, tagsBefore, metadata)) ||
    (body.tags !== undefined && (await isPrimeDocument(nestId, body.tags, metadata)))
  ) {
    throw new ForbiddenError(
      "Prime documents can't be edited and published in one step — publish, send back or reject it, and leave edits to the author",
    );
  }

  // Same contract as PATCH's X-Base-Version: the author may still be revising
  // their submission, and the reviewer's text must not silently replace that.
  if (body.baseVersion !== undefined) {
    const conflict = await versions.checkConflict(nestId, nodeId, body.baseVersion);
    if (conflict.conflict) {
      throw new ConflictError(
        `The author changed this document since you opened it (now v${conflict.currentVersion}). Reload to see their latest version.`,
      );
    }
  }
  const client = attributeRequest(c, body.client);
  const { version: edited } = await updateNode(
    nestId,
    nodeId,
    {
      ...(body.title !== undefined ? { title: body.title } : {}),
      ...(body.content !== undefined ? { content: body.content } : {}),
      ...(body.tags !== undefined ? { tags: body.tags } : {}),
      changeNote: body.changeNote || "Reviewer edit before publishing",
      client,
    },
    userEmail,
    { reviewerEdit: true },
  );
  const review = await reviews.approve({
    nestId,
    nodeId,
    approvedBy: userEmail,
    deciderKeyId: c.get("apiKeyId") ?? null,
    note: body.note || "Published with reviewer edits",
    baseUrl: requestBaseUrl(c.req.url),
    client,
    withEdits: true,
    // Publish the reviewer's edit, never an author save that landed after it.
    baseVersion: edited,
  });
  return c.json({ review });
});

// POST /nests/:nestId/nodes/:nodeId/reject
governanceNodeRoutes.post("/:nodeId{.+}/reject", async (c) => {
  const nestId = c.req.param("nestId")!;
  const nodeId = c.req.param("nodeId")!;
  const body = await c.req.json<{ note?: string; kind?: string; client?: unknown }>();

  if (!body.note) {
    throw new ValidationError("Rejection note is required");
  }
  if (body.kind !== undefined && body.kind !== "changes" && body.kind !== "reject") {
    throw new ValidationError('kind must be "changes" or "reject"');
  }

  const userEmail = await getUserEmail(c);
  // A rejection commits no content, so it seals no version to carry the block.
  // The activity trace is the only place it can land — which is the reason to
  // record it, not a reason to skip it: "who rejected this, from what agent"
  // is exactly the question the trace exists to answer. Validated here too, so
  // an out-of-bounds `client` is refused on this route like every other.
  attributeRequest(c, body.client);
  if (await cannotRead(c, nestId, nodeId, userEmail)) return c.json(notInReview, 403);

  try {
    const request = await reviews.reject({
      nestId,
      nodeId,
      rejectedBy: userEmail,
      deciderKeyId: c.get("apiKeyId") ?? null,
      note: body.note,
      kind: body.kind as "changes" | "reject" | undefined,
      baseUrl: requestBaseUrl(c.req.url),
    });
    return c.json({ review: request });
  } catch (err: any) {
    return c.json({ error: err.message, ...(err?.code ? { code: err.code } : {}) }, 403);
  }
});

// GET /nests/:nestId/nodes/:nodeId/can-access
governanceNodeRoutes.get("/:nodeId{.+}/can-access", async (c) => {
  const nestId = c.req.param("nestId")!;
  const nodeId = c.req.param("nodeId")!;
  const userEmail = await getUserEmail(c);
  return c.json(await stewardship.canUserAccess(nestId, nodeId, userEmail));
});

// GET /nests/:nestId/nodes/:nodeId/can-approve
governanceNodeRoutes.get("/:nodeId{.+}/can-approve", async (c) => {
  const nestId = c.req.param("nestId")!;
  const nodeId = c.req.param("nodeId")!;
  const userEmail = await getUserEmail(c);
  return c.json(await stewardship.canUserApprove(nestId, nodeId, userEmail));
});

/** Most roster members checked by /approvers — one approval check each. */
const MAX_APPROVER_CANDIDATES = 200;

// GET /nests/:nestId/nodes/:nodeId/approvers
//
// Who besides the caller could approve the caller's submission of this
// document, so an author learns who to wait for — or that nobody can
// (CU-wdqcq02t1r). Each roster member goes through canUserApprove with the
// caller as the submitter, so the list is exactly what approve would allow.
// Same roster gate as /mentionable: a visibility-only reader can't enumerate.
governanceNodeRoutes.get("/:nodeId{.+}/approvers", async (c) => {
  const nestId = c.req.param("nestId")!;
  const nodeId = c.req.param("nodeId")!;
  const userId = c.get("userId");
  const me = (await resolveCallerEmail(userId)).toLowerCase();
  const people = await listNestPeople(nestId);
  if (!(await canSeeRoster(nestId, userId, me, people))) {
    throw new ForbiddenError("Only people on this nest can see who can publish");
  }
  if (!(await canReadNode(nestId, nodeId, userId, me))) {
    throw new NotFoundError("Document not found");
  }
  // ponytail: one check per member, capped; batch like canUserApproveMany if
  // nests grow past a few hundred people.
  const others = people.filter((p) => p.email.toLowerCase() !== me);
  const candidates = others.slice(0, MAX_APPROVER_CANDIDATES);
  const verdicts = await Promise.all(
    candidates.map((p) =>
      stewardship.canUserApprove(nestId, nodeId, p.email, { requestedBy: me }),
    ),
  );
  return c.json({
    approvers: candidates
      .filter((_, i) => verdicts[i]!.allowed)
      .map((p) => ({ email: p.email, name: p.name })),
    // Past the cap the list is partial — an empty one then proves nothing.
    truncated: others.length > MAX_APPROVER_CANDIDATES,
  });
});

// GET /nests/:nestId/nodes/:nodeId/can-edit
governanceNodeRoutes.get("/:nodeId{.+}/can-edit", async (c) => {
  const nestId = c.req.param("nestId")!;
  const nodeId = c.req.param("nodeId")!;
  const userEmail = await getUserEmail(c);
  return c.json(await stewardship.canUserEdit(nestId, nodeId, userEmail));
});

// GET /nests/:nestId/nodes/:nodeId/external-edits
governanceNodeRoutes.get("/:nodeId{.+}/external-edits", async (c) => {
  const nestId = c.req.param("nestId")!;
  const nodeId = c.req.param("nodeId")!;
  // Answers like a node with no pending edit (which is also what a node that
  // doesn't exist answers).
  if (!(await readsExternalEdits(c, nestId, nodeId))) {
    return c.json({ pending: null });
  }
  const pending = await externalEdits.getPendingChange(nestId, nodeId);
  return c.json({ pending });
});

// GET /nests/:nestId/nodes/:nodeId/external-edits/:suggestionId
governanceNodeRoutes.get(
  "/:nodeId{.+}/external-edits/:suggestionId",
  async (c) => {
    const nestId = c.req.param("nestId")!;
    const nodeId = c.req.param("nodeId")!;
    const suggestionId = c.req.param("suggestionId")!;
    // The patch is the edit's text: same answer as an unknown suggestion.
    const detail = (await readsExternalEdits(c, nestId, nodeId))
      ? await externalEdits.getExternalEditDetail(nestId, nodeId, suggestionId)
      : null;
    if (!detail) {
      return c.json({ error: "Suggestion not found" }, 404);
    }
    return c.json({ entry: detail });
  },
);

// POST /nests/:nestId/nodes/:nodeId/cancel-review
governanceNodeRoutes.post("/:nodeId{.+}/cancel-review", async (c) => {
  const nestId = c.req.param("nestId")!;
  const nodeId = c.req.param("nodeId")!;

  const userEmail = await getUserEmail(c);
  if (await cannotRead(c, nestId, nodeId, userEmail)) return c.json({ review: null });
  try {
    const request = await reviews.cancelReview({
      nestId,
      nodeId,
      cancelledBy: userEmail,
    });
    return c.json({ review: request });
  } catch (err: any) {
    return c.json({ error: err.message, ...(err?.code ? { code: err.code } : {}) }, 403);
  }
});

// ─── Helpers ────────────────────────────────────────────────────────────

/**
 * A review decision (approve, reject, edit and approve, withdraw) on a
 * document the caller can't read is answered exactly as one on a document
 * with no review waiting, which is what a document that doesn't exist
 * answers. Otherwise the refusal ("you're a viewer…", "only the submitter…")
 * told the caller that a private channel, a DM or someone's unpublished
 * draft exists and has a review open (PO-1722).
 */
async function cannotRead(c: any, nestId: string, nodeId: string, userEmail: string): Promise<boolean> {
  return !(await canSeeToDecide(nestId, nodeId, c.get("userId"), userEmail).catch((err) => {
    // Fail closed, but never silently: an outage must show in the logs.
    console.error("[review] read gate failed", nestId, nodeId, err);
    return false;
  }));
}
const notInReview = { error: reviews.NOT_IN_REVIEW, code: "NOT_IN_REVIEW" };

/**
 * Open mode (sign-in off) with no credential: the one local user, who has
 * owner-level access to every nest (the nest gate) — including one an account
 * from before sign-in was turned off created — and decides external edits
 * there (canDecideExternalEdit), so it must read the edit it decides
 * (AC-EED-05). Only the anonymous local identity: an API key or session sent
 * to an open-mode server authenticates as itself (flexAuthMiddleware) and
 * keeps every access check.
 */
function isOpenModeLocalUser(userId: string | undefined): boolean {
  return config.AUTH_MODE === "open" && userId === ANON_USER_ID;
}

/**
 * May this caller see a document's pending external edits? Such an edit is
 * text nobody approved, so it follows the document's working copy: never for
 * someone who reaches the nest only through its visibility (they read approved
 * versions), otherwise the document's own read rule (PO-1192).
 */
async function readsExternalEdits(c: any, nestId: string, nodeId: string): Promise<boolean> {
  const userId = c.get("userId");
  if (isOpenModeLocalUser(userId)) return true;
  if (await isPublicReader(nestId, userId)) return false;
  return canReadNode(nestId, nodeId, userId, await resolveCallerEmail(userId));
}

/** The nest-wide list under the same rule, resolved once for the whole list. */
async function readableExternalEdits(
  c: any,
  nestId: string,
  entries: externalEdits.ExternalEditEntry[],
): Promise<externalEdits.ExternalEditEntry[]> {
  if (entries.length === 0) return entries;
  const userId = c.get("userId");
  if (isOpenModeLocalUser(userId)) return entries;
  if (await isPublicReader(nestId, userId)) return [];
  const readable = await filterAccessible(
    nestId,
    userId,
    await resolveCallerEmail(userId),
    entries.map((entry) => ({ id: entry.document_id, entry })),
  );
  return readable.map((r) => r.entry);
}

async function getUserEmail(c: any): Promise<string> {
  const userId = c.get("userId");
  const db = getDb();
  const user = await db.get(
    "SELECT email FROM users WHERE id = ?",
    [userId],
  ) as { email: string } | undefined;
  return user?.email || "anonymous@localhost";
}
