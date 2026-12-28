import { Hono } from "hono";
import { isHidden, seesSurfaceDrafts, hiddenSurfaceEdits } from "../surfaces/draft-visibility.js";
import { approvedReadableBody, runnableVersion, swapSurfaceEditBodies } from "./readable-body.js";
import type { ContextNode } from "@promptowl/contextnest-engine";
import type { AuthEnv } from "../auth/middleware.js";
import { engineCache } from "./engine.js";
import {
  ValidationError,
  NotFoundError,
  ForbiddenError,
} from "../shared/errors.js";
import { rebuildNodeIndex } from "./node-index.js";
import { readClient } from "../shared/client-metadata.js";
import { queryTableNode } from "../tables/query.js";
import { trackEvent } from "../telemetry/tracker.js";
import {
  resolveCallerEmail,
  filterAccessible,
  wholeNestRead,
  approvedOnlyIdsFor,
} from "../governance/access-guard.js";
import {
  resolveContext,
  approxTokens,
  type ContextRequest,
} from "./context-service.js";
import { requestBaseUrl } from "../shared/base-url.js";
import {
  nodeToMarkdown,
  nodesToMarkdown,
  isMarkdownFormat,
} from "./markdown-export.js";
import { resolveExportBody, resolveReadableBody } from "./readable-body.js";
import { isStewardshipEnabled } from "../nests/service.js";
import { countThreadsByNode } from "../annotations/service.js";
import { permissionLevel, isPublicReader, readsApprovedOnly } from "../shared/access.js";
import { exportNestBundle } from "../nests/bundle-service.js";
import { buildNestGraph } from "./graph-service.js";
import {
  listNodesForCaller,
  listNestFolders,
  nestCensus,
  RUNNABLE_NODE_TYPES,
  createEmptyFolder,
  vaultFolderExists,
  folderToSegments,
  moveFolder,
  isDerivedAnnotationsNode,
} from "./service.js";
import { matchDocuments, toSearchHit, discoverForSearch } from "./search.js";
import { messageHitsForDocumentSearch } from "../channels/message-search.js";
import { getDb } from "../db/client.js";
import { config } from "../config.js";
import { directHits, flushAccessLog, liveVersions, recordNodeAccess } from "../governance/access-log.js";
import { getPull, listPulls, pullViewer } from "../governance/pull-log-service.js";
import { serverRunNodeIds } from "../metacognition/store.js";

export const queryRoutes = new Hono<AuthEnv>();

// GET /nests/:nestId/changes?since=<ISO>&include_content=1
// Sync primitive for external mirrors (GitHub, GitBook): everything that
// changed after a point in time, in one deterministic call — created and
// updated docs (caller-gated via listNodesForCaller, so drafts/approvals
// follow the same rules as the node list) plus deletions from the
// node_deletions tombstones (DELETE purges all other traces of a node).
queryRoutes.get("/changes", async (c) => {
  const nestId = c.req.param("nestId")!;
  const userId = c.get("userId");
  const sinceRaw = c.req.query("since");
  const sinceMs = sinceRaw ? Date.parse(sinceRaw) : NaN;
  if (!sinceRaw || Number.isNaN(sinceMs)) {
    throw new ValidationError(
      'since must be an ISO-8601 date, e.g. ?since=2026-07-01T00:00:00Z',
    );
  }
  const includeContent = ["1", "true"].includes(
    c.req.query("include_content") || "",
  );

  const db = getDb();
  // Public readers only ever see the approved version's body — their change
  // signal must be approval time, not the raw frontmatter timestamps (see loop).
  const publicReader = await isPublicReader(nestId, userId);

  // Governed nests: an APPROVAL changes what read-tier mirrors see even
  // when the frontmatter updated_at predates `since` (edit before, publish
  // after). Treat approved_at as an additional change signal so a real
  // publish event is never silently dropped from the feed.
  const approvedRows = (await db.all(
    "SELECT node_id, approved_at FROM approved_versions WHERE nest_id = ?",
    [nestId],
  )) as Array<{ node_id: string; approved_at: string }>;
  // approved_at may be sqlite's "YYYY-MM-DD HH:MM:SS" (UTC) — normalize.
  const parseDbTs = (t: string) =>
    Date.parse(t.includes("T") ? t : `${t.replace(" ", "T")}Z`);
  const approvedAtMsByNode = new Map(
    approvedRows.map((r) => [r.node_id, parseDbTs(r.approved_at)]),
  );
  const publishedSince = new Set(
    approvedRows
      .filter((r) => parseDbTs(r.approved_at) > sinceMs)
      .map((r) => r.node_id),
  );
  // Tombstones newer than `since`. An id that is live again must be looked at
  // too, whatever its dates say: it is not a deletion to whoever can read it.
  const readTombstones = async () =>
    (await db.all(
      "SELECT node_id, deleted_by, deleted_at FROM node_deletions WHERE nest_id = ? AND deleted_at > ?",
      [nestId, new Date(sinceMs).toISOString()],
    )) as Array<{ node_id: string; deleted_by: string | null; deleted_at: string }>;
  const tombstoned = new Set((await readTombstones()).map((r) => r.node_id));

  // The documents that can appear in this answer, picked by their dates alone.
  // The dates are compared here, not in SQL: imported frontmatter holds them in
  // any form Date.parse reads. Access and governance work is then done for
  // these only, so a feed with nothing new does not cost the whole nest.
  const after = (t: unknown) => Date.parse((t as string) || "") > sinceMs; // NaN is never after
  // Bodies only when the caller asked to mirror them — otherwise this is a
  // metadata diff and the DB index answers it without touching the vault.
  const all = await listNodesForCaller(nestId, userId, {
    ...(includeContent ? { withContent: true } : {}),
    onlyChanged: (d) =>
      after(d.frontmatter.created_at) ||
      (!publicReader && after(d.frontmatter.updated_at)) ||
      publishedSince.has(d.id) ||
      tombstoned.has(d.id),
  });

  // `updatedOverride` lets the public-reader path report the approval time as
  // updated_at (the only moment their visible content actually changed) instead
  // of the raw frontmatter value.
  const summarize = (n: (typeof all)[number], updatedOverride?: string) => ({
    id: n.id,
    title: n.title,
    type: n.type,
    status: n.status,
    tags: n.tags,
    created_at: n.created_at,
    updated_at: updatedOverride ?? n.updated_at,
    ...(includeContent ? { content: n.content } : {}),
  });
  const created = [] as ReturnType<typeof summarize>[];
  const updated = [] as ReturnType<typeof summarize>[];
  for (const n of all) {
    if (publicReader) {
      // Public readers see the approved body only. Bucket on approval time, not
      // frontmatter updated_at — updateNode bumps updated_at on every governed
      // edit, incl. unapproved drafts the public body doesn't reflect, so keying
      // off it would flag a "change" that returns byte-identical approved
      // content. A node with no approved version isn't visible to them; skip it.
      const approvedMs = approvedAtMsByNode.get(n.id);
      if (approvedMs === undefined) continue;
      const approvedIso = new Date(approvedMs).toISOString();
      const createdAt = Date.parse(n.created_at || "");
      if (!Number.isNaN(createdAt) && createdAt > sinceMs) {
        created.push(summarize(n, approvedIso));
      } else if (approvedMs > sinceMs) {
        updated.push(summarize(n, approvedIso));
      }
      continue;
    }
    const createdAt = Date.parse(n.created_at || "");
    const updatedAt = Date.parse(n.updated_at || "");
    if (!Number.isNaN(createdAt) && createdAt > sinceMs) created.push(summarize(n));
    else if (!Number.isNaN(updatedAt) && updatedAt > sinceMs) updated.push(summarize(n));
    else if (publishedSince.has(n.id)) updated.push(summarize(n));
  }

  // deleted[] is write+ only. Tombstones bypass the per-node read gates
  // (the doc is gone, so filterAccessible can't vouch for it) — a read-tier
  // or public caller could otherwise learn node ids and deleter emails for
  // docs they were never allowed to see. `null` (not []) tells read-tier
  // mirrors "not available at your access level — reconcile by id diff",
  // so silence is never mistaken for "no deletions".
  const canSeeDeleted =
    permissionLevel(c.get("nestPermission")) >= permissionLevel("write");
  let deleted: Array<{
    id: string;
    deleted_by: string | null;
    deleted_at: string;
  }> | null = null;
  if (canSeeDeleted) {
    // Tombstones newer than `since`, minus anything that now exists again
    // (delete → recreate lands in created[], not deleted[]).
    // Read again after the listing, so a deletion in between is not lost.
    const rows = await readTombstones();
    const liveIds = new Set(all.map((n) => n.id));
    deleted = rows
      .filter((r) => !liveIds.has(r.node_id))
      .map((r) => ({ id: r.node_id, deleted_by: r.deleted_by, deleted_at: r.deleted_at }));
  }

  return c.json({
    since: new Date(sinceMs).toISOString(),
    now: new Date().toISOString(),
    created,
    updated,
    deleted,
  });
});

// GET /nests/:nestId/runnables
// Orchestrator surface: every runnable node (type agent/skill) with its
// schedule and content, so an external scheduler can connect, discover
// what to run and when, and pull the prompt/skill body in one call.
// Whoever pulls it runs it, so every caller — owner and editor keys
// included — gets the APPROVED version only (runnableVersion): an
// unapproved edit never takes effect, and an agent never approved is absent.
queryRoutes.get("/runnables", async (c) => {
  const nestId = c.req.param("nestId")!;
  const userId = c.get("userId");
  // Push the type filter down so only agent/skill docs pay the per-node
  // governance/version enrichment — not every plain document in the nest.
  const all = await listNodesForCaller(nestId, userId, {
    type: RUNNABLE_NODE_TYPES,
    // The prompt/skill body IS the payload here — an orchestrator pulls it to
    // run the thing, so this surface pays for the file reads.
    withContent: true,
  });
  // Metacognition agents are executed by this server; an external
  // orchestrator that also ran them on their schedule would double them up.
  const serverRun = config.FEATURE_METACOGNITION ? await serverRunNodeIds(nestId) : new Set<string>();
  const [governed, hidden] = await Promise.all([isStewardshipEnabled(nestId), hiddenSurfaceEdits(nestId)]);
  const served = await Promise.all(all.filter((n) => !serverRun.has(n.id)).map((n) => runnableVersion(nestId, n, governed, hidden)));
  const runnables = served.filter((n): n is NonNullable<typeof n> => n != null).map((n) => ({
    id: n.id,
    title: n.title,
    type: n.type,
    schedule: n.schedule ?? null,
    model: n.model ?? null,
    status: n.status,
    tags: n.tags,
    updated_at: n.updated_at,
    content: n.content,
  }));
  return c.json({ count: runnables.length, runnables });
});

// GET /nests/:nestId/graph
// Ontology graph: nodes, resolved [[wikilink]] edges, tag/category counts, and
// the stewardship overlay — for the graph view (links / stewardship / coverage
// gaps). Read-only assembly, gated to what the caller can read.
queryRoutes.get("/graph", async (c) => {
  const nestId = c.req.param("nestId")!;
  const userId = c.get("userId");
  const userEmail = await resolveCallerEmail(userId);
  // Steward emails are write+ only — same rule as the collaborators roster, so
  // a public/read tier can't enumerate member emails via the graph overlay.
  const canSeeIdentities =
    permissionLevel(c.get("nestPermission")) >= permissionLevel("write");
  const graph = await buildNestGraph(nestId, userId, userEmail, canSeeIdentities);
  // Workflow plane ("turing"): typed edges ride along when the flag is on.
  // Only edges whose BOTH endpoints are already in the caller-visible node
  // set — the graph's own access filtering stays authoritative.
  if (config.FEATURE_WORKFLOW_PLANE) {
    const rows = (await getDb().all(
      `SELECT e.from_node, e.to_node, e.condition_mode, t.name as type, t.color, t.is_flow
         FROM edges e JOIN edge_types t ON t.id = e.type_id
        WHERE e.nest_id = ?`,
      [nestId],
    )) as Array<{ from_node: string; to_node: string; condition_mode: string | null; type: string; color: string | null; is_flow: number }>;
    const visible = new Set(graph.nodes.map((n: any) => n.id));
    (graph as any).typedEdges = rows
      .filter((r) => visible.has(r.from_node) && visible.has(r.to_node))
      .map((r) => ({
        source: r.from_node,
        target: r.to_node,
        type: r.type,
        color: r.color,
        is_flow: !!r.is_flow,
        condition_mode: r.condition_mode,
      }));
  }
  return c.json(graph);
});

/** Pull replay (po-1252): bytes handed over per document. */
function bodySizes(nodes: Array<{ id: string; body?: string }>): Record<string, number> {
  return Object.fromEntries(nodes.map((n) => [n.id, Buffer.byteLength(n.body || "", "utf8")]));
}

// GET /nests/:nestId/pulls?limit=&before=&agent=
// The context pull log (po-1252): each retrieval call, newest first, as the
// ordered documents it handed over — what the Graph view replays. A read model
// over the access log; who may see whom is in pull-log-service.ts. Not on the
// headless key allowlist (src/auth/headless.ts), so access keys get a 403.
queryRoutes.get("/pulls", async (c) => {
  const nestId = c.req.param("nestId")!;
  const userId = c.get("userId");
  const agent = c.req.query("agent")?.trim();
  if (agent && agent.length > 200) throw new ValidationError("agent must be at most 200 characters");
  // Over 50 is clamped (listPulls), like the MCP tool; anything not a whole
  // number of pulls, or a cursor that isn't one, is a caller error.
  const limitRaw = c.req.query("limit");
  const limit = limitRaw === undefined || limitRaw === "" ? 20 : Number(limitRaw);
  if (!Number.isInteger(limit) || limit < 1) throw new ValidationError("limit must be a whole number of pulls, 1 or more");
  const before = c.req.query("before") || undefined;
  if (before !== undefined && !/^\d+$/.test(before)) throw new ValidationError("before must be a nextBefore cursor from a previous page");
  const viewer = await pullViewer(nestId, userId, await resolveCallerEmail(userId), {
    readOnlyKey: c.get("keyCapability") === "read",
  });
  await flushAccessLog(nestId);
  return c.json(
    await listPulls({
      nestId,
      viewer,
      limit,
      before,
      agent: agent || undefined,
    }),
  );
});

// GET /nests/:nestId/pulls/:pullId — one pull, same shape as a list item.
queryRoutes.get("/pulls/:pullId", async (c) => {
  const nestId = c.req.param("nestId")!;
  const userId = c.get("userId");
  const viewer = await pullViewer(nestId, userId, await resolveCallerEmail(userId), {
    readOnlyKey: c.get("keyCapability") === "read",
  });
  await flushAccessLog(nestId);
  const pull = await getPull({ nestId, viewer, pullId: c.req.param("pullId")! });
  if (!pull) throw new NotFoundError("Pull not found");
  return c.json({ pull });
});

// POST /nests/:nestId/context
// One-call context retrieval for app integrations. Accepts either a
// natural-language `prompt` (compiled to a selector server-side) or an
// explicit `selector`. Returns markdown ready to prepend to an LLM prompt,
// plus trace + manifest. The retrieval itself lives in context-service.ts,
// shared with Hootie's chat route.
queryRoutes.post("/context", async (c) => {
  const body = await c.req.json<ContextRequest>();
  const { blocks: _blocks, ...result } = await resolveContext({
    nestId: c.req.param("nestId")!,
    userId: c.get("userId"),
    baseUrl: requestBaseUrl(c.req.url),
    body,
    client: readClient(c),
  });
  return c.json(result);
});

// POST /nests/:nestId/query
// POST /nests/:nestId/table-query — deterministic fact lookup against a
// TABLE node (body = CSV with directive-annotated headers). The point:
// an agent with a 1,000-row table fetches the exact rows it needs instead
// of dragging the whole table into context, and the same query against the
// same version always returns the same rows.
//
//   { "table": "[[Price List]]" | "nodes/price-list",
//     "query": "where region = \"EU\" and price > 100 select sku, price limit 5" }
queryRoutes.post("/table-query", async (c) => {
  const nestId = c.req.param("nestId")!;
  const body = await c.req.json<{
    table?: string;
    query?: string;
    include_drafts?: boolean;
  }>();
  const ref = typeof body.table === "string" ? body.table.trim() : "";
  if (!ref) throw new ValidationError("table is required — [[Title]] or node id");
  // Gated like GET /nodes/:id: canReadNode, and a public/org reader gets the
  // approved version's rows, never the working copy's.
  const userId = c.get("userId");
  const result = await queryTableNode(
    nestId,
    ref,
    typeof body.query === "string" ? body.query : "",
    body.include_drafts === true,
    {
      userId,
      userEmail: await resolveCallerEmail(userId),
      approvedOnly: await isPublicReader(nestId, userId),
    },
  );
  // Admin activity log: the table the rows came from, at the version queried.
  const tableUser = c.get("userId");
  recordNodeAccess({
    nestId,
    nodeIds: [result.table],
    action: "retrieve",
    surface: "api",
    userId: tableUser,
    userEmail: await resolveCallerEmail(tableUser),
    client: readClient(c),
    ...(result.version ? { versions: { [result.table]: result.version } } : {}),
    detail: "table-query",
  });
  return c.json(result);
});

queryRoutes.post("/query", async (c) => {
  const body = await c.req.json<{ query?: string; hops?: number }>();
  if (!body.query) {
    throw new ValidationError("query is required");
  }

  const nestId = c.req.param("nestId")!;
  const { query: queryEngine } = await engineCache.get(nestId);
  const result = await queryEngine.query(body.query, {
    hops: body.hops ?? 2,
  });

  const userId = c.get("userId");
  const userEmail = await resolveCallerEmail(userId);
  const accessible = await filterAccessible(nestId, userId, userEmail, result.documents);
  recordNodeAccess({
    nestId,
    nodeIds: accessible.map((n) => n.id),
    action: "retrieve",
    surface: "api",
    userId,
    userEmail,
    client: readClient(c),
    versions: liveVersions(accessible),
    // The engine walks the graph but reports no per-document hop, so only
    // order and size are known (po-1252).
    sizes: bodySizes(accessible),
    detail: "query",
  });

  return c.json({
    query: body.query,
    count: accessible.length,
    nodes: accessible.map((n) => ({
      id: n.id,
      title: n.frontmatter.title,
      type: n.frontmatter.type || "document",
      tags: n.frontmatter.tags || [],
      snippet: (n.body || "").slice(0, 200).replace(/\n/g, " "),
    })),
  });
});

// GET /nests/:nestId/search?q=
queryRoutes.get("/search", async (c) => {
  const q = c.req.query("q");
  if (!q) {
    throw new ValidationError("q query parameter is required");
  }

  const nestId = c.req.param("nestId")!;
  const { storage } = await engineCache.get(nestId);
  const matches = matchDocuments(await discoverForSearch(storage), q).filter(
    (n) => !isDerivedAnnotationsNode(n.id),
  );

  const userId = c.get("userId");
  const userEmail = await resolveCallerEmail(userId);
  let accessible = await filterAccessible(nestId, userId, userEmail, matches);

  // Public readers (anonymous, or a headless access key) may only ever see the
  // APPROVED body. The match and the snippet above ran on the on-disk working
  // copy, which can hold an unapproved draft edit — so swap in the approved
  // body and re-match on it: no draft text in a snippet, and a hit that only
  // matched draft text doesn't reveal that it did (CU-wdqcq0538g).
  // The same for a pending Surfaces edit seen by a caller below write
  // (security round 2, M1d): its working copy is a chat-derived draft.
  // So is a draft withheld from a view-only member (po-1568).
  const surfaceEdits = await approvedOnlyIdsFor(nestId, userId);
  if ((await isPublicReader(nestId, userId)) || accessible.some((n) => isHidden(surfaceEdits, n.id))) {
    const approved = await Promise.all(
      accessible.map(async (n) => ({
        ...n,
        body: await resolveReadableBody(nestId, n.id, userId, n.body || ""),
      })),
    );
    accessible = matchDocuments(approved, q);
  }
  recordNodeAccess({
    nestId,
    nodeIds: accessible.map((n) => n.id),
    action: "retrieve",
    surface: "api",
    userId,
    userEmail,
    client: readClient(c),
    versions: liveVersions(accessible),
    hops: directHits(accessible.map((n) => n.id)),
    sizes: bodySizes(accessible),
    detail: "search",
  });

  // Channel messages that match (PO-1196): the same matcher over the
  // channels a member can read; the key is absent while channels are off
  // and [] for a non-member. The document hits are untouched.
  const messages = await messageHitsForDocumentSearch({ userId, userEmail }, new Map([[nestId, nestId]]), q, 20);
  return c.json({
    query: q,
    count: accessible.length,
    nodes: accessible.map((n) => toSearchHit(n, q)),
    ...(messages ? { messages } : {}),
  });
});

// GET /nests/:nestId/overview
queryRoutes.get("/overview", async (c) => {
  // Caller-gated, like MCP context_overview: this used to list every node's
  // title, tags and a body excerpt straight off disk, so a public reader could
  // read a governed nest's unapproved drafts here. listNodesForCaller applies
  // filterAccessible and serves public readers the approved body. It also
  // keeps the derived annotation projections out, as this route always did.
  const documents = (
    await listNodesForCaller(c.req.param("nestId")!, c.get("userId"), {
      withContent: true,
    })
  ).filter((d) => !isDerivedAnnotationsNode(d.id));

  const types: Record<string, number> = {};
  const tags: Record<string, number> = {};

  for (const node of documents) {
    const t = node.type || "document";
    types[t] = (types[t] || 0) + 1;
    for (const tag of node.tags || []) {
      tags[tag] = (tags[tag] || 0) + 1;
    }
  }

  return c.json({
    total: documents.length,
    types,
    tags,
    nodes: documents.map((n) => ({
      id: n.id,
      title: n.title,
      type: n.type || "document",
      tags: n.tags || [],
      snippet: (n.content || "").slice(0, 120).replace(/\n/g, " "),
    })),
  });
});

// GET /nests/:nestId/census
//
// Everything that describes the WHOLE nest — folder tree, counts, tags,
// types, authors — for a client that lists one folder level at a time and
// would otherwise have no way to show nest-wide filters or totals. Separate
// from the listing so expanding a folder does not recompute it.
queryRoutes.get("/census", async (c) => {
  const census = await nestCensus(c.req.param("nestId")!, c.get("userId"));
  return c.json({ census });
});

// GET /nests/:nestId/folders?folder=&recursive=0
//
// The nest's folder tree on its own, for callers that need the SHAPE of the
// vault (a navigable tree, a folder picker) and none of its content. Reads
// directory entries only — no document is opened, so this stays cheap on a
// vault where listing the documents would not be. A caller who cannot read
// the whole nest gets the tree of what they CAN read (see listNestFolders).
queryRoutes.get("/folders", async (c) => {
  const q = c.req.query();
  const userId = c.get("userId");
  const folders = await listNestFolders(c.req.param("nestId")!, {
    ...(q.folder !== undefined ? { folder: q.folder } : {}),
    ...(q.recursive === "0" || q.recursive === "false" ? { recursive: false } : {}),
    caller: { userId, userEmail: await resolveCallerEmail(userId) },
  });
  return c.json({ folders });
});

// POST /nests/:nestId/folders  { "folder": "gtm/deals" }
//
// Create a folder with nothing in it. Folders are path-derived, so this
// records the path instead of seeding a placeholder document that would then
// count as real content everywhere (CU-wdqcpzzzut). Write tier, like any
// other POST under a nest.
queryRoutes.post("/folders", async (c) => {
  const body = await c.req
    .json<{ folder?: string }>()
    .catch(() => ({}) as { folder?: string });
  if (typeof body.folder !== "string" || !body.folder.trim()) {
    throw new ValidationError('folder (a string like "gtm/deals") is required');
  }
  // A seed's admin-only folders (e.g. agents/): no new subfolders by non-admins.
  const { adminFolderPathRefusal } = await import("../surfaces/admin-folders.js");
  const path = folderToSegments(body.folder).join("/");
  const adminOnly = await adminFolderPathRefusal(c.req.param("nestId")!, [path], await resolveCallerEmail(c.get("userId")));
  if (adminOnly) throw new ForbiddenError(adminOnly);
  // Creating what exists changes nothing and stays harmless to retry; `created`
  // says which it was, so no caller announces a folder that was already there.
  const existed = !!path && (await vaultFolderExists(c.req.param("nestId")!, path));
  const folder = await createEmptyFolder(c.req.param("nestId")!, body.folder);
  return c.json({ folder, created: !existed }, 201);
});

// POST /nests/:nestId/folders/move  { "folder": "projects/acme", "to": "archive/acme" }
//
// Rename or move a folder with everything in it — a rename is a move to a path
// with the same parent. Owner/admin only, like deleting one.
queryRoutes.post("/folders/move", async (c) => {
  const permission = c.get("nestPermission");
  if (permission !== "owner" && permission !== "admin") {
    throw new ForbiddenError("Only the nest owner or an admin can rename or move a folder");
  }
  const body = await c.req
    .json<{ folder?: string; to?: string }>()
    .catch(() => ({}) as { folder?: string; to?: string });
  if (typeof body.folder !== "string" || typeof body.to !== "string") {
    throw new ValidationError('folder and to (paths like "gtm/deals") are required');
  }
  const userEmail = await resolveCallerEmail(c.get("userId"));
  return c.json(await moveFolder(c.req.param("nestId")!, body.folder, body.to, userEmail));
});

// POST /nests/:nestId/reindex
//
// Force-rebuild the nest's document index from disk.
//
// The index heals itself: anything that leaves it possibly out of step with
// the vault — an out-of-band edit, an import, a write we could not mirror —
// marks the nest stale, and the next read rebuilds before answering. This is
// the manual lever for when an operator wants that to happen NOW, or suspects
// the mirror is wrong for a reason nothing flagged.
//
// Write tier: a rebuild crawls the whole vault, so it is not something a
// read-only caller should be able to trigger at will.
queryRoutes.post("/reindex", async (c) => {
  if (permissionLevel(c.get("nestPermission")) < permissionLevel("write")) {
    throw new ForbiddenError("Reindexing a nest requires write access");
  }
  const indexed = await rebuildNodeIndex(c.req.param("nestId")!);
  return c.json({ indexed });
});

// GET /nests/:nestId/comment-counts
// Per-node annotation (comment) counts for the whole nest, so the UI can sort
// document lists by "most comments" in one call instead of N per-node fetches.
// Keyed by node id, so it is narrowed to the documents the caller can read: an
// unreadable draft's id — and the fact someone is discussing it — must not
// reach a caller who would be refused opening it.
queryRoutes.get("/comment-counts", async (c) => {
  const nestId = c.req.param("nestId")!;
  const userId = c.get("userId");
  const userEmail = await resolveCallerEmail(userId);
  const counts = await countThreadsByNode(nestId);
  // A member who reads every document still is not told of a DM or a private
  // channel they are not in (PO-1636).
  const whole = await wholeNestRead(nestId, userId, userEmail);
  if (whole && whole.hiddenChat.size === 0) return c.json({ counts });
  const readable = whole
    ? null
    : new Set(
        (
          await filterAccessible(
            nestId,
            userId,
            userEmail,
            Object.keys(counts).map((id) => ({ id })),
          )
        ).map((n) => n.id),
      );
  return c.json({
    counts: Object.fromEntries(
      Object.entries(counts).filter(([id]) => (readable ? readable.has(id) : !whole!.hiddenChat.has(id))),
    ),
  });
});

// GET /nests/:nestId/context
queryRoutes.get("/context", async (c) => {
  const { storage } = await engineCache.get(c.req.param("nestId")!);
  const content = await storage.readContextMd();
  return c.json({ content: content || "" });
});

// GET /nests/:nestId/export?format=markdown[&selector=]
// LLM-pointed plain-text view: every accessible node serialized as
// frontmatter + body, concatenated with `---` separators. Optional
// `selector` narrows the set via the engine selector grammar. Reuses the
// same permission gate as /context (filterAccessible).
queryRoutes.get("/export", async (c) => {
  const nestId = c.req.param("nestId")!;

  // Portability bundle (?format=bundle): the nest's documents as a .zip that
  // the existing folder importer (POST /nests/import) ingests. Any reader may
  // export, but only what they can read: a caller without whole-nest read
  // (public/org reader, scoped steward, share grantee) gets the
  // filterAccessible set and no version history.
  // `?includeDrafts=1` also exports unapproved drafts; default is approved only.
  if (c.req.query("format") === "bundle") {
    const draftsParam = c.req.query("includeDrafts");
    const bundleUser = c.get("userId");
    const bundleEmail = await resolveCallerEmail(bundleUser);
    // Drafts are for collaborators. A caller who reaches the nest only through
    // org/public visibility gets the approved bundle whatever they ask for
    // (CU-wdqcq0538j).
    // A view-only member does not get them either (po-1568).
    const includeDrafts =
      (draftsParam === "1" || draftsParam === "true") &&
      !(await readsApprovedOnly(nestId, bundleUser));
    // Below write, pending Surfaces drafts (chat-derived) never leave in a
    // bundle: new ones are dropped by filterAccessible, and a pending edit
    // ships its approved body (security round 2, M1a).
    const seesDrafts = await seesSurfaceDrafts(nestId, bundleUser);
    // A member who reads every document keeps the whole bundle and its
    // history, less the DMs and private channels they are not in (PO-1636).
    const whole = await wholeNestRead(nestId, bundleUser, bundleEmail);
    const narrow =
      whole && seesDrafts
        ? undefined
        : async (docs: ContextNode[]) => {
            const ok = await filterAccessible(nestId, bundleUser, bundleEmail, docs);
            if (seesDrafts) return ok;
            const edits = await approvedOnlyIdsFor(nestId, bundleUser);
            return Promise.all(ok.map(async (d) => (isHidden(edits, d.id) ? { ...d, body: await approvedReadableBody(nestId, d.id) } : d)));
          };
    const zip = await exportNestBundle(nestId, includeDrafts, narrow, whole?.hiddenChat);
    recordNodeAccess({
      nestId,
      wholeNest: !narrow,
      action: "export",
      surface: "api",
      userId: bundleUser,
      userEmail: bundleEmail,
      client: readClient(c),
      detail: includeDrafts ? "bundle export (incl. drafts)" : "bundle export",
    });
    const filename = `nest-${nestId}.zip`;
    return c.body(zip, 200, {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${filename}"`,
      // The checkpoint chain lists every document id, so it stays behind for a
      // caller who may not read them all; the importer starts a new chain.
      ...(narrow || whole?.hiddenChat.size ? { "X-Bundle-Checkpoints": "omitted" } : {}),
    });
  }

  if (!isMarkdownFormat(c)) {
    throw new ValidationError("format=markdown or format=bundle is required");
  }

  const { storage, query: queryEngine } = await engineCache.get(nestId);
  const selector = c.req.query("selector")?.trim() || null;

  let documents: ContextNode[];
  if (selector) {
    const result = await queryEngine.query(selector, { hops: 2, full: true });
    documents = result.documents;
  } else {
    documents = await storage.discoverDocuments();
  }

  const userId = c.get("userId");
  const userEmail = await resolveCallerEmail(userId);
  // A pending Surfaces edit ships its approved body to callers below write
  // (judge round 1: ctx export/pull paths).
  const accessible = await swapSurfaceEditBodies(nestId, userId, await filterAccessible(nestId, userId, userEmail, documents));

  // Export is APPROVED-ONLY for every caller — drafts never export. On a
  // governed nest, nodes with no approved version are dropped; the body is the
  // approved version's bytes. On an ungoverned nest the working copy is the
  // published state.
  const governed = await isStewardshipEnabled(nestId);
  const resolved = await Promise.all(
    accessible.map(async (n) => {
      const body = await resolveExportBody(nestId, n.id, n.body || "");
      if (body == null) return null;
      return {
        id: n.id,
        title: n.frontmatter.title,
        tags: (n.frontmatter.tags || []) as string[],
        status: governed ? "published" : n.frontmatter.status,
        body,
      };
    }),
  );
  const fields = resolved.filter(
    (f): f is NonNullable<typeof f> => f != null,
  );

  // Optional token budget — full set by default; an agent can cap a fetch
  // with ?max_tokens= (same estimator and fill rule as POST /context: a
  // document that doesn't fit is skipped, not the end of the list).
  const maxParam = parseInt(c.req.query("max_tokens") ?? "", 10);
  const maxTokens = Number.isFinite(maxParam) && maxParam > 0 ? maxParam : null;
  let included = fields;
  if (maxTokens) {
    const kept: typeof fields = [];
    let tokens = 0;
    for (const f of fields) {
      const t = approxTokens(nodeToMarkdown(f));
      if (tokens + t > maxTokens) continue;
      kept.push(f);
      tokens += t;
    }
    included = kept.length > 0 ? kept : fields.slice(0, 1);
  }

  trackEvent("nest.export", {
    nestId,
    count: included.length,
    selector,
    truncated_by_budget: fields.length - included.length,
  });
  // Admin activity log: an unfiltered export is one nest-wide row; a selector
  // or budgeted export records the documents that actually left.
  const whole = !selector && included.length === fields.length;
  recordNodeAccess({
    nestId,
    ...(whole ? { wholeNest: true } : { nodeIds: included.map((f) => f.id) }),
    action: "export",
    surface: "api",
    userId,
    userEmail,
    client: readClient(c),
    detail: `markdown export (${included.length} documents${selector ? ", selector" : ""})`,
  });

  return c.body(nodesToMarkdown(included), 200, {
    "Content-Type": "text/markdown; charset=utf-8",
  });
});
