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
 * The REST route (GET /nests/:id/stream) and the MCP tool
 * (`context_nest_stream`) both answer from here.
 */
import { getDb } from "../db/client.js";
import { config } from "../config.js";
import { ANON_USER_ID } from "../shared/constants.js";
import { isPublicReader } from "../shared/access.js";
import { personaNames } from "../metacognition/managed.js";
import { isAgentPrincipalEmail } from "../agents/principals.js";
import { filterAccessible } from "./access-guard.js";
import * as reviews from "./review-service.js";
import { canUserApproveMany } from "./stewardship-service.js";
import * as externalEdits from "./external-edit-service.js";
import { readStreamVersion, streamForCaller } from "./stream-read.js";
import { getApprovedVersion } from "./version-service.js";
import type { StreamItem } from "./stream-service.js";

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
const PENDING_LIMIT = 50;
const DECIDED_LIMIT = 20;
const ACTIVITY_LIMIT = 30;
/** A version written this close to a verdict on its document is that verdict's. */
const VERDICT_WINDOW_MS = 60_000;

export interface DecisionChange {
  op: "+" | "-";
  text: string;
}

export interface DecisionItem {
  /** `review:<request id>` or `edit:<suggestion id>`. */
  id: string;
  kind: "review" | "external_edit";
  document_id: string;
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
  /** The first changed lines (pending items only). */
  changes: DecisionChange[];
  /** Changed lines beyond `changes`. */
  more_changes: number;
  /** Pending only: may this viewer publish/accept or reject it. */
  can_decide: boolean;
  decided: null | {
    status: "approved" | "rejected";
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
}

export interface NestDecisions {
  filter: DecisionFilter;
  /** Pending items this viewer may decide: the Stream badge (EX-9, EX-11). */
  needs_decision: number;
  pending: DecisionItem[];
  decided: DecisionItem[];
  activity: ActivityItem[];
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
}): Promise<NestDecisions> {
  const countOnly = !!opts.countOnly;
  const { nestId, userId } = opts;
  const email = opts.userEmail.toLowerCase();
  const filter = opts.filter ?? "everything";
  const openLocal = config.AUTH_MODE === "open" && userId === ANON_USER_ID;
  const publicOnly = !openLocal && (await isPublicReader(nestId, userId));

  // Keep only what names a document this viewer may read (EX-12).
  const readable = async <T>(
    items: T[],
    docOf: (t: T) => string
  ): Promise<T[]> => {
    if (openLocal || items.length === 0) return items;
    const kept = await filterAccessible(
      nestId,
      userId,
      email,
      items.map((item, k) => ({ id: docOf(item), k }))
    );
    return kept.map((r) => items[r.k]);
  };

  // ── Drafts in review ──
  const ownOnly = publicOnly ? { requestedByEmail: email } : {};
  const pendingReviews = await readable(
    (
      await reviews.getReviewQueue({
        nestId,
        status: "pending",
        ...ownOnly,
        limit: PENDING_LIMIT,
      })
    ).requests,
    (r) => r.nodeId
  );
  const decidedReviews = countOnly
    ? []
    : await readable(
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
  const reviewVerdicts = await canUserApproveMany(
    nestId,
    pendingReviews.map((r) => r.nodeId),
    email
  );

  // ── Edits made outside the app: unreviewed text, never for a visibility-only reader ──
  const pendingEdits = publicOnly
    ? []
    : await readable(
        (
          await externalEdits.listNestExternalEdits(nestId)
        ).slice(0, PENDING_LIMIT),
        (e) => e.document_id
      );
  const decidedEdits =
    publicOnly || countOnly
      ? []
      : await readable(
          await externalEdits.listNestExternalEditVerdicts(
            nestId,
            DECIDED_LIMIT
          ),
          (v) => v.document_id
        );
  const editVerdicts = new Map<string, boolean>();
  for (const id of new Set(pendingEdits.map((e) => e.document_id))) {
    editVerdicts.set(
      id,
      openLocal ||
        (
          await externalEdits.canDecideExternalEdit(
            nestId,
            id,
            email,
            "approve"
          )
        ).allowed
    );
  }

  // ── The nest's document stream (flag-independent: Stream is part of the nest) ──
  const stream = countOnly
    ? null
    : await streamForCaller({
        userId,
        userEmail: email,
        onlyNest: nestId,
        limit: ACTIVITY_LIMIT,
        facets: false,
        // A DM, a group conversation or a channel is a node, but not a
        // document: creating one is not something that changed in the nest.
        filters: { documentsOnly: true },
      }).catch((err) => {
        console.error(
          `[decisions] stream read failed for nest ${nestId}:`,
          err
        );
        return null;
      });

  const people = [
    ...pendingReviews.map((r) => r.requestedBy),
    ...decidedReviews.flatMap((r) => [r.requestedBy, r.resolvedBy]),
    ...pendingEdits.map((e) => e.actor),
    ...decidedEdits.map((v) => v.actor),
  ];
  const names = await personaNames(people);
  const userNames = await displayNames(people);
  const nameOf = (e: string | null | undefined) =>
    e ? names.get(e) ?? userNames.get(e.toLowerCase()) ?? null : null;
  const isAgent = (e: string | null | undefined) =>
    !!e && (names.has(e) || isAgentPrincipalEmail(e));
  const meta = await indexedMeta(nestId, [
    ...pendingReviews.map((r) => r.nodeId),
    ...decidedReviews.map((r) => r.nodeId),
    ...pendingEdits.map((e) => e.document_id),
    ...decidedEdits.map((v) => v.document_id),
  ]);
  const titleOf = (id: string, given?: string) =>
    given || meta.get(id)?.title || fallbackTitle(id);
  const typeOf = (id: string) => meta.get(id)?.type ?? "document";

  const pending: DecisionItem[] = [];
  for (const r of pendingReviews) {
    pending.push({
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
      ...clip(
        countOnly
          ? null
          : await reviewChanges(nestId, r.nodeId, r.version, titleOf(r.nodeId, r.title)).catch(() => null)
      ),
      can_decide:
        !publicOnly && (reviewVerdicts.get(r.nodeId)?.allowed ?? false),
      decided: null,
    });
  }
  for (const e of pendingEdits) {
    pending.push({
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
      ...clip(
        countOnly
          ? null
          : await externalChanges(nestId, e.document_id, e.suggestion_id)
      ),
      can_decide: editVerdicts.get(e.document_id) ?? false,
      decided: null,
    });
  }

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
        by: publicOnly ? null : r.resolvedBy ?? null,
        by_name: publicOnly ? null : nameOf(r.resolvedBy),
        at: r.resolvedAt ?? r.requestedAt,
        note: r.resolutionNote ?? null,
      },
    });
  }
  for (const v of decidedEdits) {
    decided.push({
      id: `edit:${v.suggestion_id}`,
      kind: "external_edit",
      document_id: v.document_id,
      title: titleOf(v.document_id),
      type: typeOf(v.document_id),
      at: v.at,
      by: null,
      by_name: null,
      by_agent: false,
      note: null,
      source: v.source ?? null,
      version: null,
      suggestion_id: v.suggestion_id,
      changes: [],
      more_changes: 0,
      can_decide: false,
      decided: {
        status: v.status,
        by: v.actor,
        by_name: nameOf(v.actor),
        at: v.at,
        note: v.note ?? null,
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
  const activity: ActivityItem[] = (stream?.items ?? [])
    .filter((s) => !shown.has(`${s.nodeId}@${s.version}`) && !isVerdictVersion(s))
    .map((s) => ({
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
    }));

  const external = (i: { kind?: string }) => i.kind === "external_edit";
  return {
    filter,
    needs_decision: pending.filter((p) => p.can_decide).length,
    pending: pending
      .filter((p) =>
        filter === "needs" ? p.can_decide : matches(filter, p, external(p))
      )
      .sort((x, y) => sortKey(y.at).localeCompare(sortKey(x.at))),
    decided: decided
      .filter((d) => matches(filter, d, external(d)))
      .slice(0, DECIDED_LIMIT),
    activity:
      filter === "outside"
        ? []
        : activity.filter((a) => matches(filter, a, false)),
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
