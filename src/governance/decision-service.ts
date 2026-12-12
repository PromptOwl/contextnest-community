/**
 * A nest's Stream (PO-1629, One nest shape story 2): one list that holds what
 * the nest's Activity, Review queue and External edits tabs used to show.
 *
 *   - pending: drafts in review and edits made outside the app, each with a
 *     few changed lines and whether this viewer may decide it;
 *   - decided: the latest verdicts on both, with who decided;
 *   - activity: the nest's document stream (the same read GET /me/stream
 *     serves, scoped to this nest, documents only: no DM, conversation or
 *     channel), so Stream shows everything that changed.
 *
 * Nothing new is decided here: Publish / Reject and Accept / Reject go to the
 * existing endpoints. This is a read over existing services:
 * getReviewQueue + canUserApproveMany (the review queue's verdict),
 * listNestExternalEdits + canDecideExternalEdit (the external-edit gate),
 * streamForCaller (the document stream) and filterAccessible (the read rule).
 *
 * Access (EX-11, EX-12): every item names a document, and an item survives
 * only when the viewer may read that document, so nothing about an unreadable
 * document reaches a list or a count. Someone who reads the nest only through
 * its visibility sees their own review requests and nothing of external edits
 * (unreviewed text), as on the review queue and the external-edits list.
 * `needs_decision` counts only pending items the viewer may decide.
 *
 * What waits on a person in a nest has ONE answer, `waitingOn`: drafts they
 * may publish, outside edits they may accept, and the deletion and access
 * requests they may decide. The Stream badge, the Needs your decision filter,
 * the Home rail (My Work's `decisions` section) and MCP all read it, so the
 * number is the same everywhere.
 *
 * The REST route (GET /nests/:id/stream) and the MCP tool
 * (`context_nest_stream`) both answer from here.
 */
import { getDb } from "../db/client.js";
import { config } from "../config.js";
import { ANON_USER_ID } from "../shared/constants.js";
import { isPublicReader } from "../shared/access.js";
import { personaNames } from "../metacognition/managed.js";
import { isAgentPrincipalEmail } from "../agents/principals.js";
import { ValidationError } from "../shared/errors.js";
import { filterAccessible, readableAccessRequests, readableDeletionRequests } from "./access-guard.js";
import * as reviews from "./review-service.js";
import { canUserApproveMany, resolveUserRoles } from "./stewardship-service.js";
import { canDecideAccessRequests, listAccessRequests } from "./access-request-service.js";
import * as externalEdits from "./external-edit-service.js";
import { readStreamVersion, streamForCaller } from "./stream-read.js";
import { getApprovedVersion } from "./version-service.js";
import type { StreamFilters, StreamItem } from "./stream-service.js";

export const DECISION_FILTERS = [
  "needs",
  "everything",
  "documents",
  "apps",
  "agents",
  "outside",
  "people",
] as const;
export type DecisionFilter = (typeof DECISION_FILTERS)[number];

/** Node types that count as "Apps and tables" rather than documents. */
const APP_TYPES = new Set([
  "artifact",
  "app",
  "table",
  "board",
  "view",
  "dashboard",
  "workflow",
]);
/** Changed lines carried per pending item. */
const CHANGE_LINES = 6;
/** Above this many lines on either side, no line diff is computed. */
const DIFF_MAX_LINES = 600;
/** Reviews read-checked per call, like context_review_queue's window: the
 *  count and the pages run over the readable rows inside it. */
const PENDING_SCAN = 200;
export const PENDING_PAGE = 50;
export const ACTIVITY_PAGE = 30;
const PAGE_MAX = 100;
const MAX_OFFSET = 10_000;
const DECIDED_LIMIT = 20;
/** Stream pages read at most to fill one page of changes (rows already shown
 *  as a pending or decided item are skipped). */
const ACTIVITY_READS = 4;
/** A version written this close to a verdict on its document is that verdict's. */
const VERDICT_WINDOW_MS = 60_000;

export interface DecisionChange {
  op: "+" | "-";
  text: string;
}

export type DecisionKind = "review" | "external_edit" | "deletion" | "access";

export interface DecisionItem {
  /** `review:<request id>`, `edit:<suggestion id>`, `deletion:<request id>` or `access:<request id>`. */
  id: string;
  kind: DecisionKind;
  /** The document. On a deletion or access request it is the target, which
   *  `target_type` names: a document id, a folder path or the nest id. */
  document_id: string;
  /** Deletion and access requests only: what `document_id` is. */
  target_type?: string;
  /** Deletion and access requests only: the request to resolve. */
  request_id?: string;
  /** Access requests only: the access asked for. */
  level?: "read" | "write";
  title: string;
  type: string;
  /** When it was proposed or made. */
  at: string;
  by: string | null;
  by_name: string | null;
  by_agent: boolean;
  /** The request note on a review. */
  note: string | null;
  /** Where an external edit came from (`out-of-band-edit`, a source name). */
  source: string | null;
  /** The version in review. */
  version: number | null;
  suggestion_id: string | null;
  /** The first changed lines (pending drafts and outside edits only). */
  changes: DecisionChange[];
  /** Changed lines beyond `changes`. */
  more_changes: number;
  /** Pending only: may this viewer publish/accept or reject it. */
  can_decide: boolean;
  decided: null | {
    status: "approved" | "rejected";
    /** A rejected review: sent back for changes, or declined for good. */
    kind?: "changes" | "reject";
    by: string | null;
    by_name: string | null;
    at: string;
    note: string | null;
  };
}

export interface ActivityItem {
  id: string;
  document_id: string;
  title: string;
  type: string;
  kind: StreamItem["kind"];
  status: string;
  version: number;
  at: string;
  by: string | null;
  by_name: string | null;
  by_agent: boolean;
  summary: string;
  /** On a `fields` row: what a task field change set (PO-1648). */
  fields?: StreamItem["fields"];
  /** On a `rejected` row: sent back for changes or declined for good. */
  verdict_kind?: "changes" | "reject";
}

export interface NestDecisions {
  filter: DecisionFilter;
  /** Pending items this viewer may decide: the Stream badge (EX-9, EX-11). */
  needs_decision: number;
  /** One page of what is pending under the filter, newest first. */
  pending: DecisionItem[];
  /** Everything pending under the filter; more than `pending` holds → read
   *  on with `pending_offset`. */
  pending_total: number;
  pending_offset: number;
  decided: DecisionItem[];
  /** One page of changes under the filter, newest first. */
  activity: ActivityItem[];
  /** Where the next page of changes starts (pass it as `offset`); null when
   *  there is none. Not `offset + activity.length`: changes already shown as
   *  a pending or decided item are skipped. */
  activity_next_offset: number | null;
}

/** A pending item before its diff is read: what `waitingOn` returns. */
export type WaitingItem = Omit<DecisionItem, "changes" | "more_changes">;

export interface DecisionPaging {
  /** Changes per page (default 30, at most 100; 0 for none) and how many to skip. */
  limit?: number;
  offset?: number;
  /** Pending items per page (default 50, at most 100; 0 for none) and how many to skip. */
  pendingLimit?: number;
  pendingOffset?: number;
}

/** limit / offset / pending_limit / pending_offset from a query string or MCP
 *  arguments. Absent → the default; not a whole number in range → refused. */
export function parseDecisionPaging(q: {
  limit?: unknown;
  offset?: unknown;
  pending_limit?: unknown;
  pending_offset?: unknown;
}): DecisionPaging {
  const read = (name: string, raw: unknown, min: number, max: number): number | undefined => {
    if (raw === undefined || raw === null || raw === "") return undefined;
    const n = typeof raw === "number" ? raw : Number(String(raw));
    if (!Number.isInteger(n) || n < min || n > max) {
      throw new ValidationError(`${name} must be a whole number from ${min} to ${max}`);
    }
    return n;
  };
  return {
    // 0 asks for none of that list (a client reading on in the other one).
    limit: read("limit", q.limit, 0, PAGE_MAX),
    offset: read("offset", q.offset, 0, MAX_OFFSET),
    pendingLimit: read("pending_limit", q.pending_limit, 0, PAGE_MAX),
    pendingOffset: read("pending_offset", q.pending_offset, 0, MAX_OFFSET),
  };
}

export function parseDecisionFilter(raw: unknown): DecisionFilter | null {
  return typeof raw === "string" &&
    (DECISION_FILTERS as readonly string[]).includes(raw)
    ? (raw as DecisionFilter)
    : null;
}

/** LCS line diff between two small bodies; only the changed lines. */
export function changedLines(
  before: string,
  after: string
): DecisionChange[] | null {
  const a = before.split("\n");
  const b = after.split("\n");
  if (a.length > DIFF_MAX_LINES || b.length > DIFF_MAX_LINES) return null;
  const m = a.length;
  const n = b.length;
  const dp: Uint32Array[] = Array.from(
    { length: m + 1 },
    () => new Uint32Array(n + 1)
  );
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] =
        a[i] === b[j]
          ? dp[i + 1][j + 1] + 1
          : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out: DecisionChange[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1])
      out.push({ op: "-", text: a[i++] });
    else out.push({ op: "+", text: b[j++] });
  }
  while (i < m) out.push({ op: "-", text: a[i++] });
  while (j < n) out.push({ op: "+", text: b[j++] });
  // Blank lines added or removed say nothing on their own.
  return out.filter((c) => c.text.trim() !== "");
}

/** The +/- lines of a unified patch (the engine's createPatch output). */
export function patchLines(patch: string): DecisionChange[] {
  const out: DecisionChange[] = [];
  let inHunk = false;
  for (const line of patch.split(/\r?\n/)) {
    if (line.startsWith("@@")) {
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    if (line.startsWith("+")) out.push({ op: "+", text: line.slice(1) });
    else if (line.startsWith("-")) out.push({ op: "-", text: line.slice(1) });
  }
  return out.filter((c) => c.text.trim() !== "");
}

/** Frontmatter is not what a reviewer reads: drop it from a raw body. */
function bodyOnly(raw: string): string {
  return raw.replace(/^---\n[\s\S]*?\n---\n?/, "");
}

function clip(
  changes: DecisionChange[] | null
): Pick<DecisionItem, "changes" | "more_changes"> {
  if (!changes) return { changes: [], more_changes: 0 };
  return {
    changes: changes.slice(0, CHANGE_LINES),
    more_changes: Math.max(0, changes.length - CHANGE_LINES),
  };
}

async function indexedMeta(
  nestId: string,
  ids: string[]
): Promise<Map<string, { title: string; type: string }>> {
  const out = new Map<string, { title: string; type: string }>();
  const unique = [...new Set(ids)];
  for (let k = 0; k < unique.length; k += 200) {
    const chunk = unique.slice(k, k + 200);
    const rows = (await getDb().all(
      `SELECT node_id, title, type FROM node_index WHERE nest_id = ? AND node_id IN (${chunk
        .map(() => "?")
        .join(",")})`,
      [nestId, ...chunk]
    )) as Array<{ node_id: string; title: string; type: string }>;
    for (const r of rows) out.set(r.node_id, { title: r.title, type: r.type });
  }
  return out;
}

function fallbackTitle(id: string): string {
  const leaf = id.split("/").pop() || id;
  return leaf.replace(/[-_]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

async function reviewChanges(
  nestId: string,
  nodeId: string,
  version: number,
  title?: string,
): Promise<DecisionChange[] | null> {
  const next = await readStreamVersion(nestId, nodeId, version);
  if (!next) return null;
  const approved = await getApprovedVersion(nestId, nodeId);
  const prev =
    approved && approved !== version
      ? await readStreamVersion(nestId, nodeId, approved)
      : null;
  const changes = changedLines(prev?.body ?? "", next.body);
  // A new document's first line repeats its title, which the item already shows.
  return changes && title
    ? changes.filter((c) => !(c.op === "+" && c.text.trim() === `# ${title}`))
    : changes;
}

async function externalChanges(
  nestId: string,
  nodeId: string,
  suggestionId: string
): Promise<DecisionChange[] | null> {
  const detail = await externalEdits
    .getExternalEditDetail(nestId, nodeId, suggestionId)
    .catch(() => null);
  return detail?.patch ? patchLines(bodyOnly(detail.patch)) : null;
}

/** The filter as the document stream takes it, so it is applied in SQL before
 *  the page is cut. Null: the filter shows no activity at all. */
function activityFilters(filter: DecisionFilter): StreamFilters | null {
  // A DM, a group conversation or a channel is a node, but not a document:
  // creating one is not something that changed in the nest.
  const base: StreamFilters = { documentsOnly: true };
  switch (filter) {
    case "needs":
    case "outside":
      return null;
    case "everything":
      return base;
    case "documents":
      return { ...base, typeNot: [...APP_TYPES] };
    case "apps":
      return { ...base, type: [...APP_TYPES] };
    case "agents":
      return { ...base, source: "agent" };
    case "people":
      return { ...base, source: "human" };
  }
}

function matches(
  filter: DecisionFilter,
  item: { kind?: string; type: string; by_agent: boolean },
  external: boolean
): boolean {
  switch (filter) {
    case "needs":
    case "everything":
      return true;
    case "documents":
      return !APP_TYPES.has(item.type);
    case "apps":
      return APP_TYPES.has(item.type);
    case "agents":
      return item.by_agent;
    case "people":
      return !item.by_agent;
    case "outside":
      return external;
  }
}

interface Viewer {
  nestId: string;
  userId: string;
  email: string;
  /** Open local mode: one anonymous owner, nothing to filter. */
  openLocal: boolean;
  /** Reads the nest only through its visibility. */
  publicOnly: boolean;
}

async function viewerOf(opts: { nestId: string; userId: string; userEmail: string }): Promise<Viewer> {
  const openLocal = config.AUTH_MODE === "open" && opts.userId === ANON_USER_ID;
  return {
    nestId: opts.nestId,
    userId: opts.userId,
    email: opts.userEmail.toLowerCase(),
    openLocal,
    publicOnly: !openLocal && (await isPublicReader(opts.nestId, opts.userId)),
  };
}

/** Keep only what names a document this viewer may read (EX-12). */
async function readable<T>(v: Viewer, items: T[], docOf: (t: T) => string): Promise<T[]> {
  if (v.openLocal || items.length === 0) return items;
  const kept = await filterAccessible(
    v.nestId,
    v.userId,
    v.email,
    items.map((item, k) => ({ id: docOf(item), k }))
  );
  return kept.map((r) => items[r.k]);
}

/**
 * Everything pending in the nest that this viewer may know of, newest first,
 * each with whether they may decide it:
 *
 *   - drafts in review on documents they read (their own only, for someone
 *     who reads the nest through its visibility), decidable by the approve
 *     route's own verdict (canUserApproveMany);
 *   - edits made outside the app on documents they read (never for a
 *     visibility-only reader: unreviewed text), decidable by the external-edit
 *     gate (canDecideExternalEdit);
 *   - deletion requests, only for the nest's owner and admins, who resolve
 *     them (My Work's rule), and only about what they read;
 *   - access requests filed by someone else, only for those who decide them
 *     (canDecideAccessRequests).
 *
 * A request a viewer cannot decide is not listed at all: it names who asked
 * and why. `pendingReviews` is returned for the activity de-duplication.
 */
async function pendingFor(v: Viewer): Promise<{ items: WaitingItem[]; pendingReviews: Awaited<ReturnType<typeof reviews.getReviewQueue>>["requests"] }> {
  const { nestId, userId, email, openLocal, publicOnly } = v;

  // ── Drafts in review: readable rows inside the scan window ──
  const pendingReviews = await readable(
    v,
    (
      await reviews.getReviewQueue({
        nestId,
        status: "pending",
        ...(publicOnly ? { requestedByEmail: email } : {}),
        limit: PENDING_SCAN,
      })
    ).requests,
    (r) => r.nodeId
  );
  const reviewVerdicts = await canUserApproveMany(
    nestId,
    pendingReviews.map((r) => r.nodeId),
    email
  );

  // ── Edits made outside the app ──
  const pendingEdits = publicOnly
    ? []
    : await readable(v, await externalEdits.listNestExternalEdits(nestId), (e) => e.document_id);
  const editVerdicts = new Map<string, boolean>();
  for (const id of new Set(pendingEdits.map((e) => e.document_id))) {
    editVerdicts.set(
      id,
      openLocal || (await externalEdits.canDecideExternalEdit(nestId, id, email, "approve")).allowed
    );
  }

  // ── Deletion requests: the nest's owner and admins resolve them ──
  const roles = publicOnly || openLocal ? [] : await resolveUserRoles(nestId, email);
  const decidesDeletions = openLocal || roles.includes("owner") || roles.includes("admin");
  const deletions = decidesDeletions
    ? (
        await readableDeletionRequests(
          nestId,
          userId,
          email,
          await reviews.listDeletionRequests({ nestId, status: "pending" })
        )
      ).filter((r) => r.requestedBy.toLowerCase() !== email)
    : [];

  // ── Access requests: the nest's owner, its admins and server admins decide ──
  const accessAsks =
    !publicOnly && (openLocal || (await canDecideAccessRequests(nestId, userId)))
      ? openLocal
        ? (await listAccessRequests({ nestId, status: "pending", limit: 500 })).filter((r) => r.requester_id !== userId)
        : await readableAccessRequests(
            userId,
            email,
            (await listAccessRequests({ nestId, status: "pending", limit: 500 })).filter((r) => r.requester_id !== userId),
          )
      : [];

  const people = [
    ...pendingReviews.map((r) => r.requestedBy),
    ...pendingEdits.map((e) => e.actor),
    ...deletions.map((r) => r.requestedBy),
    ...accessAsks.map((r) => r.requested_by),
  ];
  const { nameOf, isAgent } = await namesOf(people);
  const meta = await indexedMeta(nestId, [
    ...pendingReviews.map((r) => r.nodeId),
    ...pendingEdits.map((e) => e.document_id),
    ...deletions.filter((r) => r.targetType === "document").map((r) => r.nodeId),
    ...accessAsks.filter((r) => r.target_type === "node").map((r) => r.target_id),
  ]);
  const titleOf = (id: string, given?: string) => given || meta.get(id)?.title || fallbackTitle(id);
  const typeOf = (id: string) => meta.get(id)?.type ?? "document";

  const items: WaitingItem[] = [
    ...pendingReviews.map(
      (r): WaitingItem => ({
        id: `review:${r.id}`,
        kind: "review",
        document_id: r.nodeId,
        title: titleOf(r.nodeId, r.title),
        type: typeOf(r.nodeId),
        at: r.requestedAt,
        by: publicOnly ? null : r.requestedBy,
        by_name: publicOnly ? null : nameOf(r.requestedBy),
        by_agent: isAgent(r.requestedBy) || !!r.runId,
        note: r.requestNote ?? null,
        source: null,
        version: r.version,
        suggestion_id: null,
        can_decide: !publicOnly && (reviewVerdicts.get(r.nodeId)?.allowed ?? false),
        decided: null,
      })
    ),
    ...pendingEdits.map(
      (e): WaitingItem => ({
        id: `edit:${e.suggestion_id}`,
        kind: "external_edit",
        document_id: e.document_id,
        title: titleOf(e.document_id),
        type: typeOf(e.document_id),
        at: e.detected_at,
        by: e.actor ?? null,
        by_name: nameOf(e.actor),
        by_agent: isAgent(e.actor),
        note: e.note ?? null,
        source: e.source ?? null,
        version: null,
        suggestion_id: e.suggestion_id,
        can_decide: editVerdicts.get(e.document_id) ?? false,
        decided: null,
      })
    ),
    ...deletions.map(
      (r): WaitingItem => ({
        id: `deletion:${r.id}`,
        kind: "deletion",
        document_id: r.nodeId,
        target_type: r.targetType,
        request_id: r.id,
        title: r.title || titleOf(r.nodeId),
        type: r.targetType === "document" ? typeOf(r.nodeId) : r.targetType,
        at: r.createdAt,
        by: r.requestedBy,
        by_name: nameOf(r.requestedBy),
        by_agent: isAgent(r.requestedBy),
        note: r.reason || null,
        source: null,
        version: null,
        suggestion_id: null,
        can_decide: true,
        decided: null,
      })
    ),
    ...accessAsks.map(
      (r): WaitingItem => ({
        id: `access:${r.id}`,
        kind: "access",
        document_id: r.target_id,
        target_type: r.target_type,
        request_id: r.id,
        level: r.level,
        title: r.title || titleOf(r.target_id),
        type: r.target_type === "node" ? typeOf(r.target_id) : r.target_type,
        at: r.created_at,
        by: r.requested_by,
        by_name: nameOf(r.requested_by),
        by_agent: isAgent(r.requested_by) || !!r.run_id,
        note: r.note ?? null,
        source: null,
        version: null,
        suggestion_id: null,
        can_decide: true,
        decided: null,
      })
    ),
  ];
  items.sort(newestWaitingFirst);
  return { items, pendingReviews };
}

const TITLE_ORDER = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/**
 * THE order of what waits on a decision, wherever it is listed: the Stream's
 * pending list and its Needs your decision filter, the Home rail (My Work's
 * `decisions`) and MCP. Newest first, as instants (reviews carry SQL
 * timestamps, outside edits ISO ones). A request is stamped to the second,
 * so a batch submitted together shares one: inside a second the title
 * decides, descending with numbers compared as numbers, so a numbered batch
 * reads 54, 53 … 01 like the rest of the list (it read 45, 46, 47 …:
 * recording 07, 2026-12-07). The id last, so the order never depends on the
 * order the rows were read in.
 */
export function newestWaitingFirst(
  x: Pick<WaitingItem, "at" | "title" | "id">,
  y: Pick<WaitingItem, "at" | "title" | "id">,
): number {
  return (
    instant(y.at) - instant(x.at) ||
    TITLE_ORDER.compare(y.title, x.title) ||
    (x.id < y.id ? -1 : x.id > y.id ? 1 : 0)
  );
}

function instant(at: string): number {
  const t = Date.parse(sortKey(at) + (/[zZ]|[+-]\d\d:?\d\d$/.test(at) ? "" : "Z"));
  return Number.isNaN(t) ? 0 : t;
}

/**
 * What waits on this person's decision in this nest, newest first
 * (`newestWaitingFirst`). THE answer
 * to that question: the Stream badge and its Needs your decision filter
 * (nestDecisions below), the Home rail (My Work's `decisions` section) and MCP
 * (context_nest_stream, context_my_work) all read this, so they cannot
 * disagree. The caller has established that the person can read the nest.
 */
export async function waitingOn(opts: { nestId: string; userId: string; userEmail: string }): Promise<WaitingItem[]> {
  return (await pendingFor(await viewerOf(opts))).items.filter((p) => p.can_decide);
}

/** One thing waiting on a person, with the nest it is in (My Work's `decisions`). */
export type WaitingAcrossItem = WaitingItem & { nest_id: string; nest_name: string };
const WAITING_ACROSS_MAX = 100;

/** What waits across nests: the first rows, and the counts they come from. */
export interface WaitingAcross {
  /** Newest first (`newestWaitingFirst`), at most 100. */
  items: WaitingAcrossItem[];
  /** Everything that waits, however many rows `items` holds: Home's count. */
  total: number;
  /** Per nest: exactly what that nest's Stream counts as waiting. */
  byNest: Record<string, number>;
}

/**
 * What waits on this person in every nest given (the nests they can read, by
 * name): `waitingOn` per nest, so a nest's rows here are exactly what its
 * Stream counts. Only nests with something pending are read, found with one
 * query per table. The rows are capped at 100; the counts are not, so a count
 * shown anywhere is the number, never the length of a page (recording 07).
 */
export async function waitingOnAcross(opts: {
  userId: string;
  userEmail: string;
  nestName: Map<string, string>;
}): Promise<WaitingAcross> {
  const nestIds = [...opts.nestName.keys()];
  if (nestIds.length === 0 || !opts.userEmail) return { items: [], total: 0, byNest: {} };
  const marks = nestIds.map(() => "?").join(",");
  const db = getDb();
  const busy = new Set<string>();
  for (const sql of [
    `SELECT DISTINCT nest_id FROM review_requests WHERE status = 'pending' AND nest_id IN (${marks})`,
    `SELECT DISTINCT nest_id FROM node_suggestions WHERE nest_id IN (${marks})`,
    `SELECT DISTINCT nest_id FROM deletion_requests WHERE status = 'pending' AND nest_id IN (${marks})`,
    `SELECT DISTINCT nest_id FROM access_requests WHERE status = 'pending' AND nest_id IN (${marks})`,
  ]) {
    for (const r of (await db.all(sql, nestIds)) as Array<{ nest_id: string }>) busy.add(r.nest_id);
  }
  const out: WaitingAcrossItem[] = [];
  const byNest: Record<string, number> = {};
  for (const nestId of nestIds) {
    if (!busy.has(nestId)) continue;
    const items = await waitingOn({ nestId, userId: opts.userId, userEmail: opts.userEmail }).catch((err) => {
      console.error("[decisions] what waits failed", nestId, err);
      return [] as WaitingItem[];
    });
    if (items.length) byNest[nestId] = items.length;
    for (const i of items) out.push({ ...i, nest_id: nestId, nest_name: opts.nestName.get(nestId) ?? nestId });
  }
  out.sort(newestWaitingFirst);
  return { items: out.slice(0, WAITING_ACROSS_MAX), total: out.length, byNest };
}

/** Display names and agent-ness for a set of people (personas, then accounts). */
async function namesOf(people: Array<string | null | undefined>) {
  const names = await personaNames(people);
  const userNames = await displayNames(people);
  return {
    nameOf: (e: string | null | undefined) => (e ? names.get(e) ?? userNames.get(e.toLowerCase()) ?? null : null),
    isAgent: (e: string | null | undefined) => !!e && (names.has(e) || isAgentPrincipalEmail(e)),
  };
}

/**
 * The Stream of one nest for one viewer. The caller has already established
 * the viewer can read the nest (the nest routes' gate, or the MCP key's nest).
 */
export async function nestDecisions(opts: {
  nestId: string;
  userId: string;
  userEmail: string;
  filter?: DecisionFilter;
  /** Only `needs_decision` is wanted (the badge): skip diffs, verdicts and activity. */
  countOnly?: boolean;
  paging?: DecisionPaging;
}): Promise<NestDecisions> {
  const countOnly = !!opts.countOnly;
  const v = await viewerOf(opts);
  const { nestId, userId, email, publicOnly } = v;
  const filter = opts.filter ?? "everything";
  const pendingLimit = opts.paging?.pendingLimit ?? PENDING_PAGE;
  const pendingOffset = opts.paging?.pendingOffset ?? 0;
  const activityLimit = opts.paging?.limit ?? ACTIVITY_PAGE;
  const activityOffset = opts.paging?.offset ?? 0;

  const { items: allPending, pendingReviews } = await pendingFor(v);
  const needsDecision = allPending.filter((p) => p.can_decide).length;
  const external = (i: { kind?: string }) => i.kind === "external_edit";
  const pendingShown = allPending.filter((p) => (filter === "needs" ? p.can_decide : matches(filter, p, external(p))));
  if (countOnly) {
    return {
      filter,
      needs_decision: needsDecision,
      pending: [],
      pending_total: pendingShown.length,
      pending_offset: pendingOffset,
      decided: [],
      activity: [],
      activity_next_offset: null,
    };
  }

  // The changed lines are read for the page shown, not for the whole window.
  const pending: DecisionItem[] = [];
  for (const p of pendingShown.slice(pendingOffset, pendingOffset + pendingLimit)) {
    const changes =
      p.kind === "review"
        ? await reviewChanges(nestId, p.document_id, p.version!, p.title).catch(() => null)
        : p.kind === "external_edit"
          ? await externalChanges(nestId, p.document_id, p.suggestion_id!)
          : null;
    pending.push({ ...p, ...clip(changes) });
  }

  // ── The latest verdicts ──
  const ownOnly = publicOnly ? { requestedByEmail: email } : {};
  const decidedReviews = await readable(
    v,
    (
      await reviews.getReviewQueue({
        nestId,
        status: ["approved", "rejected"],
        ...ownOnly,
        limit: DECIDED_LIMIT,
      })
    ).requests,
    (r) => r.nodeId
  );
  const decidedEdits = publicOnly
    ? []
    : await readable(v, await externalEdits.listNestExternalEditVerdicts(nestId, DECIDED_LIMIT), (d) => d.document_id);

  const { nameOf, isAgent } = await namesOf([
    ...decidedReviews.flatMap((r) => [r.requestedBy, r.resolvedBy]),
    ...decidedEdits.map((d) => d.actor),
  ]);
  const meta = await indexedMeta(nestId, [
    ...decidedReviews.map((r) => r.nodeId),
    ...decidedEdits.map((d) => d.document_id),
  ]);
  const titleOf = (id: string, given?: string) => given || meta.get(id)?.title || fallbackTitle(id);
  const typeOf = (id: string) => meta.get(id)?.type ?? "document";

  const decided: DecisionItem[] = [];
  for (const r of decidedReviews) {
    decided.push({
      id: `review:${r.id}`,
      kind: "review",
      document_id: r.nodeId,
      title: titleOf(r.nodeId, r.title),
      type: typeOf(r.nodeId),
      at: r.requestedAt,
      by: publicOnly ? null : r.requestedBy,
      by_name: publicOnly ? null : nameOf(r.requestedBy),
      by_agent: isAgent(r.requestedBy) || !!r.runId,
      note: r.requestNote ?? null,
      source: null,
      version: r.version,
      suggestion_id: null,
      changes: [],
      more_changes: 0,
      can_decide: false,
      decided: {
        status: r.status === "rejected" ? "rejected" : "approved",
        ...(r.status === "rejected" ? { kind: r.resolutionKind ?? "changes" } : {}),
        by: publicOnly ? null : r.resolvedBy ?? null,
        by_name: publicOnly ? null : nameOf(r.resolvedBy),
        at: r.resolvedAt ?? r.requestedAt,
        note: r.resolutionNote ?? null,
      },
    });
  }
  for (const d of decidedEdits) {
    decided.push({
      id: `edit:${d.suggestion_id}`,
      kind: "external_edit",
      document_id: d.document_id,
      title: titleOf(d.document_id),
      type: typeOf(d.document_id),
      at: d.at,
      by: null,
      by_name: null,
      by_agent: false,
      note: null,
      source: d.source ?? null,
      version: null,
      suggestion_id: d.suggestion_id,
      changes: [],
      more_changes: 0,
      can_decide: false,
      decided: {
        status: d.status,
        by: d.actor,
        by_name: nameOf(d.actor),
        at: d.at,
        note: d.note ?? null,
      },
    });
  }
  decided.sort((x, y) =>
    sortKey(y.decided!.at).localeCompare(sortKey(x.decided!.at))
  );

  // The versions already shown as a pending or decided review are not repeated as activity.
  // The version a verdict wrote (publishing a draft, accepting an outside
  // edit) is the decided item itself: not repeated as "published".
  const verdictAt = new Map<string, number[]>();
  for (const d of decided) {
    if (d.decided?.status !== "approved") continue;
    const at = Date.parse(sortKey(d.decided.at) + (/[zZ]|[+-]\d\d:?\d\d$/.test(d.decided.at) ? "" : "Z"));
    if (!Number.isNaN(at)) verdictAt.set(d.document_id, [...(verdictAt.get(d.document_id) ?? []), at]);
  }
  const isVerdictVersion = (s: StreamItem): boolean => {
    if (s.kind !== "published" && s.kind !== "approved") return false;
    const at = Date.parse(sortKey(s.at) + (/[zZ]|[+-]\d\d:?\d\d$/.test(s.at) ? "" : "Z"));
    return (verdictAt.get(s.nodeId) ?? []).some((t) => Math.abs(t - at) <= VERDICT_WINDOW_MS);
  };
  const shown = new Set(
    [...pendingReviews, ...decidedReviews].map(
      (r) => `${r.nodeId}@${r.version}`
    )
  );
  const repeated = (s: StreamItem) => shown.has(`${s.nodeId}@${s.version}`) || isVerdictVersion(s);

  // ── The nest's document stream (flag-independent: Stream is part of the
  //    nest). The filter and the offset go to SQL, so a filter never runs
  //    over an already-cut page. Rows repeated above are skipped, and the
  //    page is topped up; `nextOffset` is where the following page starts. ──
  const streamFilters = activityFilters(filter);
  const activity: ActivityItem[] = [];
  let nextOffset: number | null = null;
  let cursor = activityOffset;
  for (let read = 0; streamFilters && activityLimit > 0 && read < ACTIVITY_READS; read++) {
    const page = await streamForCaller({
      userId,
      userEmail: email,
      onlyNest: nestId,
      limit: activityLimit,
      offset: cursor,
      facets: false,
      filters: streamFilters,
    }).catch((err) => {
      console.error(`[decisions] stream read failed for nest ${nestId}:`, err);
      return null;
    });
    if (!page || page.items.length === 0) break;
    for (const s of page.items) {
      cursor++;
      if (repeated(s)) continue;
      activity.push({
        id: s.id,
        document_id: s.nodeId,
        title: s.title,
        type: s.type,
        kind: s.kind,
        status: s.status,
        version: s.version,
        at: s.at,
        by: s.author,
        by_name: s.authorName,
        by_agent: !!s.client?.agent || isAgent(s.author),
        summary: s.summary,
        ...(s.kind === "fields" ? { fields: s.fields ?? [] } : {}),
        ...(s.kind === "rejected" && s.rejection ? { verdict_kind: s.rejection.kind } : {}),
      });
      if (activity.length === activityLimit) break;
    }
    nextOffset = cursor < page.total ? cursor : null;
    if (activity.length === activityLimit || nextOffset === null) break;
  }

  return {
    filter,
    needs_decision: needsDecision,
    pending,
    pending_total: pendingShown.length,
    pending_offset: pendingOffset,
    decided: decided.filter((d) => matches(filter, d, external(d))).slice(0, DECIDED_LIMIT),
    activity,
    activity_next_offset: nextOffset,
  };
}

/** SQLite "YYYY-MM-DD HH:MM:SS" and ISO strings sort together. */
function sortKey(at: string): string {
  return at.replace(" ", "T");
}

async function displayNames(
  emails: Array<string | null | undefined>
): Promise<Map<string, string>> {
  const list = [
    ...new Set(
      emails.filter((e): e is string => !!e).map((e) => e.toLowerCase())
    ),
  ];
  const out = new Map<string, string>();
  if (list.length === 0) return out;
  const rows = (await getDb().all(
    `SELECT email, name FROM users WHERE lower(email) IN (${list
      .map(() => "?")
      .join(",")})`,
    list
  )) as Array<{ email: string; name: string | null }>;
  for (const r of rows) if (r.name) out.set(r.email.toLowerCase(), r.name);
  return out;
}
