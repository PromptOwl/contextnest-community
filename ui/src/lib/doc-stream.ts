/**
 * Experimental cross-nest document stream — the filter state and query
 * building the Stream page shares with its per-nest tab. Pure, so it is
 * unit-tested without a DOM.
 */
import type { StreamItem } from "./api";
import { versionAgent } from "./version-author";
import { parseServerDate } from "./dates";
import { statusWord, verdictActivity } from "./lifecycle-status";
import { fieldChangeDetail, fieldChangeVerb } from "../../../src/governance/stream-phrase";

export type StreamFacetKey = "nest" | "tag" | "type" | "author";

export interface StreamFilters {
  nest: string[];
  tag: string[];
  type: string[];
  author: string[];
}

/** The one "from agents / from people" toggle (po-1214); undefined = both. */
export type StreamSource = "agent" | "human";

export interface StreamQuery extends Partial<StreamFilters> {
  since?: string;
  limit?: number;
  offset?: number;
  source?: StreamSource;
  /** false: skip the facet counts (the new-posts poll). */
  facets?: boolean;
  /** false: count only — `total`, no posts (the new-posts poll). */
  items?: boolean;
}

export const EMPTY_STREAM_FILTERS: StreamFilters = Object.freeze({
  nest: [],
  tag: [],
  type: [],
  author: [],
}) as StreamFilters;

/** Add a chip's value to its facet, or take it out. OR within a facet. */
export function toggleFacet(f: StreamFilters, key: StreamFacetKey, value: string): StreamFilters {
  const cur = f[key];
  return {
    ...f,
    [key]: cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value],
  };
}

/**
 * Query string for GET /me/stream — multi-select facets as repeated params.
 * `pinnedNest` (the per-nest tab) replaces any nest chips.
 */
export function streamQueryString(q: StreamQuery, pinnedNest?: string): string {
  const p = new URLSearchParams();
  const nests = pinnedNest ? [pinnedNest] : (q.nest ?? []);
  for (const v of nests) p.append("nest", v);
  for (const key of ["tag", "type", "author"] as const) {
    for (const v of q[key] ?? []) p.append(key, v);
  }
  if (q.since) p.set("since", q.since);
  if (q.limit != null) p.set("limit", String(q.limit));
  if (q.offset != null && q.offset > 0) p.set("offset", String(q.offset));
  if (q.source) p.set("source", q.source);
  if (q.facets === false) p.set("facets", "0");
  if (q.items === false) p.set("items", "0");
  const s = p.toString();
  return s ? `?${s}` : "";
}

/** "Load more": append the next page, skipping anything already shown (a
 *  version landing between two fetches shifts the page by one). */
export function mergeStreamPages(shown: StreamItem[], next: StreamItem[]): StreamItem[] {
  const seen = new Set(shown.map((i) => i.id));
  return [...shown, ...next.filter((i) => !seen.has(i.id))];
}

// ── po-1214: a post in the feed ─────────────────────────────────────────────

/** How many facet values are switched on — the badge on the Filter button. */
export function activeFilterCount(f: StreamFilters): number {
  return f.nest.length + f.tag.length + f.type.length + f.author.length;
}

/** Who the post is by: the person's display name (never the email when a
 *  name exists) and the agent the write named, if any. The person always
 *  comes first; the agent never stands in for them (po-1184). */
export function postIdentity(item: Pick<StreamItem, "author" | "authorName" | "client">): {
  name: string;
  agent: string | null;
} {
  const name = item.authorName || item.author?.split("@")[0] || "Someone";
  return { name, agent: versionAgent(item) };
}

/** What happened, as the verb before the title. */
export function postAction(item: Pick<StreamItem, "kind" | "status" | "fields"> & { rejection?: StreamItem["rejection"] }): string {
  if (item.status === "pending_review") return "submitted for review";
  switch (item.kind) {
    case "fields":
      return fieldChangeVerb(item.fields);
    // The glossary's words: Publish, Sent back, Rejected (#768 W2-1, W2-3).
    case "approved":
      return "had a change published on";
    case "rejected":
      return verdictActivity(item.rejection?.kind);
    case "updated":
      return "edited";
    default:
      return item.kind;
  }
}

/** The status chip on a post: Draft, In review, Sent back or Rejected; none
 *  for a published version (#768 W3-5: Rejected had none). */
export function postChip(item: Pick<StreamItem, "status" | "rejection">): string | null {
  if (item.status !== "draft" && item.status !== "pending_review" && item.status !== "rejected") return null;
  return statusWord(item.status, item.rejection?.kind);
}

/** What follows the title on a task field change ("to Dana Okafor"), else
 *  null (PO-1648). */
export function postDetail(item: Pick<StreamItem, "kind" | "fields">): string | null {
  return item.kind === "fields" ? fieldChangeDetail(item.fields) : null;
}

/** Up to two initials for the avatar. */
export function initialsOf(name: string): string {
  const words = name.trim().split(/[\s._-]+/).filter(Boolean);
  if (words.length === 0) return "?";
  return words
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("");
}

/** "now", "5m", "3h", "2d", then "Oct 1" — the feed's compact time. */
export function compactTime(raw: string, now = Date.now()): string {
  const d = parseServerDate(raw);
  if (!d) return "";
  const secs = Math.max(0, Math.floor((now - d.getTime()) / 1000));
  if (secs < 60) return "now";
  const mins = Math.floor(secs / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days}d`;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

/** How often the new-posts pill polls, and the ceiling it backs off to. */
export const POLL_MS = 30_000;
export const POLL_MAX_MS = 5 * 60_000;

/** The wait before the next poll after `failures` failed polls in a row:
 *  doubles per failure up to POLL_MAX_MS, so a down server is not hammered by
 *  every open tab. A success resets `failures` to 0. */
export function pollDelay(failures: number): number {
  return Math.min(POLL_MS * 2 ** Math.max(0, Math.min(failures, 10)), POLL_MAX_MS);
}

/**
 * The "N new posts" pill. The poll asks for `since` = the newest shown post's
 * time, and `since` is inclusive, so `total` also counts the shown posts at
 * or after it. What is left is new.
 */
export function newPostCount(shown: StreamItem[], since: string | undefined, total: number): number {
  if (!since) return 0;
  const already = shown.filter((i) => i.at >= since).length;
  return Math.max(0, total - already);
}

export interface NewPostsPollOptions {
  /** The newest shown post's `at`: the poll counts versions at or after it. */
  newest: string;
  /** The posts shown now. Read at each tick, never captured, so a local
   *  patch (a reply count, an approve) does not have to restart the poll. */
  shown: () => StreamItem[];
  /** How many versions are at or after `newest` (a count-only read). */
  count: () => Promise<number>;
  onFresh: (n: number) => void;
  /** Default: the document is visible (always true without a DOM). */
  visible?: () => boolean;
  onError?: (e: unknown) => void;
}

/**
 * Start the new-posts poll; returns stop. Every POLL_MS while visible it asks
 * for the count and reports what is new (newPostCount); a hidden tab skips its
 * turn; a failed poll waits longer next time (pollDelay). Nothing is reported
 * after stop.
 */
export function startNewPostsPoll(o: NewPostsPollOptions): () => void {
  const visible =
    o.visible ?? (() => typeof document === "undefined" || document.visibilityState === "visible");
  let stopped = false;
  let failures = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    if (!stopped) timer = setTimeout(() => void tick(), pollDelay(failures));
  };
  const tick = async () => {
    if (visible()) {
      let total: number | undefined;
      try {
        total = await o.count();
        failures = 0;
      } catch (e) {
        // A failed poll leaves the pill as it was and waits longer next time.
        failures++;
        o.onError?.(e);
      }
      // Outside the try: only a failed read counts as a failed poll.
      if (total !== undefined && !stopped) o.onFresh(newPostCount(o.shown(), o.newest, total));
    }
    schedule();
  };
  schedule();
  return () => {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
  };
}

/** A post just reviewed in place, as the server will say on the next read:
 *  an approve stores `published` (review-service) and reads as kind
 *  `approved`; a request for changes stores a draft (#768 W-3) and reads as
 *  kind `rejected` with a "changes" verdict, so it says Sent back. */
export function reviewedPatch(item: StreamItem, verdict: "approved" | "rejected"): StreamItem {
  return verdict === "approved"
    ? { ...item, status: "published", kind: "approved", review: null }
    : {
        ...item,
        status: "draft",
        kind: "rejected",
        review: null,
        rejection: { by: item.rejection?.by ?? "you", note: item.rejection?.note ?? null, kind: "changes" },
      };
}

/**
 * Bring shown posts up to date with a fresh read of the same stream (#767
 * walk-through W-8): a post whose review was decided or withdrawn elsewhere
 * loses its Publish / Request changes at once. Only the posts the fresh read
 * holds change, and only their review state; the list keeps its order, so
 * nothing moves under the reader. Returns `items` itself when nothing changed.
 */
export function reconcileReviews(items: StreamItem[], fresh: StreamItem[]): StreamItem[] {
  const byId = new Map(fresh.map((f) => [f.id, f]));
  let changed = false;
  const out = items.map((i) => {
    const f = byId.get(i.id);
    if (!f || (f.status === i.status && (f.review?.canReview ?? null) === (i.review?.canReview ?? null))) return i;
    changed = true;
    return { ...i, status: f.status, kind: f.kind, review: f.review, rejection: f.rejection };
  });
  return changed ? out : items;
}
