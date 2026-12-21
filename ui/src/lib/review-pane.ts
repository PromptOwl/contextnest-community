/**
 * Pure rules for the Review tab's side-by-side review pane (CU-wdqcq05mhk).
 * Framework-free so they stay unit-testable without a DOM.
 */

export type ReviewPaneTab = "preview" | "changes" | "published";

/** The review open in the pane, from `?review=<nodeId>` — a shareable link. */
export function reviewIdFromSearch(search: string): string | null {
  return new URLSearchParams(search).get("review");
}

/** The search string with `review` set, or removed when nothing is open. */
export function withReviewParam(search: string, nodeId: string | null): string {
  const p = new URLSearchParams(search);
  if (nodeId) p.set("review", nodeId);
  else p.delete("review");
  const s = p.toString();
  return s ? `?${s}` : "";
}

/** Changes first when there is a different published version to compare
 *  against; a first version has nothing to diff, so it opens on Preview. */
export function defaultReviewTab(v: {
  approvedVersion: number | null | undefined;
  pendingVersion: number | null | undefined;
}): ReviewPaneTab {
  return v.approvedVersion != null && v.approvedVersion !== v.pendingVersion
    ? "changes"
    : "preview";
}

/** After a decision, the item to open next: the one after the decided item,
 *  else the one before it, else nothing. When the decided item has already
 *  left the queue (a refetch beat us), start from the top. */
export function nextReviewNodeId(
  queue: ReadonlyArray<{ nodeId: string }>,
  decidedNodeId: string,
): string | null {
  const i = queue.findIndex((r) => r.nodeId === decidedNodeId);
  if (i === -1) return queue[0]?.nodeId ?? null;
  return queue[i + 1]?.nodeId ?? queue[i - 1]?.nodeId ?? null;
}

/** Skip: the item after this one, wrapping to the top, so a reviewer can go
 *  through the whole queue and come back to what they passed over. Nothing to
 *  skip to when this is the only item (or it is not in the queue). */
export function skipReviewNodeId(
  queue: ReadonlyArray<{ nodeId: string }>,
  currentNodeId: string,
): string | null {
  const i = queue.findIndex((r) => r.nodeId === currentNodeId);
  if (i === -1 || queue.length < 2) return null;
  return queue[(i + 1) % queue.length]!.nodeId;
}

/** The changes in the order the queue shows them, so "next" is the row the
 *  reviewer sees below. The feed views list newest first (same tie-break as
 *  the server's feed merge); the Changes chip keeps the server's order. */
export function displayedChangeOrder<T extends { id: string; requestedAt: string }>(
  queue: ReadonlyArray<T>,
  feedMode: boolean,
): T[] {
  if (!feedMode) return [...queue];
  return [...queue].sort(
    (a, b) => b.requestedAt.localeCompare(a.requestedAt) || b.id.localeCompare(a.id),
  );
}

/** Only priorities that change what a reviewer does next get a badge. */
export function showPriorityBadge(priority: string): boolean {
  return priority === "high" || priority === "urgent";
}

/** Request changes sends the work back, so the author needs to know why. */
export function requestChangesError(note: string): string | null {
  return note.trim() ? null : "Add a reason so the author knows what to change.";
}

/** The caller's steward rows on this document are only reviewer/viewer, so
 *  they approve but never author it (the editor's isReviewerOnly rule). */
export function isReviewerOnly(
  stewards: ReadonlyArray<{ email?: string; role: string }>,
  currentUser: string | null | undefined,
): boolean {
  const me = (currentUser ?? "").toLowerCase();
  const roles = stewards.filter((s) => (s.email ?? "").toLowerCase() === me).map((s) => s.role);
  return roles.length > 0 && !roles.some((r) => r === "editor" || r === "admin");
}

/** Why the pane is read-only for this caller, or null when they can decide.
 *  `canReview` is server-computed; an older server that omits it only lists
 *  reviewable items, so a missing flag means reviewable. */
export function readOnlyReason(
  request: { canReview?: boolean; requestedBy: string },
  currentUser: string | null | undefined,
): string | null {
  if (request.canReview !== false) return null;
  if (currentUser && request.requestedBy.toLowerCase() === currentUser.toLowerCase()) {
    return "You submitted this change, so someone else has to review it (separation of duties).";
  }
  return "This change is outside your steward scope, so you can read it but not publish it.";
}

/**
 * What a change under review is compared with (PO-1678):
 * - `changes`: a different published version — the approved one, else the
 *   newest published version below the one under review. The fallback covers
 *   a document auto-published under prime-only review (no approval row, live
 *   all the same) and a version that is itself the approved one (a task edit
 *   goes live and is then sent for review; a published document re-submitted).
 * - `republished`: the version under review is the published one and nothing
 *   published sits below it. Nothing to compare, and it is not a new document.
 * - `new`: nothing is published yet.
 */
export type ReviewComparison =
  | { kind: "changes"; baseline: number }
  | { kind: "republished"; version: number }
  | { kind: "new" };

export function reviewComparison(v: {
  approvedVersion: number | null | undefined;
  pendingVersion: number | null | undefined;
  versions: ReadonlyArray<{ version: number; status?: string | null }>;
}): ReviewComparison {
  if (v.approvedVersion != null && v.approvedVersion !== v.pendingVersion) {
    return { kind: "changes", baseline: v.approvedVersion };
  }
  const published = v.versions.filter((x) => x.status === "published").map((x) => x.version);
  const below = published.filter((n) => v.pendingVersion == null || n < v.pendingVersion);
  if (below.length) return { kind: "changes", baseline: Math.max(...below) };
  if (v.pendingVersion != null && (v.approvedVersion === v.pendingVersion || published.includes(v.pendingVersion))) {
    return { kind: "republished", version: v.pendingVersion };
  }
  return { kind: "new" };
}

/** The reviewable properties of one version (GET …/versions/:v `properties`). */
export type ReviewProperties = {
  title?: string | null;
  type?: string | null;
  tags?: string[] | null;
  description?: string | null;
  fields?: Record<string, unknown> | null;
  /** Every other reviewable frontmatter key (priority, assignee, schedule,
   *  always_include, …), so no change reads as "unchanged". */
  other?: Record<string, unknown> | null;
};

export type PropertyChange =
  | { key: string; label: string; before: string; after: string }
  | { key: "tags"; label: "Tags"; added: string[]; removed: string[] };

const show = (v: unknown): string =>
  v == null || v === "" ? "" : typeof v === "string" ? v : JSON.stringify(v);

/** "always_include" → "Always include". */
const labelOf = (key: string): string => {
  const words = key.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** What changed in the properties, in reading order: title, type, tags,
 *  description, each custom field by key, then every other frontmatter key.
 *  Tag order is not a change. */
export function propertyChanges(before: ReviewProperties, after: ReviewProperties): PropertyChange[] {
  const out: PropertyChange[] = [];
  const scalar = (key: string, label: string, a: unknown, b: unknown) => {
    if (show(a) !== show(b)) out.push({ key, label, before: show(a), after: show(b) });
  };
  scalar("title", "Title", before.title, after.title);
  scalar("type", "Type", before.type, after.type);
  const was = new Set(before.tags ?? []);
  const now = new Set(after.tags ?? []);
  const added = [...now].filter((t) => !was.has(t));
  const removed = [...was].filter((t) => !now.has(t));
  if (added.length || removed.length) out.push({ key: "tags", label: "Tags", added, removed });
  scalar("description", "Description", before.description, after.description);
  const keys = [...new Set([...Object.keys(before.fields ?? {}), ...Object.keys(after.fields ?? {})])].sort();
  for (const k of keys) scalar(`field:${k}`, k, before.fields?.[k], after.fields?.[k]);
  const others = [...new Set([...Object.keys(before.other ?? {}), ...Object.keys(after.other ?? {})])].sort();
  for (const k of others) scalar(`other:${k}`, labelOf(k), before.other?.[k], after.other?.[k]);
  return out;
}

/** The "What changed" line with the property changes folded in: a tags-only
 *  change must not read "No differences from the published version". */
export function withPropertySummary(body: { text: string; unchanged: boolean }, props: PropertyChange[]): string {
  if (!props.length) return body.text;
  const labels = props.map((p) => p.label).join(", ");
  return body.unchanged ? `Properties only: ${labels}. The text is unchanged.` : `${body.text} Properties: ${labels}.`;
}

/**
 * po-1859: the version the reviewer was shown first is the one Publish sends.
 * A newer one (the author saved while the pane sat in a background tab) is
 * `changedTo`, and Publish waits until the reviewer has opened it.
 */
export function reviewedVersion(
  pinned: number | undefined,
  live: number | undefined,
  requested: number,
): { publish: number; changedTo: number | null } {
  if (pinned === undefined) return { publish: live ?? requested, changedTo: null };
  return { publish: pinned, changedTo: live !== undefined && live !== pinned ? live : null };
}

/** My Work's open change, in its URL as `?review=<nestId>:<nodeId>` (PO-1825),
 *  so it can be linked and reached with Back. A nest id holds no colon. */
export type MyWorkReview = { nestId: string; nodeId: string };

export function myWorkReviewParam(r: MyWorkReview): string {
  return `${r.nestId}:${r.nodeId}`;
}

export function myWorkReviewFromSearch(search: string): MyWorkReview | null {
  const v = reviewIdFromSearch(search) ?? "";
  const i = v.indexOf(":");
  return i > 0 && i < v.length - 1 ? { nestId: v.slice(0, i), nodeId: v.slice(i + 1) } : null;
}

export const sameMyWorkReview = (a: MyWorkReview | null | undefined, b: MyWorkReview | null | undefined): boolean =>
  (a?.nestId ?? "") === (b?.nestId ?? "") && (a?.nodeId ?? "") === (b?.nodeId ?? "");
