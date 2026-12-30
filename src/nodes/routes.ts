import { viewAppInfo } from "../views/app-mode.js";
import { personaNames } from "../metacognition/managed.js";
import { recordNodeAccess } from "../governance/access-log.js";
import { parseTaskFieldsFilter, taskFieldsFromInput } from "./task-fields.js";
import { Hono, type Context } from "hono";
import { parseDocument } from "@promptowl/contextnest-engine";
import { isAgentCaller, writeCredential, type AuthEnv } from "../auth/middleware.js";
import { engineCache } from "./engine.js";
import { bulkUpdateNodes } from "./bulk-update.js";
import { bulkMoveNodes, bulkDeleteNodes } from "./bulk-actions.js";
import { ValidationError, NotFoundError, VersionConflictError } from "../shared/errors.js";
import { submitDraftIfAsked } from "../governance/draft-state.js";
// SECURITY: `:nodeId` params on these routes become filesystem paths in the
// engine's storage layer (join(nestRoot, id + ".md"), no containment). A `../`
// id is rejected up front by the assertSafeNodeId chokepoint mounted on
// /nests/:nestId/nodes/:nodeId{.+} in app.ts — covers every node route across
// this + the annotations + governance routers, so handlers here can trust nodeId.
import { attributeRequest, readClient } from "../shared/client-metadata.js";
import { convertSelection, undoConvert } from "./convert.js";
import { linkedNode } from "./wiki-embeds.js";
import { linkedReader } from "./served-body.js";
import { projectHiddenLinks } from "./hidden-links.js";
import { trackEvent } from "../telemetry/tracker.js";
import { getDb } from "../db/client.js";
import * as versions from "../governance/version-service.js";
import { titleForNode } from "../governance/title-resolver.js";
import { reconstructApproved } from "../governance/approved-body.js";
import * as stewardship from "../governance/stewardship-service.js";
import * as reviews from "../governance/review-service.js";
import { tableRefReport } from "../tables/refs.js";
import {
  resolveCallerEmail,
  canReadNode,
  seesOwnDraft,
  approvedOnlyFor,
  canReadVersionNumber,
} from "../governance/access-guard.js";
import { isNestArchived, isPublicReader, permissionLevel } from "../shared/access.js";
import { requestBaseUrl } from "../shared/base-url.js";
import { documentWebUrl } from "../shared/web-links.js";
import { htmlWriteGuard, htmlWriteNotice } from "./html-artifact.js";
import {
  assertContributorCreate,
  assertContributorPatch,
  assertNotPushGated,
  contributeDocument,
  proposeEdit,
} from "../governance/org-contribution.js";
import {
  holdWriteIfGated,
  heldWriteResponse,
} from "../nests/push-confirmation-service.js";
import { resolveNodeGrant } from "../governance/grants-service.js";
import { applyArtifactSandboxHeaders } from "../shared/artifact-sandbox.js";
import { AWAITING_REVIEW_HTML, readArtifact, versionParam } from "../annotations/service.js";
import { ARTIFACT_NODE_TYPE } from "../annotations/types.js";
import {
  nodeToMarkdown,
  isMarkdownFormat,
  isRawFormat,
  rawContentType,
  frontmatterBlockOf,
} from "./markdown-export.js";
import {
  scanDocumentForDrift,
  getPendingChange,
  loadLatestApprovedNode,
} from "../governance/external-edit-service.js";
import {
  listWatchers,
  addWatcher,
  removeWatcher,
} from "../governance/notify-service.js";
import {
  createNode,
  updateNode,
  moveNode,
  deleteNode,
  discardDraft,
  restoreVersion,
  listNodeSummaries,
  listNodesForCaller,
  archiveNode,
  unarchiveNode,
  canArchiveNode,
  isArchivedForCaller,
  nestCensus,
  getNodeForCaller,
  resolveAuthorship,
  toNodeResponse,
  bodyOnly,
  withComputedFields,
  constructOfRaw,
  fieldsOfRaw,
  setStoredFields,
  canSeeEditors,
  type ConstructBlock,
} from "./service.js";
import {
  addRelation,
  listRelations,
  openBlockerCounts,
  removeRelation,
} from "./relations.js";

/** Custom field values off a body: absent stays absent; anything that isn't
 *  an object is refused here rather than half-applied. Values themselves are
 *  validated against the nest's definitions in the service. */
function customFieldsFromBody(body: Record<string, unknown>): { fields?: Record<string, unknown> } {
  const v = body.fields;
  if (v === undefined) return {};
  if (v === null || typeof v !== "object" || Array.isArray(v)) {
    throw new ValidationError("fields must be an object of field key → value");
  }
  return { fields: v as Record<string, unknown> };
}

/** The `view:` block of a type: view node (§1.12), when the body carries one.
 *  Shape and type are validated in the service (assertViewBlock) so REST, MCP
 *  and a held write's replay refuse the same blocks the same way. */
function viewFromBody(body: Record<string, unknown>): { view?: unknown } {
  return body.view === undefined ? {} : { view: body.view };
}

/** `?field.<key>=<value>` query params → the list's field filters. */
function fieldFiltersFromQuery(q: Record<string, string>): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(q)) {
    if (k.startsWith("field.") && k.length > "field.".length) out[k.slice("field.".length)] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export const nodeRoutes = new Hono<AuthEnv>();

// LLM-pointed plain-text view: GET a node with ?format=markdown to receive
// `text/markdown` (YAML frontmatter + body) instead of JSON, so an agent can
// fetch a stable, human-readable representation. Built from the fully-resolved
// node response so it inherits the same permission + public-reader handling.
function nodeAsMarkdown(response: any, nodeId: string): string {
  return nodeToMarkdown({
    id: nodeId,
    title: response.title,
    tags: response.tags,
    status: response.status,
    body: response.content,
  });
}

// Direct raw fetch (`?format=raw`, or `Accept: text/markdown` with no format
// param): the node BODY as text — no JSON envelope, no synthesized
// frontmatter. Content-Type is per node type (see rawContentType). With
// `?frontmatter=1` the stored YAML frontmatter block is prepended verbatim.
// Built from the same fully-resolved response object the JSON path returns,
// AFTER the access guard and the public-reader downgrade, so it can never
// serve bytes the JSON GET wouldn't — a 403/404 is decided before this runs.
function rawNodeBody(c: any, response: any, storedRaw: string | undefined) {
  const body: string = response.content ?? "";
  const payload =
    c.req.query("frontmatter") === "1"
      ? frontmatterBlockOf(storedRaw) + body
      : body;
  // Raw bytes on the app origin — never let the browser sniff them into
  // something more executable than the declared type.
  c.header("X-Content-Type-Options", "nosniff");
  // Artifact bodies are editor-controlled HTML+JS served as text/html here.
  // Without a sandbox their same-origin scripts would ride the viewer's
  // session. Apply the SAME strict sandbox the /hosted viewer uses (shared
  // helper — see src/shared/artifact-sandbox.ts) so the document runs on an
  // opaque origin with no network reach.
  if ((response.type || "document") === "artifact") {
    applyArtifactSandboxHeaders(c);
  }
  return c.body(payload, 200, {
    "Content-Type": rawContentType(response.type),
  });
}

/**
 * `?format=raw` of an artifact serves bytes that run as a page, so it takes
 * the same check and the same `?v=N` as `/hosted` (PO-1925, readArtifact):
 * the approved version (or an earlier release pinned by `v`), a draft or
 * pending `v` → 404, never approved → 404 with the waiting page. Null: the
 * stored bytes already ARE what runs (`servedVersion`), serve them as before.
 * A substituted body carries no stored frontmatter (that block describes the
 * live copy); rawNodeBody derives no other header from the node.
 */
async function rawArtifact(
  c: any,
  nestId: string,
  nodeId: string,
  userId: string,
  userEmail: string,
  response: any,
  servedVersion: number | null,
) {
  const v = versionParam(c.req.query("v"));
  const missing = () => c.json({ error: "Version not found" }, 404);
  if (v !== undefined) {
    const { storage } = await engineCache.get(nestId);
    if (!(await canReadVersionNumber(nestId, nodeId, userId, userEmail, v, storage))) return missing();
  }
  const run = await readArtifact(nestId, nodeId, v);
  c.header("Cache-Control", "private, no-store");
  if (run.html === null) {
    if (v !== undefined && run.refused === "version_not_approved") return missing();
    applyArtifactSandboxHeaders(c);
    return c.html(AWAITING_REVIEW_HTML, 404);
  }
  if (run.version === null || run.version === servedVersion) return null;
  const projected = { ...response, content: run.html };
  await projectResponseLinks(c, nestId, nodeId, userEmail, projected);
  return rawNodeBody(c, projected, undefined);
}

/** Project only after the route has selected the version it will serve. */
async function projectResponseLinks(c: any, nestId: string, id: string, userEmail: string, response: any, raw?: string) {
  const { versions: versionManager } = await engineCache.get(nestId);
  const ctx = { nestId, userId: c.get("userId"), userEmail, versionManager, capability: c.get("keyCapability") };
  const source = { nestId, id, userEmail, version: response.version ?? null };
  const editable = ctx.capability !== "read" && (await stewardship.canUserEdit(nestId, id, userEmail)).allowed;
  const read = linkedReader(ctx, { ownDraft: true });
  response.content = await projectHiddenLinks(response.content ?? "", source, read, editable);
  // Stored frontmatter is also emitted by format=raw&frontmatter=1.
  return raw === undefined ? undefined : await projectHiddenLinks(raw, source, read);
}

// GET /nests/:nestId/nodes?type=&tag=&status=&limit=
//
// The filters the service and the MCP tool have always supported were simply
// never wired up here, so REST callers fetched the whole nest and filtered
// client-side — paying the per-node governance enrichment for every document
// they then threw away. `limit` in particular now cuts that work server-side.
nodeRoutes.get("/", async (c) => {
  const nestId = c.req.param("nestId")!;
  const userId = c.get("userId");
  const q = c.req.query();
  const limit = q.limit ? parseInt(q.limit, 10) : undefined;
  // ?summary=1: the same documents, six fields each (po-1998).
  const listNodes = q.summary === "1" || q.summary === "true" ? listNodeSummaries : listNodesForCaller;
  const nodes = await listNodes(nestId, userId, {
    ...(q.type ? { type: q.type } : {}),
    ...(q.tag ? { tag: q.tag } : {}),
    ...(q.status ? { status: q.status } : {}),
    // Lets an owner preview what making the nest public would expose.
    ...(q.approved_only === "1" || q.approved_only === "true"
      ? { approvedOnly: true }
      : {}),
    // Ignore junk rather than 400 — a bad ?limit should not fail a listing.
    ...(limit !== undefined && Number.isFinite(limit) && limit > 0 ? { limit } : {}),
    // Present (even as "") = one folder level only, for the lazily-expanded
    // document tree. Absent = the whole nest, as every existing caller expects.
    ...(q.folder !== undefined ? { folder: q.folder } : {}),
    // Bodies are off by default — the list is served from the DB index, which
    // holds metadata only. Opt back in and the listing crawls the vault for
    // them; kept for any client that was reading `content` off this route.
    ...(q.content === "1" || q.content === "true" ? { withContent: true } : {}),
    // Board-field filters — same parser MCP's context_list uses.
    task: parseTaskFieldsFilter({
      assignee: q.assignee,
      priority: q.priority,
      due_before: q.due_before,
    }),
    // Custom fields: ?field.<key>=<value>, every one must match.
    ...(fieldFiltersFromQuery(q) ? { fields: fieldFiltersFromQuery(q) } : {}),
    // Stewards only, enforced below: the archive is theirs to look through.
    ...(q.archived === "1" ? { archived: true } : {}),
  });
  if (q.archived === "1") {
    const email = await resolveCallerEmail(userId);
    const mine = [];
    for (const n of nodes) if (await canArchiveNode(nestId, n.id, email)) mine.push(n);
    return c.json({ count: mine.length, nodes: mine });
  }
  // The nest-wide shape is NOT bundled here: it describes the whole nest
  // whatever level was asked for, so bundling recomputed it on every folder
  // expand. It has its own endpoint and its own cache entry.
  return c.json({ count: nodes.length, nodes });
});

// POST /nests/:nestId/nodes/bulk-update — one patch over many nodes (the
// board List view's bulk actions; MCP context_bulk_update). Write-tier at the
// nest middleware like every POST; each node is then permission-checked and
// governed on its own (src/nodes/bulk-update.ts). Registered before the
// /:nodeId{.+} routes so "bulk-update" is never read as a node id.
nodeRoutes.post("/bulk-update", async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ValidationError("request body must be a JSON object");
  }
  const result = await bulkUpdateNodes(
    c.req.param("nestId")!,
    { userId: c.get("userId"), userEmail: await getUserEmail(c) },
    { ids: body.ids, selector: body.selector, patch: body.patch },
    { client: attributeRequest(c, body.client), allowDraft: body.allow_draft === true },
  );
  return c.json(result);
});

// POST /nests/:nestId/nodes/bulk-move { ids, folder } and /bulk-delete { ids } —
// the Documents list's multi-select actions (MCP context_move / context_delete
// with `ids`). Each document is moved or deleted on its own, with the same
// permission and review rules as one by one (src/nodes/bulk-actions.ts).
nodeRoutes.post("/bulk-move", async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ValidationError("request body must be a JSON object");
  }
  return c.json(
    await bulkMoveNodes(
      c.req.param("nestId")!,
      { userId: c.get("userId"), userEmail: await getUserEmail(c) },
      { ids: body.ids, folder: body.folder },
    ),
  );
});

nodeRoutes.post("/bulk-delete", async (c) => {
  const body = await c.req.json<Record<string, unknown>>().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new ValidationError("request body must be a JSON object");
  }
  return c.json(
    await bulkDeleteNodes(
      c.req.param("nestId")!,
      { userId: c.get("userId"), userEmail: await getUserEmail(c) },
      { ids: body.ids },
      { client: attributeRequest(c, body.client) },
    ),
  );
});

/** `web_url` on a write response: the document's page in the web app — the
 *  link for a person, as opposed to this API address (PO-1336). Absent when the
 *  server's public address is unknown. Writes only: the GET shape is pinned by
 *  the characterization goldens and its readers already hold the id. */
function webLinkFields(c: { req: { url: string } }, nestId: string, nodeId: string): { web_url?: string } {
  const url = documentWebUrl(requestBaseUrl(c.req.url), nestId, nodeId);
  return url ? { web_url: url } : {};
}

// POST /nests/:nestId/nodes
nodeRoutes.post("/", async (c) => {
  const body = await c.req.json<{
    title?: string;
    content?: string;
    type?: string;
    tags?: string[];
    scope?: string;
    status?: string;
    schedule?: string;
    model?: string;
    construct?: ConstructBlock | null;
    description?: string;
    folder?: string;
    prime?: boolean;
    always_include?: boolean;
    client?: unknown;
    assignee?: string | null;
    due?: string | null;
    priority?: string | null;
    parent?: string | null;
    fields?: Record<string, unknown>;
    view?: unknown;
  }>();

  if (!body.title || !body.content) {
    throw new ValidationError("title and content are required");
  }
  if (body.folder !== undefined && typeof body.folder !== "string") {
    throw new ValidationError("folder must be a string path like \"gtm/deals\"");
  }

  const nestId = c.req.param("nestId")!;
  const authorEmail = await getUserEmail(c);

  // Org contributor (CU-wdqcq05rz6): admitted at read tier by the access gate
  // for exactly this route. Their document is a draft sent to review, never
  // published, whatever the nest's self-publish postures.
  if (c.get("orgContribution") === true && c.get("nestPermission") === "read") {
    assertContributorCreate(body as Record<string, unknown>);
    await assertNotPushGated({ nestId, userId: c.get("userId"), ...writeCredential(c) });
    const { node, review } = await contributeDocument(
      nestId,
      {
        title: body.title,
        content: body.content,
        tags: body.tags,
        folder: body.folder,
        client: attributeRequest(c, body.client),
      },
      authorEmail,
      { baseUrl: requestBaseUrl(c.req.url) },
    );
    return c.json(
      {
        node: (await withComputedFields(nestId, [toNodeResponse(node)]))[0],
        review,
        org_contribution: true,
      },
      201,
    );
  }

  // Agent-write gate. Only an agent is held (an API key, or an app signed in
  // with OAuth): a person creating a document in the web UI authenticates
  // with a session cookie and is exactly who would be confirming it. Same
  // hold, same 202 contract as bulk publish.
  const { keyId, agentSurface: agent } = writeCredential(c);
  // An HTML page sent as a document by an agent is stored as the artifact it
  // is (nodes/html-artifact.ts, PO-1336) — the same guard context_create
  // applies. Agents only, like the hold below: a person who types a code
  // block into the editor meant a code block.
  const html = agent ? htmlWriteGuard({ type: body.type, content: body.content }) : null;
  if (html) {
    body.content = html.content;
    if (html.type) body.type = html.type;
  }
  if (agent) {
    const pending = await holdWriteIfGated({
      nestId,
      userId: c.get("userId"),
      keyId,
      keyLabel: c.get("apiKeyLabel") ?? null,
      userEmail: authorEmail,
      payload: {
        documents: [
          {
            title: body.title,
            content: body.content,
            type: body.type,
            tags: body.tags,
            scope: body.scope,
            status: body.status,
            schedule: body.schedule,
            model: body.model,
            construct: body.construct,
            description: body.description,
            folder: body.folder,
            prime: body.prime,
            alwaysInclude: body.always_include,
            ...customFieldsFromBody(body),
            ...viewFromBody(body),
          },
        ],
      },
    });
    if (pending) return c.json(heldWriteResponse(nestId, pending), 202);
  }

  const { node, inviteOffer } = await createNode(
    nestId,
    {
      title: body.title,
      content: body.content,
      type: body.type,
      tags: body.tags,
      scope: body.scope,
      status: body.status,
      schedule: body.schedule,
      model: body.model,
      construct: body.construct,
      description: body.description,
      folder: body.folder,
      prime: body.prime,
      alwaysInclude: body.always_include,
      client: attributeRequest(c, body.client),
      ...taskFieldsFromInput(body),
      ...customFieldsFromBody(body),
      ...viewFromBody(body),
    },
    authorEmail,
  );

  // Resolve stewards for the response
  const resolved = await stewardship.resolveStewardsForNode(nestId, node.id);
  // A table with :ref columns reports refs that name no readable node. Never
  // blocks: the write above already landed. Absent for everything else.
  const tableRefs = await tableRefReport(nestId, node, c.get("userId"), authorEmail);

  return c.json({
    node: (await withComputedFields(nestId, [toNodeResponse(node)]))[0],
    ...webLinkFields(c, nestId, node.id),
    ...(html ? { notice: htmlWriteNotice(html) } : {}),
    ...(tableRefs ? { table_refs: tableRefs } : {}),
    // PO-1625: people the document named who are not in the nest.
    ...(inviteOffer ?? {}),
    stewards: resolved.length > 0
      ? resolved.map((r) => ({
        email: r.steward.userEmail,
        role: r.steward.role,
        source: r.source,
      }))
      : undefined,
  }, 201);
});

// ─── Governance GET endpoints (before the catch-all) ────────────────
// These must be registered BEFORE the /:nodeId{.+} catch-all.
// Import governance services inline to avoid circular deps.

// NOTE: no `/:nodeId{.+}/stewards` handler here, for the same reason as
// /versions below: governanceNodeRoutes serves that path first. The copy that
// used to sit here was unreachable and ungated — a second, looser door onto
// the same data if the mount order ever changed. The gated one lives there.

// NOTE: no `/:nodeId{.+}/versions` handler here. governanceNodeRoutes is
// mounted ahead of nodeRoutes (see app.ts) and registers the same path, so a
// duplicate here is unreachable — it silently shadowed itself, which is why the
// `resolvedBy` enrichment it used to carry never reached the UI. That query now
// lives in the governance handler alongside the per-version change log.

// GET /nests/:nestId/nodes/:nodeId/reviews
nodeRoutes.get("/:nodeId{.+}/reviews", async (c) => {
  const nestId = c.req.param("nestId")!;
  const nodeId = c.req.param("nodeId")!;

  const { getReviewHistory } = await import("../governance/review-service.js");
  const history = await getReviewHistory(nestId, nodeId);
  return c.json({ reviews: history });
});

/** The version the caller read (`X-Base-Version`), for save, discard and revert.
 *  Undefined when not sent; a malformed one is refused, never ignored. */
function baseVersionHeader(c: Context): number | undefined {
  const raw = c.req.header("X-Base-Version")?.trim();
  if (!raw) return undefined;
  if (!/^\d+$/.test(raw)) throw new ValidationError("X-Base-Version must be a whole number");
  return Number(raw);
}

// POST /nests/:nestId/nodes/:nodeId/discard — throw away the unreviewed work on
// a node: the file goes back to its last sealed version and the draft rows above
// it are dropped. A node that was never published is deleted outright (nothing
// to fall back to) — the response says which happened. POST suffix route.
nodeRoutes.post("/:nodeId{.+}/discard", async (c) => {
  const nestId = c.req.param("nestId")!;
  const nodeId = c.req.param("nodeId")!;

  const userId = c.get("userId");
  const userEmail = await resolveCallerEmail(userId);
  if (!(await canReadNode(nestId, nodeId, userId, userEmail))) {
    return c.json(
      { error: "Access denied — no steward assignment for this node" },
      403,
    );
  }

  const result = await discardDraft(nestId, nodeId, userEmail, { expectHead: baseVersionHeader(c) });
  return c.json({ ok: true, ...result });
});

// POST /nests/:nestId/nodes/:nodeId/archive and .../unarchive — out of lists and
// retrieval and back, history kept (spec §1.13). A steward's call, like approving.
for (const action of ["archive", "unarchive"] as const) {
  nodeRoutes.post(`/:nodeId{.+}/${action}`, async (c) => {
    const nestId = c.req.param("nestId")!;
    const nodeId = c.req.param("nodeId")!;
    const userEmail = await resolveCallerEmail(c.get("userId"));
    // Admitted at read tier (app.ts), so the archived-nest cap is checked here.
    if (await isNestArchived(nestId)) {
      return c.json({ error: "This nest is archived, so it is read-only. Restore it to make changes.", archived: true }, 403);
    }
    if (!(await canArchiveNode(nestId, nodeId, userEmail))) {
      return c.json({ error: `Only a steward of this document can ${action} it.` }, 403);
    }
    if (action === "unarchive") {
      return c.json({
        ok: true,
        ...(await unarchiveNode(nestId, nodeId, userEmail, { client: attributeRequest(c, undefined) })),
      });
    }
    const body = await c.req.json<{ reason?: unknown }>().catch(() => ({}) as { reason?: unknown });
    const archived = await archiveNode(nestId, nodeId, userEmail, {
      ...(typeof body.reason === "string" ? { reason: body.reason } : {}),
      client: attributeRequest(c, undefined),
    });
    return c.json({ ok: true, archived });
  });
}

// POST /nests/:nestId/nodes/:nodeId/revert — restore an old version by writing
// its reconstructed content as a NEW version (history is append-only; nothing
// is lost). Read-gated; updateNode applies the write. POST suffix route — no
// POST catch-all to swallow it.
nodeRoutes.post("/:nodeId{.+}/revert", async (c) => {
  const nestId = c.req.param("nestId")!;
  const nodeId = c.req.param("nodeId")!;

  const userId = c.get("userId");
  const userEmail = await resolveCallerEmail(userId);
  if (!(await canReadNode(nestId, nodeId, userId, userEmail))) {
    return c.json(
      { error: "Access denied — no steward assignment for this node" },
      403,
    );
  }

  const body = await c.req
    .json<{ targetVersion?: number; client?: unknown }>()
    .catch(() => ({}) as { targetVersion?: number; client?: unknown });
  const targetVersion = Number(body.targetVersion);
  if (!Number.isInteger(targetVersion) || targetVersion < 1) {
    throw new ValidationError("targetVersion (a positive integer) is required");
  }

  const { node, version } = await restoreVersion(nestId, nodeId, targetVersion, userEmail, {
    client: attributeRequest(c, body.client),
    expectHead: baseVersionHeader(c),
  });
  await trackEvent("node.revert", { nestId, nodeId, targetVersion });
  return c.json({ ok: true, version, node: toNodeResponse(node) });
});

// POST /nests/:nestId/nodes/:nodeId/move — relocate a document to another
// folder. Body: { "folder": "gtm/deals" } ("" = nest root). The id changes;
// version history, review state, annotations, edges, grants, and traces all
// follow (see moveNode). POST suffix route, same shape as /revert.
nodeRoutes.post("/:nodeId{.+}/move", async (c) => {
  const nestId = c.req.param("nestId")!;
  const nodeId = c.req.param("nodeId")!;

  const userId = c.get("userId");
  const userEmail = await resolveCallerEmail(userId);
  if (!(await canReadNode(nestId, nodeId, userId, userEmail))) {
    return c.json(
      { error: "Access denied — no steward assignment for this node" },
      403,
    );
  }

  const body = await c.req
    .json<{ folder?: string }>()
    .catch(() => ({}) as { folder?: string });
  if (typeof body.folder !== "string") {
    throw new ValidationError('folder (a string; "" for the nest root) is required');
  }

  const { node, previousId } = await moveNode(nestId, nodeId, body.folder, userEmail);
  return c.json({ ok: true, node: toNodeResponse(node), previousId });
});

// GET /nests/:nestId/nodes/:nodeId/embed — one linked node as the document
// page opens it in place (PO-1855): the version this reader gets, its task
// fields and whether they may edit it. 404 for a node they can't read, the
// same as one that doesn't exist. MCP twin: context_get { include_links }.
nodeRoutes.get("/:nodeId{.+}/embed", async (c) => {
  const nestId = c.req.param("nestId")!;
  const userId = c.get("userId");
  const { versions: versionManager } = await engineCache.get(nestId);
  const ctx = {
    versionManager,
    nestId,
    userId,
    userEmail: await resolveCallerEmail(userId),
    capability: c.get("keyCapability"),
  };
  // context_get's read, plus the person's own working draft, as the page shows it.
  const embed = await linkedNode(nestId, c.req.param("nodeId")!, ctx, linkedReader(ctx, { ownDraft: true }));
  if (!embed) throw new NotFoundError("Not found");
  embed.body = await projectHiddenLinks(embed.body, { nestId, id: embed.id, userEmail: ctx.userEmail, version: embed.version }, linkedReader(ctx, { ownDraft: true }), embed.can_edit);
  return c.json({ embed });
});

// POST /nests/:nestId/nodes/:nodeId/convert — Make N tasks / Make document
// (PO-1854): { to: "task", lines } or { to: "document", heading }, with
// nth when the text repeats. Undo is the
// same route with { undo: <made, as the convert returned it> }. The MCP twin
// is context_convert; both call nodes/convert.ts.
nodeRoutes.post("/:nodeId{.+}/convert", async (c) => {
  const nestId = c.req.param("nestId")!;
  const nodeId = c.req.param("nodeId")!;
  const userId = c.get("userId");
  const caller = {
    userId,
    userEmail: await resolveCallerEmail(userId),
    capability: c.get("keyCapability"),
    client: attributeRequest(c, undefined),
    // An API key is an agent surface, as on POST /nodes; a person's session is not.
    agent: c.get("apiKeyId") ? { keyId: c.get("apiKeyId") ?? null, keyLabel: c.get("apiKeyLabel") ?? null } : null,
  };
  const body = await c.req.json<Record<string, any>>().catch(() => ({}) as Record<string, any>);
  if (Array.isArray(body.undo)) {
    return c.json(await undoConvert(nestId, nodeId, body.undo, caller));
  }
  if (body.to !== "task" && body.to !== "document") throw new ValidationError('to must be "task" or "document"');
  return c.json(await convertSelection(nestId, nodeId, { to: body.to, lines: body.lines, heading: body.heading, nth: body.nth }, caller));
});

// Watchers — "tag a person to this node". Watchers of an agent hear when its
// output lands for review; watchers of a document hear when the document
// itself does. Suffix routes, same shape as /revert and /move.

// GET /nests/:nestId/nodes/:nodeId/watchers
nodeRoutes.get("/:nodeId{.+}/watchers", async (c) => {
  const nestId = c.req.param("nestId")!;
  const nodeId = c.req.param("nodeId")!;
  // A watcher row is a person's address, so the list is for people on the
  // nest who can read the node. Anyone else gets the answer a node with no
  // watchers gives (PO-1192): a node the caller can't read, and every node for
  // someone who reaches the nest only through its visibility (the same line
  // GET …/stewards draws around addresses).
  const userId = c.get("userId");
  if (
    (await isPublicReader(nestId, userId)) ||
    !(await canReadNode(nestId, nodeId, userId, await resolveCallerEmail(userId)))
  ) {
    return c.json({ watchers: [] });
  }
  return c.json({ watchers: await listWatchers(nestId, nodeId) });
});

// POST /nests/:nestId/nodes/:nodeId/watchers { email }
nodeRoutes.post("/:nodeId{.+}/watchers", async (c) => {
  const nestId = c.req.param("nestId")!;
  const nodeId = c.req.param("nodeId")!;
  const body = await c.req.json<{ email?: string }>().catch(() => ({}) as { email?: string });
  const email = typeof body.email === "string" ? body.email.trim() : "";
  if (!email || !email.includes("@")) {
    throw new ValidationError("email is required");
  }
  await addWatcher(nestId, nodeId, email, await getUserEmail(c));
  return c.json({ watchers: await listWatchers(nestId, nodeId) }, 201);
});

// DELETE /nests/:nestId/nodes/:nodeId/watchers?email=
nodeRoutes.delete("/:nodeId{.+}/watchers", async (c) => {
  const nestId = c.req.param("nestId")!;
  const nodeId = c.req.param("nodeId")!;
  const email = c.req.query("email")?.trim() ?? "";
  if (!email) throw new ValidationError("email query param is required");
  if (!(await removeWatcher(nestId, nodeId, email))) {
    throw new NotFoundError("Not watching");
  }
  return c.json({ watchers: await listWatchers(nestId, nodeId) });
});

// Relations — blocks / blocked_by / relates_to / duplicates (src/nodes/
// relations.ts). Not behind FEATURE_WORKFLOW_PLANE: relations are core task
// UX. Reads are read-tier; POST/DELETE are write-tier via the nest
// middleware, the same tier as editing the task.

// GET /nests/:nestId/nodes/:nodeId/relations
nodeRoutes.get("/:nodeId{.+}/relations", async (c) => {
  const nestId = c.req.param("nestId")!;
  const userId = c.get("userId");
  const caller = { nestId, userId, userEmail: await resolveCallerEmail(userId) };
  if (await isArchivedForCaller(nestId, c.req.param("nodeId")!, caller.userEmail)) throw new NotFoundError("Node not found");
  return c.json(await listRelations(caller, c.req.param("nodeId")!));
});

// POST /nests/:nestId/nodes/:nodeId/relations { type, node }
nodeRoutes.post("/:nodeId{.+}/relations", async (c) => {
  const nestId = c.req.param("nestId")!;
  const userId = c.get("userId");
  const body = await c.req
    .json<Record<string, unknown>>()
    .catch(() => ({}) as Record<string, unknown>);
  const caller = { nestId, userId, userEmail: await resolveCallerEmail(userId) };
  const out = await addRelation(caller, c.req.param("nodeId")!, body.type, body.node);
  return c.json(out, 201);
});

// DELETE /nests/:nestId/nodes/:nodeId/relations/:relationId
nodeRoutes.delete("/:nodeId{.+}/relations/:relationId", async (c) => {
  const nestId = c.req.param("nestId")!;
  const userId = c.get("userId");
  const caller = { nestId, userId, userEmail: await resolveCallerEmail(userId) };
  return c.json(
    await removeRelation(caller, c.req.param("nodeId")!, c.req.param("relationId")),
  );
});

// GET /nests/:nestId/nodes/:nodeId — the greedy catch-all. Safe ONLY because
// createApp pins LinearRouter: it matches in registration order with
// per-route backtracking, so the suffix action routes above (and the
// governance/annotation sub-routers mounted before this one) win first at
// any id depth. Under the default SmartRouter this same pattern either
// shadows every suffix route (RegExpRouter) or breaks for ids nested 3+
// segments (TrieRouter fallback) — don't change the router without
// re-running test/nested-node-actions.test.ts.

// GET /nests/:nestId/nodes/:nodeId{.+} — read a single node (catch-all, must be LAST)
nodeRoutes.get("/:nodeId{.+}", async (c) => {
  const nestId = c.req.param("nestId")!;
  const nodeId = c.req.param("nodeId")!;
  const { storage, versions: versionManager } = await engineCache.get(nestId);

  const userId = c.get("userId");
  const userEmail = await resolveCallerEmail(userId);
  // Shared read: resolves, gates, and asks the engine to verify the checksum so
  // drift surfaces as pendingChange (last-approved content returned in place of
  // the live bytes, hootie-inbox-spec §4.2). Staging the drift as a suggestion
  // stays here — it is what makes the next pendingChange lookup resolve a real
  // id, and only this surface does it.
  // One body for every miss (po-1568): a hidden draft must not differ from a missing id.
  let node = await getNodeForCaller(
    nestId,
    { id: nodeId },
    userId,
    userEmail,
    { verifyChecksum: true, includeArchived: true },
  ).catch((err) => {
    throw err instanceof NotFoundError ? new NotFoundError("Node not found") : err;
  });
  if (node.pendingChange) {
    try {
      await scanDocumentForDrift(nestId, nodeId, userEmail || "system:read");
      const refreshed = await getPendingChange(nestId, nodeId);
      if (refreshed) node.pendingChange = refreshed;
    } catch (err) {
      console.error("[external-edit] stage-on-read failed:", err);
    }
    // Engine returns the nearest *keyframe* body (every 10 versions) as
    // the approved baseline — at v=5 that's the v=1 keyframe, so the
    // editor would render the original draft body underneath the drift
    // banner. Reconstruct the actual latest version from history.yaml
    // so the user sees the current approved state, with the drift shown
    // separately via the suggestion patch.
    try {
      const latest = await loadLatestApprovedNode(nestId, nodeId);
      if (latest) {
        node = { ...latest, pendingChange: node.pendingChange };
      }
    } catch (err) {
      console.error("[external-edit] reconstruct-latest failed:", err);
    }
  }
  const [response] = await withComputedFields(nestId, [toNodeResponse(node)]);
  // Open blockers (task relations) — the "Blocked" badge's source.
  const blockers = (await openBlockerCounts(nestId, [node.id])).get(node.id);
  if (blockers) response.open_blockers = blockers;
  // The read got past every gate — record it for the admin activity log
  // (fire-and-forget, throttled; never slows or fails the read).
  recordNodeAccess({
    nestId,
    nodeIds: [node.id],
    action: "read",
    surface: "api",
    userId,
    userEmail,
    client: readClient(c),
    // The version in the response is the one served (the live draft, or the
    // reconstructed latest approved version when there is pending drift).
    versions: { [node.id]: response.version },
    hops: { [node.id]: { hop: 0 } },
    sizes: { [node.id]: Buffer.byteLength(node.body || "", "utf8") },
  });
  const publicReader = await isPublicReader(nestId, userId);

  // Author + collaborators (same additive fields as the list response).
  // Single-node call takes resolveAuthorship's indexed fast path.
  // Withheld from public readers: the roster is the nest's people, not its
  // published content, so it stays behind the same gate as the body. They
  // keep the frontmatter-only `author` toNodeResponse already set.
  if (!publicReader) {
    const people = (
      await resolveAuthorship(nestId, [
        { id: nodeId, frontmatterAuthor: node.frontmatter?.author ?? null },
      ])
    ).get(nodeId);
    if (people) {
      response.author = people.author;
      const agentName = people.author ? (await personaNames([people.author])).get(people.author) : undefined;
      if (agentName) response.author_name = agentName;
      response.collaborators = people.collaborators;
    }
  }

  // The latest version's two writers — the human and the agent — for the
  // document byline. The latest edit, draft included: a member reads the
  // live document here (context_get, which serves agents the approved body,
  // names that version instead). Not for a public reader or a headless key
  // (AC-NH-08), who would be served the approved version.
  if (await canSeeEditors(nestId, userId, { publicReader })) {
    const last = await versions.getVersionAttribution(nestId, nodeId);
    if (last) response.last_edit = versions.toLastEdit(last);
  }

  // The caller's share grant on THIS node, if any. A grant is access, not
  // stewardship, so it appears in neither the nest permission (a grantee reads
  // as "read" whatever their grant says) nor the per-node steward roles — and
  // without it the client cannot tell a write grantee from a viewer, and shows
  // the person who was granted edit rights a read-only document.
  (response as any).myGrant = await resolveNodeGrant(nestId, userId, nodeId);

  // Public readers see approved version body only. ?approved_only=1 asks for
  // the same body on purpose — an owner previewing the public reader — and
  // mirrors the listing's flag; it narrows what is served, never widens it.
  const approvedOnly = c.req.query("approved_only") === "1" || c.req.query("approved_only") === "true";
  // A pending Surfaces edit is a chat-derived draft: below write, serve the
  // approved body as a public reader gets it (security round 2, M1d). So is a
  // draft withheld from a view-only member (po-1568).
  const surfaceEdit = await approvedOnlyFor(nestId, nodeId, userId);
  // A write grantee, or a contributor on their own proposal, reads the draft
  // they edit (seesOwnDraft) — approved-only would hide what they just saved.
  const approvedBody = publicReader && !(await seesOwnDraft(nestId, nodeId, userId, userEmail));
  if (approvedBody || approvedOnly || surfaceEdit) {
    let approved = await versions.getApprovedVersion(nestId, nodeId);
    if (approved != null) {
      // Kept for the raw path: frontmatter=1 must serve the APPROVED
      // snapshot's stored frontmatter, never the live working copy's.
      let approvedRaw = "";
      // Field values are the approved version's too, never the live draft's.
      setStoredFields(response, {});
      response.construct = undefined;
      try {
        ({ raw: approvedRaw, version: approved } = await reconstructApproved(
          versionManager,
          nestId,
          nodeId,
          approved,
        ));
        response.content = bodyOnly(nodeId, approvedRaw);
        setStoredFields(response, fieldsOfRaw(nodeId, approvedRaw));
        response.construct = constructOfRaw(nodeId, approvedRaw);
        await withComputedFields(nestId, [response]);
        // A pdf node's `pdf:` block must describe the same version as the
        // body — the approved one, whose binary is what /pdf serves here —
        // not the live draft's.
        if (response.type === "pdf") {
          const approvedPdf = pdfMetaOf(nodeId, approvedRaw);
          if (approvedPdf) response.pdf = approvedPdf;
        }
      } catch (err) {
        console.error(
          "reconstructVersion failed (public single)",
          nodeId,
          approved,
          err,
        );
        response.content = "";
      }
      response.version = approved;
      response.status = "published";
      // The byline names the served (approved) version's writers, not the
      // hidden draft's — its author, agent and session stay behind the gate.
      if (response.last_edit && response.last_edit.version !== approved) {
        const last = await versions.getVersionAttribution(nestId, nodeId, approved);
        if (last) response.last_edit = versions.toLastEdit(last);
        else delete response.last_edit;
      }
      approvedRaw = (await projectResponseLinks(c, nestId, nodeId, userEmail, response, approvedRaw))!;
      if (isRawFormat(c)) {
        if (response.type === ARTIFACT_NODE_TYPE) {
          const ran = await rawArtifact(c, nestId, nodeId, userId, userEmail, response, approved);
          if (ran) return ran;
        }
        return rawNodeBody(c, response, approvedRaw);
      }
      if (isMarkdownFormat(c)) {
        return c.body(nodeAsMarkdown(response, nodeId), 200, {
          "Content-Type": "text/markdown; charset=utf-8",
        });
      }
      return c.json({ node: response, ...((response as { archived?: unknown }).archived ? { archived: true } : {}) });
    }
    // Nothing approved yet. A public reader never gets here (canReadNode
    // refused them above), but an owner asking for approved_only would fall
    // through to their own draft — under a "this is what visitors see"
    // banner. The honest answer is the one a visitor gets: no such page.
    if (approvedOnly) {
      throw new NotFoundError("This document has no published version yet.");
    }
  }

  // The block list (refs, selectors) goes to writers only: views/core.ts treats
  // denied and missing refs alike, and handing a reader the refs would undo that.
  const viewBlock = node.frontmatter?.view;
  // Everyone who can read a view learns two booleans, never a ref: whether
  // its layout has an html block (an app the UI can open on its own,
  // `…/view/hosted?mode=app`), and whether its author made App the default
  // with the `#view:app` tag.
  if (response.type === "view") {
    (response as any).view_app = viewAppInfo(viewBlock, (response as any).tags ?? node.frontmatter?.tags);
  }
  if (
    response.type === "view" &&
    viewBlock &&
    (permissionLevel(c.get("nestPermission")) >= permissionLevel("write") ||
      (await stewardship.canUserEdit(nestId, nodeId, await getUserEmail(c))).allowed)
  ) {
    (response as any).view = viewBlock;
  }

  // Resolved-from-DB workflow status; on-disk frontmatter status is
  // ignored entirely so the file never gets rewritten on workflow
  // transitions.
  response.status = node.pendingChange
    ? "external_edit_pending"
    : await versions.getDisplayStatus(nestId, nodeId);
  // Surface the pending review's submitter so the UI can hide the
  // approve/reject affordance from that user (SoD). Server enforces too.
  if (response.status === "pending_review") {
    const pending = await reviews.getPendingReview(nestId, nodeId);
    (response as any).pendingReviewBy = pending?.requestedBy ?? null;
  }
  // How the last review ended, so a sent-back document (status draft) reads
  // "Sent back" and one declined for good (status rejected) reads "Rejected"
  // (glossary; #768 W-3, W2-1). Nothing while it is in review or published.
  if (response.status === "draft" || response.status === "rejected") {
    const verdict = await versions.getLastVerdict(nestId, nodeId);
    if (verdict) (response as any).resolutionKind = verdict;
  }
  // Latest deletion flag, pending or declined. Pending hides the doc view's
  // "Request deletion" button; declined carries the resolver's note, which is
  // the only way the person who asked learns the answer.
  (response as any).deletionRequest = await reviews.getLatestDeletionRequest(
    nestId,
    nodeId,
  );
  const projectedRaw = await projectResponseLinks(c, nestId, nodeId, userEmail, response, node.rawContent);
  if (isRawFormat(c)) {
    if (response.type === ARTIFACT_NODE_TYPE) {
      const ran = await rawArtifact(c, nestId, nodeId, userId, userEmail, response, node.frontmatter?.version ?? null);
      if (ran) return ran;
    }
    // node.rawContent is the exact stored bytes (readDocument and the
    // drift-path loadLatestApprovedNode both come through parseDocument),
    // so frontmatter=1 prepends the block exactly as stored.
    return rawNodeBody(c, response, projectedRaw);
  }
  if (isMarkdownFormat(c)) {
    return c.body(nodeAsMarkdown(response, nodeId), 200, {
      "Content-Type": "text/markdown; charset=utf-8",
    });
  }
  // archived: true beside the node (Memory): a retired note says so at the top level.
  return c.json({ node: response, ...((response as { archived?: unknown }).archived ? { archived: true } : {}) });
});

// PATCH /nests/:nestId/nodes/:nodeId — greedy catch-all; see the
// LinearRouter note on the GET route above.
nodeRoutes.patch("/:nodeId{.+}", async (c) => {
  const nestId = c.req.param("nestId")!;
  const nodeId = c.req.param("nodeId")!;
  const body = await c.req.json<{
    content?: string;
    append?: string;
    tags?: string[];
    status?: string;
    title?: string;
    description?: string;
    changeNote?: string;
    schedule?: string;
    model?: string;
    construct?: unknown;
    prime?: boolean | null;
    always_include?: boolean | null;
    client?: unknown;
    type?: string;
    assignee?: string | null;
    due?: string | null;
    priority?: string | null;
    parent?: string | null;
    fields?: Record<string, unknown>;
    view?: unknown;
    /** Compare-and-set: refused (409) unless the head is still this version. */
    base_version?: number;
    /** Move a task to this stage (its stage-group tag). */
    stage?: string;
    /** Send a draft this write leaves to review. */
    submit_review?: boolean;
  }>();
  if (body.type !== undefined && typeof body.type !== "string") {
    throw new ValidationError("type must be a string");
  }
  if (body.base_version !== undefined && !(Number.isInteger(body.base_version) && body.base_version >= 0)) {
    throw new ValidationError("base_version must be a whole number");
  }

  // Org contributor (CU-wdqcq05rz6): admitted at read tier for this route
  // only. The edit is proposed as a draft for review; the published text
  // stays exactly as it is until a reviewer approves. Ahead of the
  // X-Base-Version check on purpose: that 409 names who last changed the
  // document and echoes the working version, which for a contributor could
  // be someone else's unapproved draft. proposeEdit's own checks decide.
  if (c.get("orgContribution") === true && c.get("nestPermission") === "read") {
    assertContributorPatch(body as Record<string, unknown>);
    await assertNotPushGated({ nestId, userId: c.get("userId"), ...writeCredential(c) });
    const authorEmail = await getUserEmail(c);
    const { node, version, review } = await proposeEdit(
      nestId,
      nodeId,
      c.get("userId"),
      {
        content: body.content,
        append: body.append,
        title: body.title,
        description: body.description,
        tags: body.tags,
        changeNote: body.changeNote,
        client: attributeRequest(c, body.client),
      },
      authorEmail,
      { baseUrl: requestBaseUrl(c.req.url) },
    );
    const response = (await withComputedFields(nestId, [toNodeResponse(node)]))[0];
    await projectResponseLinks(c, nestId, node.id, authorEmail, response);
    return c.json({
      node: response,
      version,
      review,
      org_contribution: true,
    });
  }

  // Conflict detection: the X-Base-Version header (REST) or the body's
  // base_version (MCP-shaped callers, the view bridge). One check, made by
  // updateNode inside the write lock; the two must agree when both are sent.
  const headerBase = baseVersionHeader(c);
  if (headerBase !== undefined && body.base_version !== undefined && headerBase !== body.base_version) {
    throw new ValidationError("base_version mismatch: the X-Base-Version header and the body's base_version differ");
  }
  const baseVersion = body.base_version ?? headerBase;

  const authorEmail = await getUserEmail(c);

  // Same guard as POST and context_update (PO-1336): an agent's replaced body
  // that is an HTML page. Needs the stored type, so it reads the node. A failed
  // read skips the guard (never guess "document" and re-type a task or skill);
  // updateNode reads the node again and reports the error.
  let html: ReturnType<typeof htmlWriteGuard> = null;
  if (isAgentCaller(c) && typeof body.content === "string") {
    const { storage } = await engineCache.get(nestId);
    const stored = await storage.readDocument(nodeId).catch(() => null);
    html = stored
      ? htmlWriteGuard({
          type: body.type,
          storedType: stored.frontmatter.type as string | undefined,
          content: body.content,
        })
      : null;
    if (html) {
      body.content = html.content;
      if (html.type) body.type = html.type;
    }
  }

  const client = attributeRequest(c, body.client);
  let updated: Awaited<ReturnType<typeof updateNode>>;
  try {
    updated = await updateNode(
    nestId,
    nodeId,
    {
      stage: body.stage,
      content: body.content,
      append: body.append,
      tags: body.tags,
      title: body.title,
      description: body.description,
      status: body.status,
      changeNote: body.changeNote,
      schedule: body.schedule,
      model: body.model,
      construct: body.construct,
      prime: body.prime,
      alwaysInclude: body.always_include,
      client,
      type: body.type,
      ...taskFieldsFromInput(body),
      ...customFieldsFromBody(body),
      ...viewFromBody(body),
    },
    authorEmail,
    baseVersion !== undefined ? { expectHead: baseVersion } : {},
    );
  } catch (err) {
    if (err instanceof VersionConflictError) {
      // Who changed it, for the 409 (a read only: the check itself was the lock's).
      const last = await versions.checkConflict(nestId, nodeId, baseVersion!);
      console.warn(
        `[version-conflict] nest=${nestId} node=${nodeId} base=${baseVersion} current=${err.currentVersion} updated_by=${last.updatedBy ?? "?"}`,
      );
      return c.json(
        {
          error: "Version conflict",
          message: versions.conflictMessage(await titleForNode(nestId, nodeId), baseVersion, err.currentVersion),
          your_version: baseVersion,
          current_version: err.currentVersion,
          updated_by: last.updatedBy,
          updated_at: last.updatedAt,
          rejected_content: body.content || body.append || null,
        },
        409,
      );
    }
    throw err;
  }
  const { node, version: responseVersion, inviteOffer } = updated;
  const tableRefs = await tableRefReport(nestId, node, c.get("userId"), authorEmail);
  // Only a caller that asked to submit gets the review answer: the PATCH
  // response keeps its shape for everyone else.
  const review = body.submit_review === undefined ? {} : await submitDraftIfAsked({
    nestId,
    nodeId: node.id,
    version: responseVersion,
    ask: body.submit_review === true,
    requestedBy: authorEmail,
    note: body.changeNote,
    baseUrl: requestBaseUrl(c.req.url),
    client,
  });

  const response = (await withComputedFields(nestId, [toNodeResponse(node)]))[0];
  await projectResponseLinks(c, nestId, node.id, authorEmail, response);
  return c.json({
    node: response,
    version: responseVersion,
    ...review,
    ...webLinkFields(c, nestId, node.id),
    ...(html ? { notice: htmlWriteNotice(html) } : {}),
    ...(tableRefs ? { table_refs: tableRefs } : {}),
    // PO-1625: people the save newly named who are not in the nest.
    ...(inviteOffer ?? {}),
  });
});

// DELETE /nests/:nestId/nodes/:nodeId — greedy catch-all; see the
// LinearRouter note on the GET route above.
nodeRoutes.delete("/:nodeId{.+}", async (c) => {
  const nestId = c.req.param("nestId")!;
  const nodeId = c.req.param("nodeId")!;
  // The purge (storage docs, derived annotations node, governance rows,
  // tombstone) lives in the service so MCP's context_delete runs the same one.
  await deleteNode(nestId, nodeId, await getUserEmail(c), {
    client: attributeRequest(c, undefined),
  });
  return c.json({ deleted: true });
});

// ─── Helpers ────────────────────────────────────────────────────────────

/** The `pdf:` block recorded in a (reconstructed) raw document, if any. */
function pdfMetaOf(nodeId: string, raw: string) {
  try {
    return parseDocument(`${nodeId}.md`, raw, nodeId).frontmatter.pdf;
  } catch {
    return undefined;
  }
}

async function getUserEmail(c: any): Promise<string> {
  const userId = c.get("userId");
  const db = getDb();
  const user = await db
    .get("SELECT email FROM users WHERE id = ?", [userId]) as { email: string } | undefined;
  return user?.email || "anonymous@localhost";
}
