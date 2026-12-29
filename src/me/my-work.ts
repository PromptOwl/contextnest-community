/**
 * My Work — the cross-nest inbox behind GET /me/work and MCP
 * `context_my_work` (PO-1180). One function, so the two surfaces return the
 * same sections and the same items by construction (AC-MW-05).
 *
 * Sections: `items` (reviews, deletion flags and access requests waiting on
 * the caller), `waiting` (what the caller handed off), `notifications`
 * (unread inbox rows), `assigned` (open board cards), and `mentions` (open
 * comment threads, in channels and on documents, that @mention the caller and
 * wait on their answer). `waiting_on_me_total` is the badge's share of the
 * server-counted sections; the UI adds assigned + notifications
 * (ui/src/lib/my-work-groups.ts waitingOnMeCount).
 *
 * Moved out of app.ts unchanged except for the mentions section, the
 * mention-notification dedupe, and the optional single-nest scope.
 *
 * PO-1190 (AC-AX-01/02): `sections` returns only the sections asked for (and
 * skips the work behind the rest), an explicit `limit` caps every section,
 * and `actingAs` adds the threads that tag the agent this call is acting as.
 *
 * PO-2078: `countOnly` is the badge's read (GET /me/work/count): the same
 * totals from this same function, without the work that only fills lists
 * (the review page, requester names, saved, chat, decisions). The per-nest
 * role checks run NEST_CHECKS at a time, and `signal` stops the work when the
 * client goes away.
 */
import { displayNames } from "../channels/message-meta.js";
import { listVisibleNests } from "../nests/service.js";
import { countReviewQueue, getReviewQueue, listDeletionRequests } from "../governance/review-service.js";
import { readableAccessRequests, resolveCallerEmail } from "../governance/access-guard.js";
import { resolveUserRoles } from "../governance/stewardship-service.js";
import { scopedReviewQueue } from "../governance/scoped-review-queue.js";
import { resolveNestAccess } from "../shared/access.js";
import { NOTIFICATIONS_PAGE, listNotifications } from "../governance/notify-service.js";
import { canDecideAccessRequests, listAccessRequests } from "../governance/access-request-service.js";
import { decodeIssuesCursor, listAssignedTo, listMyIssues } from "../nodes/assigned-service.js";
import { waitingOnAcross } from "../governance/decision-service.js";
import { listOpenMentions } from "../mentions/mention-index.js";
import { isCommentMentionNotice } from "../governance/mention-notify.js";
import { myWorkTotals, type OpenRequest } from "./my-work-count.js";
import { SAVED_PAGE_DEFAULT, listSaved, type SavedList } from "../channels/saved.js";
import { config } from "../config.js";
import { getDb } from "../db/client.js";
import { ValidationError } from "../shared/errors.js";
import { chatUnreadSummary } from "../chat/unread.js";
import { mapLimit } from "../shared/map-limit.js";
import { pendingNestIds } from "../governance/pending-nests.js";

/** The sections of My Work, in the order an agent reads them. `saved` (the
 *  caller's saved channel messages, PO-1196) exists only while
 *  EXPERIMENTAL_AGENT_STREAM is on; `chat` (the team chat unread summary,
 *  C2 PO-1197) only while TEAM_CHAT_ENABLED is on. `decisions` (what waits
 *  on the caller's decision in each nest: exactly what that nest's Stream
 *  counts, decision-service waitingOn) is returned only when asked for by
 *  name: the Home rail's Needs your decision is this list (PO-1628, PO-1629).
 *  `issues` (every task the caller is assigned to or wrote, paged by cursor:
 *  an app's "My issues", PO-2102) is also returned only when named. */
export const MY_WORK_SECTIONS = ["mentions", "items", "assigned", "waiting", "notifications", "saved", "chat", "decisions", "issues"] as const;
export type MyWorkSection = (typeof MY_WORK_SECTIONS)[number];

/** The sections that exist right now (the switches decide `saved` and `chat`). */
export function availableMyWorkSections(): MyWorkSection[] {
  return MY_WORK_SECTIONS.filter(
    (s) => (s !== "saved" || config.EXPERIMENTAL_AGENT_STREAM) && (s !== "chat" || config.TEAM_CHAT_ENABLED),
  );
}

/** `sections` from a query string ("mentions,items") or an MCP argument
 *  (["mentions", "items"]); null when none was given. */
export function parseMyWorkSections(raw: unknown): MyWorkSection[] | null {
  if (raw === undefined || raw === null || raw === "") return null;
  const list = Array.isArray(raw) ? raw : String(raw).split(",");
  const out: MyWorkSection[] = [];
  const available = availableMyWorkSections();
  for (const item of list) {
    const s = String(item ?? "").trim().toLowerCase();
    if (!s) continue;
    if (!(available as readonly string[]).includes(s)) {
      throw new ValidationError(`sections takes any of: ${available.join(", ")}.`);
    }
    if (!out.includes(s as MyWorkSection)) out.push(s as MyWorkSection);
  }
  return out.length ? out : null;
}

/** Default and largest page of mentions. */
export const MENTIONS_PAGE_DEFAULT = 50;
export const MENTIONS_PAGE_MAX = 100;
const MAX_MENTIONS_OFFSET = 10_000;

// Short-TTL cache for the /me/work approve-capability check. The dashboard
// polls this inbox, and a caller's nest roles change rarely — so caching the
// per-(nest, user) "can approve here?" boolean for a few seconds skips the
// repeated resolveUserRoles round-trips on each poll, without holding stale
// governance long enough to matter. Global map (single-process server).
const APPROVE_CACHE_TTL_MS = 30_000;
const approveCache = new Map<string, { ok: boolean; exp: number }>();
/** Tests: start a measured read with a cold cache. */
export function _clearApproveCache(): void {
  approveCache.clear();
}

/** Per-nest role checks in flight at once (PO-2078): one by one took a
 *  minute at 60 nests; all at once took every pooled connection. */
const NEST_CHECKS = 4;
export async function canApproveInNest(nestId: string, email: string): Promise<boolean> {
  const key = `${nestId} ${email.toLowerCase()}`;
  const now = Date.now();
  const hit = approveCache.get(key);
  if (hit && hit.exp > now) return hit.ok;
  // MUST mirror canUserApprove's nest-level gate (decideApproval): admin,
  // reviewer and the owner approve other people's work. The owner does so
  // whatever allow_self_approve says (PO-1630); the flag only lets them approve
  // their OWN submission, which SoD keeps out of this bucket anyway.
  const roles = await resolveUserRoles(nestId, email);
  const ok = roles.includes("admin") || roles.includes("reviewer") || roles.includes("owner");
  // Cheap bound: sweep expired entries when the map grows, so a long-running
  // server polling /me/work across many (nest, user) pairs doesn't accumulate
  // stale keys forever. O(n) but only past a threshold, amortized to nothing.
  if (approveCache.size > 500) {
    for (const [k, v] of approveCache) if (v.exp <= now) approveCache.delete(k);
  }
  approveCache.set(key, { ok, exp: now + APPROVE_CACHE_TTL_MS });
  return ok;
}

/**
 * The paging knobs, from query params or MCP arguments alike. limit/offset
 * page the review queue (as before); mentions_limit defaults to `limit`,
 * mentions_offset to 0.
 */
export function parseMyWorkPaging(q: {
  limit?: unknown;
  offset?: unknown;
  mentions_limit?: unknown;
  mentions_offset?: unknown;
}) {
  const limit = Math.min(Math.max(Number(q.limit) || 50, 1), 100);
  const offset = Math.max(Number(q.offset) || 0, 0);
  const mentionsLimit = Math.min(
    Math.max(Number(q.mentions_limit) || (q.limit != null ? limit : MENTIONS_PAGE_DEFAULT), 1),
    MENTIONS_PAGE_MAX,
  );
  const mentionsOffset = Math.min(Math.max(Math.floor(Number(q.mentions_offset) || 0), 0), MAX_MENTIONS_OFFSET);
  // An explicit limit caps every section, not only the review page (AC-AX-02).
  const sectionLimit = q.limit != null && q.limit !== "" && Number(q.limit) > 0 ? limit : null;
  return { limit, offset, mentionsLimit, mentionsOffset, sectionLimit };
}

/** The `issues` section's options (`include_done`, `cursor`), from query
 *  params or MCP arguments alike. Read only when `issues` is asked for. */
export function parseMyWorkIssues(q: { include_done?: unknown; cursor?: unknown }) {
  const d = q.include_done;
  return {
    includeDone: d === true || d === 1 || d === "1" || d === "true",
    cursor: decodeIssuesCursor(q.cursor),
  };
}

export interface MyWorkParams {
  userId: string;
  limit: number;
  offset: number;
  mentionsLimit: number;
  mentionsOffset: number;
  /** Restrict every section to this one nest (a nest-scoped credential). */
  onlyNestId?: string | null;
  /** Return only these sections (and skip the work behind the others). */
  sections?: MyWorkSection[] | null;
  /** Cap every section at this many rows (an explicit `limit`). */
  sectionLimit?: number | null;
  /** The agent handle this call is acting as (mention-index actingAgentHandle). */
  actingAs?: string | null;
  /** Also list the caller's finished tasks in `assigned` (marked `done`).
   *  Off by default: the badge, the MCP twin and every count want open work. */
  includeDoneTasks?: boolean;
  /** The `issues` section's options (parseMyWorkIssues); used only when
   *  `issues` is named in `sections`. */
  issues?: ReturnType<typeof parseMyWorkIssues>;
  /** Opt-in sections (`decisions`, `issues`) to add to the full object when
   *  `sections` is null: a call that names every counted section plus one
   *  of these gets the totals and the opt-in section both. */
  alsoNamed?: MyWorkSection[] | null;
  /** The badge's read: the totals only, no lists (PO-2078). */
  countOnly?: boolean;
  /** The caller's calendar day (YYYY-MM-DD): with countOnly, also count the
   *  open tasks that are urgent or overdue on it (urgent_tasks_total). */
  today?: string | null;
  /** Aborted when the client goes away: no further database work starts. */
  signal?: AbortSignal;
}

async function collectMyWork(params: MyWorkParams) {
  const { userId, limit, offset, mentionsLimit, mentionsOffset, onlyNestId } = params;
  const countOnly = !!params.countOnly;
  const step = () => params.signal?.throwIfAborted();
  const perNest = <R>(ids: string[], fn: (nestId: string) => Promise<R>) =>
    mapLimit(ids, NEST_CHECKS, (id) => {
      step();
      return fn(id);
    });
  const sections = params.sections?.length ? params.sections : null;
  const want = (s: MyWorkSection) => !sections || sections.includes(s);
  // Opt-in sections: computed only when named (the default inbox is unchanged).
  const wantNamed = (s: MyWorkSection) => (!!sections && sections.includes(s)) || !!params.alsoNamed?.includes(s);
  // Reviews, deletion flags and access requests fill `items` and `waiting`.
  const wantQueue = want("items") || want("waiting");
  step();
  const me = await resolveCallerEmail(userId);
  const nestName = new Map<string, string>();
  step();
  for (const n of await listVisibleNests(userId)) {
    // A nest-scoped credential (MCP context_my_work on a scoped key) sees
    // its own nest's work only — the same fence that keeps such a key off
    // GET /me/work altogether (auth/nest-scope-guard.ts).
    if (onlyNestId && n.id !== onlyNestId) continue;
    nestName.set(n.id, n.name ?? n.id);
  }

  // Page the queue — 50 at a time by default — instead of pulling 200 up
  // front. limit/offset are query params (?limit=&offset=), clamped to sane
  // bounds. Scoping to the caller's visible nests up front also keeps
  // getReviewQueue from title-mapping (= filesystem-scanning) nests they
  // can't see.
  step();
  // The count reads totals below, never this page (PO-2078).
  const { requests, total } = wantQueue && !countOnly
    ? await getReviewQueue({
        status: "pending",
        nestIds: [...nestName.keys()],
        limit,
        offset,
      })
    : { requests: [], total: 0 };
  // The newest version of each document on this page, so the list can say
  // which reviews are still of the latest text (select all up-to-date).
  const newest = new Map<string, number>();
  if (requests.length) {
    const rows = (await getDb().all(
      `SELECT nest_id, node_id, MAX(version) AS v FROM node_versions
        WHERE ${requests.map(() => "(nest_id = ? AND node_id = ?)").join(" OR ")}
        GROUP BY nest_id, node_id`,
      requests.flatMap((r) => [r.nestId, r.nodeId]),
    )) as Array<{ nest_id: string; node_id: string; v: number | string }>;
    for (const r of rows) newest.set(`${r.nest_id}:${r.node_id}`, Number(r.v));
  }
  const toItem = (r: (typeof requests)[number]) => ({
    type: "review" as const,
    // False when a newer version exists than the one under review.
    up_to_date: (newest.get(`${r.nestId}:${r.nodeId}`) ?? r.version) <= r.version,
    nest_id: r.nestId,
    nest_name: nestName.get(r.nestId)!,
    node_id: r.nodeId,
    title: r.title || r.nodeId,
    requested_by: r.requestedBy,
    requested_at: r.requestedAt,
    priority: r.priority,
    // The version under review, so an approve dialog names the right one.
    version: r.version,
    // Filed by an agent run (migration 060): the inbox links to its trace.
    run_id: r.runId ?? null,
  });
  // Deletion flags ride the same inbox, as a second item type: `reason` and
  // `request_id` are the extra fields resolving one needs.
  step();
  const deletions = wantQueue
    ? await listDeletionRequests({
        nestIds: [...nestName.keys()],
        status: "pending",
      })
    : [];
  const toDeletionItem = (r: (typeof deletions)[number]) => ({
    type: "deletion" as const,
    nest_id: r.nestId,
    nest_name: nestName.get(r.nestId)!,
    node_id: r.nodeId,
    title: r.title || r.nodeId,
    requested_by: r.requestedBy,
    requested_at: r.createdAt,
    priority: "normal" as const,
    reason: r.reason,
    request_id: r.id,
    // node_id holds a folder path / nest id for those targets, so a client
    // must not treat it as a document to open.
    target_type: r.targetType,
  });
  // Access requests (CU-wdqcq041jn) are a third item type: someone asked to
  // edit something they can only read. node_id is the document for a node
  // target, else the folder path / nest id — target_type says which.
  // Capped (500, newest first), not paginated: a person can have at most
  // MAX_PENDING_PER_NEST waiting per nest, so the pending set stays small;
  // the count below reflects what is shown.
  // Who decides is asked only where something is pending (PO-2078): a nest
  // with no pending review or access request adds nothing to any list or
  // total whoever decides there, and most visible nests have none. One query
  // each instead of several role lookups per visible nest.
  step();
  const [reviewNestIds, accessNestIds] = wantQueue
    ? await Promise.all([pendingNestIds("review_requests", [...nestName.keys()]), pendingNestIds("access_requests", [...nestName.keys()])])
    : [[], []];
  // Decider nests first, so only rows this caller can act on (or filed) load.
  const deciderNestIds = (
    await perNest(accessNestIds, async (id) =>
      (await canDecideAccessRequests(id, userId)) ? id : null,
    )
  ).filter((id): id is string => id !== null);
  step();
  const [decidable, myAccessAsks] = !wantQueue ? [[], []] : await Promise.all([
    listAccessRequests({ nestIds: deciderNestIds, status: "pending", limit: 500 }),
    listAccessRequests({
      nestIds: [...nestName.keys()],
      requesterId: userId,
      status: "pending",
      limit: 500,
    }),
  ]);
  const toAccessItem = (r: (typeof decidable)[number]) => ({
    type: "access" as const,
    nest_id: r.nest_id,
    nest_name: nestName.get(r.nest_id)!,
    node_id: r.target_id,
    title: r.title || r.target_id,
    requested_by: r.requested_by,
    requested_at: r.created_at,
    priority: "normal" as const,
    reason: r.note ?? "",
    request_id: r.id,
    target_type: r.target_type,
    level: r.level,
    run_id: r.run_id ?? null,
    // PO-1625: an invite one member asked the owners for; requested_by is the invitee.
    invited_by: r.invited_by ?? null,
  });
  type WorkItem =
    | ReturnType<typeof toItem>
    | ReturnType<typeof toDeletionItem>
    | ReturnType<typeof toAccessItem>;
  const byNewest = (a: { requested_at: string }, b: { requested_at: string }) =>
    a.requested_at < b.requested_at ? 1 : -1;
  // items = waiting on ME (someone else asked); waiting = I asked, waiting on them.
  // An editor/viewer can SEE a nest but can't approve — the "waiting on me"
  // bucket must only surface reviews this caller can actually action, else the
  // inbox nags editors/viewers to approve work they have no rights over.
  // Approve capability is a nest-level property here (a reviewer/admin role
  // anywhere on the nest, or the owner with self-approve), so resolve it ONCE
  // per distinct nest — not per request — NEST_CHECKS at a time. Bounded by
  // nest count, not queue length, so no per-item latency blowup.
  // A document or tag steward is the exception: see scopedReviews below.
  // Resolved for every visible nest with a pending review, not just nests
  // that happen to appear in this page of `requests` — pagination.total
  // below needs the full picture (a nest with pending reviews from someone
  // else, on a page the caller never fetched, still has to be excluded
  // consistently). A nest with none counts nothing either way.
  const others = requests.filter((r) => r.requestedBy !== me);
  const nestApprove = new Map<string, boolean>(
    await perNest(reviewNestIds, async (nestId): Promise<[string, boolean]> => [
      nestId,
      await canApproveInNest(nestId, me),
    ]),
  );
  // A document or tag steward (walk-through 2, B-2): canApproveInNest says
  // yes for the whole nest, but they decide only the documents their rows
  // cover, and the nest itself was not given to them (permission none). Their
  // rows in such a nest are scopedReviewQueue's (one rule with the nest's
  // queue route), and the nest-wide bucket leaves the nest out.
  const scopedReviews = new Map<string, typeof requests>();
  const scopedRows = await perNest(
    [...nestApprove].filter(([, ok]) => ok).map(([id]) => id),
    async (nestId) =>
      (await resolveNestAccess(nestId, userId)).permission !== "none"
        ? null
        : ([nestId, (await scopedReviewQueue({ nestId, email: me, othersOnly: true })).requests] as const),
  );
  for (const row of scopedRows) {
    if (!row) continue;
    nestApprove.set(row[0], false);
    scopedReviews.set(row[0], row[1]);
  }
  const scoped = [...scopedReviews.values()].flat();
  const items: WorkItem[] = [
    ...others.filter((r) => nestApprove.get(r.nestId)),
    // Not paged with the nest-wide queue: they ride the first page.
    ...(offset === 0 ? scoped : []),
  ].map(toItem);
  const waiting: WorkItem[] = requests
    .filter((r) => r.requestedBy === me)
    .map(toItem);

  // Waiting-on-me for the nest admins/owners who can action a flag,
  // waiting-on-others for whoever asked. Deliberately NOT folded into the
  // review queue's pagination — the flag set is small, and merging two
  // offsets into one cursor buys nothing.
  const othersDeletions = deletions.filter((r) => r.requestedBy !== me);
  // Deleting is an owner/admin call (the same tier the UI shows Delete to),
  // NOT the approve capability reviews use — resolved once per nest.
  const nestManage = new Map<string, boolean>(
    await perNest([...new Set(othersDeletions.map((r) => r.nestId))], async (nestId): Promise<[string, boolean]> => {
      const roles = await resolveUserRoles(nestId, me);
      return [nestId, roles.includes("owner") || roles.includes("admin")];
    }),
  );
  step();
  items.push(
    ...othersDeletions
      .filter((r) => nestManage.get(r.nestId))
      .map(toDeletionItem),
  );
  // Waiting on me: asks I can decide. Waiting on others: the ones I filed.
  items.push(
    ...(await readableAccessRequests(userId, me, decidable.filter((r) => r.requester_id !== userId))).map(toAccessItem),
  );
  // Memory: Forget digests routed to me, and its notices (a rule paused
  // itself, a rule passed to me, a distill paused, a restore asked).
  if (wantQueue) {
    const { memoryWorkItems } = await import("../memory/service.js");
    items.push(...((await memoryWorkItems(userId, nestName)) as unknown as WorkItem[]));
  }
  items.sort(byNewest);
  waiting.push(
    ...deletions.filter((r) => r.requestedBy === me).map(toDeletionItem),
    ...myAccessAsks.map(toAccessItem),
  );
  waiting.sort(byNewest);
  // Who asked, by display name (PO-1640): the rows carry an email, and every
  // other surface (Stream, chat, the review pane) names the person. Null when
  // they set no name, so a client shows the email.
  // An invite ask names two people: the one asked about and the member who
  // asked (invited_by), and both are shown by name (walk-through W-3).
  const inviters = [...items, ...waiting].flatMap((i) => ("invited_by" in i && i.invited_by ? [i.invited_by] : []));
  // Names label rows; the count shows none (PO-2078).
  const requesterNames = countOnly
    ? new Map<string, string>()
    : await displayNames([...[...items, ...waiting].map((i) => i.requested_by), ...inviters]);
  for (const i of [...items, ...waiting]) {
    (i as { requested_by_name?: string | null }).requested_by_name = requesterNames.get(String(i.requested_by).toLowerCase()) ?? null;
    if ("invited_by" in i && i.invited_by) {
      (i as { invited_by_name?: string | null }).invited_by_name = requesterNames.get(i.invited_by.toLowerCase()) ?? null;
    }
  }
  // `total` from getReviewQueue counts every PENDING REVIEW across every
  // nest the caller can see — full stop, regardless of who requested it or
  // whether the caller can approve it. But items/waiting only ever surface
  // a review that is either the caller's own request or one the caller can
  // actually approve (see nestApprove above); a review from someone else in
  // a nest where the caller is a bare viewer/editor never appears in either
  // bucket, yet was still counted in `total` — so the badge (which reads
  // pagination.total, see my-work/meta.ts) overcounted relative to what My
  // Work actually shows. Recompute the review portion of the total as
  // exactly (pending reviews in nests the caller can approve) + (the
  // caller's own pending reviews elsewhere) — the same two conditions
  // items/waiting are built from — via two SQL counts rather than the raw,
  // unfiltered getReviewQueue total.
  const approvableNestIds = [...nestName.keys()].filter((id) =>
    nestApprove.get(id),
  );
  const restNestIds = [...nestName.keys()].filter(
    (id) => !nestApprove.get(id),
  );
  step();
  // Counts only: no rows read for them (PO-2078).
  const [approvableReviewTotal, myReviewsElsewhereTotal, myReviewsTotal] = !wantQueue
    ? [0, 0, 0]
    : await Promise.all([
        countReviewQueue({ status: "pending", nestIds: approvableNestIds }),
        countReviewQueue({ status: "pending", nestIds: restNestIds, requestedByEmail: me }),
        countReviewQueue({ status: "pending", nestIds: [...nestName.keys()], requestedByEmail: me }),
      ]);
  const reviewTotal = approvableReviewTotal + myReviewsElsewhereTotal + scoped.length;
  // Deletion flags and access requests ride the same two buckets (above)
  // but aren't paginated (both lists fetch every pending one), so folding in
  // however many are actually shown keeps the total exact regardless of
  // which review page this call fetched.
  const requestsShown =
    items.filter((i) => i.type === "deletion" || i.type === "access").length +
    waiting.filter((i) => i.type === "deletion" || i.type === "access").length;
  // Board cards assigned to me (open ones), across every nest I can see.
  // Best-effort: a failure here must not take the reviews inbox down with it.
  step();
  const assigned = !want("assigned")
    ? []
    : await listAssignedTo(me, userId, nestName, {
        includeDone: !!params.includeDoneTasks,
        signal: params.signal,
        // The count shows no "blocked" label (PO-2078).
        blockers: !countOnly,
      }).catch((err) => {
        if (params.signal?.aborted) throw err;
        console.error("[me/work] assigned list failed", err);
        return [];
      });
  // Open threads that @mention the caller and wait on their answer
  // (PO-1180), across the same visible nests, access-checked per node. Paged
  // on their own cursor; the whole filtered list is counted, so the badge
  // and mentions_pagination.total are exactly what the pages can show.
  const none = { items: [], total: 0, nodeKeys: new Set<string>() };
  step();
  const {
    items: mentions,
    total: mentionsTotal,
    nodeKeys: mentionNodes,
  } = !want("mentions")
    ? none
    : await listOpenMentions({
        userId,
        email: me,
        nestNames: nestName,
        actingAs: params.actingAs ?? null,
        offset: mentionsOffset,
        // The count labels no row (PO-2078); total and nodeKeys are whole.
        limit: countOnly ? 0 : mentionsLimit,
        signal: params.signal,
      }).catch((err) => {
        if (params.signal?.aborted) throw err;
        console.error("[me/work] mentions list failed", err);
        return none;
      });
  // Watcher notifications (HITL tags) ride along so the inbox is one call.
  // Scoped to the visible nests only for a nest-scoped credential; the REST
  // inbox keeps listing every unread row, as it always has. A comment
  // "mentioned you" row is dropped only while the Mentions section shows an
  // open mention on that node (PO-1180); document-body mentions always stay.
  // Every unread row is read once: the list shows a page, the count needs all
  // (up to UNREAD_COUNT_MAX, 2000, in listNotifications; the badge says 99+
  // long before that).
  step();
  const unreadNotices = (want("notifications") ? await listNotifications(me, { everyUnread: true }) : []).filter(
    (n: { nest_id: string | null; kind: string; message?: string | null; node_id?: string | null; subject_id?: string | null }) =>
      (!onlyNestId || n.nest_id === onlyNestId) &&
      // A Memory notice is one My Work item: its Memory row above (EX-1.28). The inbox row only carries it into the email digests.
      n.kind !== "memory_notice" &&
      !(isCommentMentionNotice(n) && mentionNodes.has(`${n.nest_id}\u0000${n.node_id ?? n.subject_id ?? ""}`)),
  );
  const notifications = unreadNotices.slice(0, NOTIFICATIONS_PAGE);
  // Saved channel messages (PO-1196): the caller's own list, newest saved
  // first, over the same visible nests; only while channels are on.
  const saved: SavedList | null =
    want("saved") && config.EXPERIMENTAL_AGENT_STREAM && !countOnly
      ? await listSaved({ userId, email: me, nestNames: nestName, limit: params.sectionLimit ?? SAVED_PAGE_DEFAULT, offset: 0 }).catch((err) => {
          console.error("[me/work] saved list failed", err);
          return { saved: [], pagination: { total: 0, limit: SAVED_PAGE_DEFAULT, offset: 0, has_more: false } };
        })
      : null;
  // What waits on others is not the caller's to decide: their own pending
  // reviews and the requests they filed come off (CU-wdqcq0658p).
  const decidableTotal =
    reviewTotal + requestsShown - myReviewsTotal -
    waiting.filter((i) => i.type === "deletion" || i.type === "access").length;
  // Reviews filed as urgent that this caller can decide. Counted in SQL for
  // the same reason the totals above are: the page of items may be one row.
  // Overdue and urgent tasks come from `assigned`, which is not paged, so the
  // client counts those in the viewer's own calendar day. Your own urgent
  // submissions wait on others, so they are taken off.
  step();
  const [urgentApprovable, urgentMine] = !wantQueue
    ? [0, 0]
    : await Promise.all([
        countReviewQueue({ status: "pending", nestIds: approvableNestIds, priority: "urgent" }),
        countReviewQueue({ status: "pending", nestIds: approvableNestIds, priority: "urgent", requestedByEmail: me }),
      ]);
  const urgentReviewsTotal = urgentApprovable - urgentMine + scoped.filter((r) => r.priority === "urgent").length;
  const cap = <T>(rows: T[]): T[] => (params.sectionLimit ? rows.slice(0, params.sectionLimit) : rows);
  // The count (PO-1679), from everything rather than from the capped lists:
  // the badge reads a limit=1 answer. What counts is defined in myWorkTotals.
  const deciderNestSet = new Set(deciderNestIds);
  const deciders: Record<OpenRequest, (nestId: string) => boolean> = {
    review: (id) => !!nestApprove.get(id) || scopedReviews.has(id),
    deletion: (id) => !!nestManage.get(id),
    access: (id) => deciderNestSet.has(id),
  };
  const totals = myWorkTotals({
    decidable: decidableTotal,
    openMentions: mentionsTotal,
    openTasks: assigned.filter((a) => !a.done).length,
    notices: unreadNotices,
    decides: (request, nestId) => deciders[request](nestId),
    tasksCounted: want("assigned"),
  });
  if (countOnly) {
    // The badge (PO-2078). Overdue is the caller's calendar day, so the
    // client names it; without one only urgent tasks count.
    const today = params.today && /^\d{4}-\d{2}-\d{2}$/.test(params.today) ? params.today : null;
    const urgentTasks = assigned.filter((a) => !a.done && (a.priority === "urgent" || (!!today && !!a.due && a.due < today)));
    const count: MyWorkCount = { ...totals, urgent_reviews_total: urgentReviewsTotal, urgent_tasks_total: urgentTasks.length };
    return { kind: "count" as const, count };
  }
  step();
  // Team chat C2 (PO-1197): the app-wide unread summary, while chat is on.
  const chat =
    config.TEAM_CHAT_ENABLED && want("chat")
      ? await chatUnreadSummary({
          userId,
          email: me,
          onlyNestId,
          actingAs: params.actingAs ?? null,
        }).catch((err) => {
          console.error("[my-work] chat unread failed", err);
          return undefined;
        })
      : undefined;
  // What waits on the caller's decision, nest by nest, only when asked for.
  const decisions = wantNamed("decisions")
    ? await waitingOnAcross({ userId, userEmail: me, nestName }).catch((err) => {
        console.error("[me/work] decisions list failed", err);
        return { items: [], total: 0, byNest: {} };
      })
    : null;
  // Every task the caller is assigned to or wrote, only when asked for.
  const issues = wantNamed("issues")
    ? await listMyIssues(me, userId, nestName, {
        includeDone: params.issues?.includeDone,
        cursor: params.issues?.cursor,
        limit: params.sectionLimit,
        signal: params.signal,
      })
    : null;
  const full = {
    ...(chat ? { chat } : {}),
    // A page, newest first; pass issues_pagination.next_cursor back as `cursor`.
    ...(issues
      ? { issues: issues.items, issues_pagination: { limit: issues.limit, next_cursor: issues.next_cursor, has_more: issues.has_more } }
      : {}),
    // The rows are a page; `decisions_total` and `decisions_by_nest` are the
    // counts (each nest's Stream count), which every count of them shows.
    ...(decisions
      ? { decisions: cap(decisions.items), decisions_total: decisions.total, decisions_by_nest: decisions.byNest }
      : {}),
    items: cap(items),
    waiting: cap(waiting),
    notifications: cap(notifications),
    assigned: cap(assigned),
    mentions,
    urgent_reviews_total: urgentReviewsTotal,
    // waiting_on_me_total, assigned_open_total, notifications_unread_total.
    ...totals,
    pagination: {
      total: reviewTotal + requestsShown,
      limit,
      offset,
      has_more: offset + requests.length < total,
    },
    mentions_pagination: {
      total: mentionsTotal,
      limit: mentionsLimit,
      offset: mentionsOffset,
      has_more: mentionsOffset + mentions.length < mentionsTotal,
    },
    // Absent while channels are off: the section does not exist then.
    ...(saved ? { saved: saved.saved, saved_pagination: saved.pagination } : {}),
  };
  if (!sections) return { kind: "work" as const, work: full as Partial<typeof full> };
  // Only what was asked for. The totals span sections, so they ride only on
  // the full response; each asked section keeps its own paging.
  const out: Partial<typeof full> = {};
  for (const s of sections) (out as Record<string, unknown>)[s] = full[s];
  if (wantQueue) out.pagination = full.pagination;
  if (want("mentions")) out.mentions_pagination = full.mentions_pagination;
  if (saved) out.saved_pagination = saved.pagination;
  if (decisions) Object.assign(out, { decisions_total: decisions.total, decisions_by_nest: decisions.byNest });
  if (issues) out.issues_pagination = full.issues_pagination;
  return { kind: "work" as const, work: out };
}

/** The inbox: every section asked for, with the totals (AC-MW-05). */
export async function buildMyWork(params: Omit<MyWorkParams, "countOnly" | "today">) {
  const got = await collectMyWork({ ...params, countOnly: false });
  if (got.kind !== "work") throw new Error("buildMyWork: a count came back");
  return got.work;
}

export type MyWork = Awaited<ReturnType<typeof buildMyWork>>;

/** A /me/work read whose client went away (PO-2078): nobody reads the
 *  answer, so 499 (client closed request) and no error log. Anything else
 *  is rethrown. */
export function clientGone(signal: AbortSignal, err: unknown): Response {
  if (signal.aborted) return new Response(null, { status: 499 });
  throw err;
}

/** What the badge reads (GET /me/work/count, PO-2078): My Work's totals. */
export interface MyWorkCount {
  waiting_on_me_total: number;
  assigned_open_total: number;
  notifications_unread_total: number;
  urgent_reviews_total: number;
  urgent_tasks_total: number;
}

/** My Work's totals without its lists: buildMyWork's own count, so the badge
 *  and the inbox agree by construction (AC-MW-05, PO-1679). */
export async function countMyWork(params: {
  userId: string;
  actingAs?: string | null;
  today?: string | null;
  signal?: AbortSignal;
}): Promise<MyWorkCount> {
  const got = await collectMyWork({ ...params, ...parseMyWorkPaging({ limit: 1 }), countOnly: true });
  if (got.kind !== "count") throw new Error("countMyWork: lists came back");
  return got.count;
}
