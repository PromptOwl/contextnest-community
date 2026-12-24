/**
 * HITL notify — "tag a person to a node, they hear about its activity."
 *
 * A watcher row ties an email to a node (usually an agent, sometimes a
 * document). When a review request lands for a document, we notify:
 *   - watchers of that document, and
 *   - watchers of any agent with a flow edge INTO that document — tagging
 *     the agent means "tell me when its output needs review".
 *
 * Notifications are rows, surfaced via /me/work. A Slack/webhook connector
 * can drain the same table later — the schema doesn't change.
 */
import { v4 as uuid } from "uuid";
import { getDb } from "../db/client.js";
import { describeNode } from "./title-resolver.js";
import { permissionLabel } from "./roles.js";
import { notifyNestEvent } from "../notify/notify.js";
import { insertNotification } from "../notify/inbox.js";

export interface Watcher {
  id: string;
  node_id: string;
  user_email: string;
  created_by: string;
  created_at: string;
}

export async function listWatchers(
  nestId: string,
  nodeId: string,
): Promise<Watcher[]> {
  return (await getDb().all(
    `SELECT id, node_id, user_email, created_by, created_at
       FROM watchers WHERE nest_id = ? AND node_id = ? ORDER BY created_at`,
    [nestId, nodeId],
  )) as Watcher[];
}

export async function addWatcher(
  nestId: string,
  nodeId: string,
  userEmail: string,
  createdBy: string,
): Promise<void> {
  await getDb().run(
    `INSERT INTO watchers (id, nest_id, node_id, user_email, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(nest_id, node_id, user_email) DO NOTHING`,
    [uuid(), nestId, nodeId, userEmail.toLowerCase(), createdBy, new Date().toISOString()],
  );
}

export async function removeWatcher(
  nestId: string,
  nodeId: string,
  userEmail: string,
): Promise<boolean> {
  const db = getDb();
  const row = await db.get(
    "SELECT id FROM watchers WHERE nest_id = ? AND node_id = ? AND LOWER(user_email) = LOWER(?)",
    [nestId, nodeId, userEmail],
  );
  if (!row) return false;
  await db.run("DELETE FROM watchers WHERE id = ?", [(row as { id: string }).id]);
  return true;
}

/**
 * Fan a review-request event out to watchers. Called from submitForReview —
 * best-effort by contract: a notification failure must never fail the review.
 */
export async function notifyReviewRequested(params: {
  nestId: string;
  nodeId: string;
  requestedBy: string;
  reviewId: string;
  /** The reviewer stewards who can approve it: they get the row too (the
   *  email gate's "needs you" email), once, even when they also watch. */
  reviewers?: string[];
}): Promise<number> {
  const { nestId, nodeId, requestedBy, reviewId } = params;
  const db = getDb();
  try {
    // Watchers of the document itself + watchers of agents that flow into it.
    const rows = (await db.all(
      `SELECT DISTINCT w.user_email, w.node_id AS via
         FROM watchers w
        WHERE w.nest_id = ?
          AND (w.node_id = ?
               OR w.node_id IN (
                 SELECT e.from_node FROM edges e
                   JOIN edge_types t ON t.id = e.type_id
                  WHERE e.nest_id = ? AND e.to_node = ? AND t.is_flow = 1
               ))`,
      [nestId, nodeId, nestId, nodeId],
    )) as Array<{ user_email: string; via: string }>;
    const seen = new Set(rows.map((r) => r.user_email.toLowerCase()));
    for (const e of params.reviewers ?? []) {
      if (seen.has(e.toLowerCase())) continue;
      seen.add(e.toLowerCase());
      rows.push({ user_email: e, via: nodeId });
    }

    const now = new Date().toISOString();
    // Human title, not the storage id — an inbox row reading
    // "nodes/content/blog-viewable-second-brain" leaks the path at the user.
    const label = await describeNode(nestId, nodeId);
    let created = 0;
    for (const r of rows) {
      // Don't notify someone about their own submission.
      if (r.user_email.toLowerCase() === requestedBy.toLowerCase()) continue;
      await insertNotification(
        {
          nestId,
          userEmail: r.user_email,
          kind: "review_requested",
          subjectId: reviewId,
          message:
            r.via === nodeId
              ? `"${label}" has a new version awaiting review (submitted by ${requestedBy})`
              : `Agent "${await describeNode(nestId, r.via)}" produced output on "${label}" — awaiting review`,
          createdAt: now,
        },
        { from: requestedBy, nodeId },
      );
      created++;
    }
    return created;
  } catch (err) {
    console.error("[notify] review fan-out failed", nestId, nodeId, err);
    return 0;
  }
}

/**
 * Fan a HELD AGENT WRITE (Push Confirmation Gate) out to the people who can confirm
 * it: the nest owner and every active reviewer steward. Best-effort by
 * contract — a notify failure must never fail the hold.
 */
export async function notifyPendingPush(params: {
  nestId: string;
  pendingId: string;
  submitterEmail: string;
  submitterLabel: string;
  docCount: number;
}): Promise<number> {
  const { nestId, pendingId, submitterEmail, submitterLabel, docCount } = params;
  const db = getDb();
  try {
    const nest = (await db.get(
      `SELECT n.name AS name, u.email AS owner_email
         FROM nests n JOIN users u ON u.id = n.user_id
        WHERE n.id = ?`,
      [nestId],
    )) as { name?: string; owner_email?: string } | undefined;

    const reviewers = (await db.all(
      `SELECT DISTINCT LOWER(user_email) AS email
         FROM stewards
        WHERE nest_id = ? AND role = 'reviewer' AND is_active = 1`,
      [nestId],
    )) as Array<{ email: string }>;

    const recipients = new Set<string>(reviewers.map((r) => r.email));
    if (nest?.owner_email) recipients.add(nest.owner_email.toLowerCase());
    // The submitter already knows what it wrote.
    recipients.delete(submitterEmail.toLowerCase());

    const now = new Date().toISOString();
    const nestName = nest?.name ?? nestId;
    let created = 0;
    for (const email of recipients) {
      await insertNotification(
        {
          nestId,
          userEmail: email,
          kind: "pending_push",
          subjectId: pendingId,
          message: `${submitterLabel} wrote ${docCount} document(s) to "${nestName}" — awaiting your confirmation`,
          createdAt: now,
        },
        { from: submitterEmail },
      );
      created++;
    }

    // Slack/Teams/email connector line (best-effort, debounced).
    await notifyNestEvent(
      nestId,
      `📥 Agent write held for confirmation on "${nestName}": ${docCount} document(s) from ${submitterLabel} (${submitterEmail}).`,
    );

    return created;
  } catch (err) {
    console.error("[notify] pending-push fan-out failed", nestId, err);
    return 0;
  }
}

/**
 * Fan a review RESOLUTION out: the submitter always hears the verdict; node
 * + upstream-agent watchers hear it too. Best-effort like the request side.
 */
export async function notifyReviewResolved(params: {
  nestId: string;
  nodeId: string;
  status: "approved" | "rejected";
  resolvedBy: string;
  requestedBy: string;
  reviewId: string;
  /** The document's describeNode label, when the caller already resolved it. */
  label?: string;
  /** The resolver edited the document before approving it. */
  withEdits?: boolean;
}): Promise<number> {
  const { nestId, nodeId, status, resolvedBy, requestedBy, reviewId } = params;
  const verdict = params.withEdits ? `edited and ${status}` : status;
  const db = getDb();
  try {
    const rows = (await db.all(
      `SELECT DISTINCT w.user_email
         FROM watchers w
        WHERE w.nest_id = ?
          AND (w.node_id = ?
               OR w.node_id IN (
                 SELECT e.from_node FROM edges e
                   JOIN edge_types t ON t.id = e.type_id
                  WHERE e.nest_id = ? AND e.to_node = ? AND t.is_flow = 1
               ))`,
      [nestId, nodeId, nestId, nodeId],
    )) as Array<{ user_email: string }>;

    const recipients = new Set(rows.map((r) => r.user_email.toLowerCase()));
    recipients.add(requestedBy.toLowerCase()); // verdicts always reach the submitter
    recipients.delete(resolvedBy.toLowerCase()); // not the person who clicked

    const now = new Date().toISOString();
    const label = params.label ?? (await describeNode(nestId, nodeId));
    let created = 0;
    for (const email of recipients) {
      await insertNotification(
        {
          nestId,
          userEmail: email,
          kind: `review_${status}`,
          subjectId: reviewId,
          message: `"${label}" was ${verdict} by ${resolvedBy}`,
          createdAt: now,
        },
        { from: resolvedBy, nodeId },
      );
      created++;
    }
    return created;
  } catch (err) {
    console.error("[notify] resolution fan-out failed", nestId, nodeId, err);
    return 0;
  }
}

/**
 * Drop a Hootie inbox row for a fresh nest invite, so being added to a nest
 * shows up in /me/work alongside review requests — the same human-in-the-loop
 * surface. Best-effort by contract: a failure here must never fail the invite.
 */
export async function notifyNestInvite(params: {
  nestId: string;
  inviteeEmail: string;
  permission: string;
  nestName: string;
  /** Team the access came through, when it wasn't granted to the person directly. */
  viaTeam?: string;
  /** Who added them, by name: the notice says so (PO-1853 EX-12, "Priya added you to Juniper"). */
  by?: string | null;
  /** Who added them, by email: the row's actor (the digest names them). */
  byEmail?: string | null;
  /** The welcome email already told them (someone new): the row is never emailed. */
  noEmail?: boolean;
}): Promise<void> {
  const { nestId, inviteeEmail, permission, nestName, viaTeam, by } = params;
  // A notice, not a gate: the nest is already theirs (EX-12).
  const message = viaTeam
    ? `Your team "${viaTeam}" was given access to "${nestName}" as ${permissionLabel(permission)}`
    : `${by ? `${by} added you` : "You were added"} to "${nestName}" as ${permissionLabel(permission)}`;
  try {
    await insertNotification(
      {
        nestId,
        userEmail: inviteeEmail,
        kind: "nest_invite",
        subjectId: nestId,
        message,
      },
      { from: params.byEmail ?? null, noEmail: params.noEmail },
    );
  } catch (err) {
    console.error("[notify] invite inbox insert failed", nestId, inviteeEmail, err);
  }
}

export interface Notification {
  id: string;
  /** Null for an account-level notice: about the person, not a nest. */
  nest_id: string | null;
  kind: string;
  subject_id: string | null;
  message: string;
  created_at: string;
  read_at: string | null;
  /** Document the row is about, when there is one — the inbox links to it. */
  node_id: string | null;
  /** The nest's display name, so the inbox can navigate without a nest list. */
  nest_name: string | null;
  /** Set while the row is about a review, deletion or access request that is
   *  still pending: My Work counts that request, not this row. */
  open_request: "review" | "deletion" | "access" | null;
}

/** How many inbox rows one page lists. */
export const NOTIFICATIONS_PAGE = 50;
/** The most unread rows a count reads; past this the count stops rising. */
export const UNREAD_COUNT_MAX = 2000;

export async function listNotifications(
  userEmail: string,
  opts: {
    unreadOnly?: boolean;
    limit?: number;
    /** Every unread row (up to UNREAD_COUNT_MAX) rather than a page: what a count needs. */
    everyUnread?: boolean;
    /** Exactly these rows, read or not (the email gate's batch): the same read and the same access check. */
    ids?: string[];
  } = {},
): Promise<Notification[]> {
  const byIds = opts.ids ? opts.ids.slice(0, UNREAD_COUNT_MAX) : null;
  if (byIds && byIds.length === 0) return [];
  const limit = byIds ? byIds.length : opts.everyUnread ? UNREAD_COUNT_MAX : Math.min(opts.limit ?? NOTIFICATIONS_PAGE, 200);
  // Over-read: rows the person can no longer open are dropped below.
  const scan = byIds ? byIds.length : opts.everyUnread ? UNREAD_COUNT_MAX : Math.min(limit * 4, 800);
  // subject_id is a review or deletion-request id, not a node id, so the
  // document comes from those tables — resolved in the same read rather than
  // a second round of lookups. Folder/nest deletions have no document to open.
  const rows = (await getDb().all(
    `SELECT n.id, n.nest_id, n.kind, n.subject_id, n.message, n.created_at, n.read_at,
            COALESCE(
              rr.node_id,
              CASE WHEN dr.target_type = 'document' THEN dr.node_id END,
              CASE WHEN ar.target_type = 'node' THEN ar.target_id END,
              -- A mention, a reply on a thread you're in, or a comment on a
              -- document you follow names the document directly; there's no
              -- request row.
              CASE WHEN n.kind IN ('mention', 'assigned', 'comment_reply', 'comment', 'external_edit', 'task_due', 'doc_shared', 'steward') THEN n.subject_id END
            ) AS node_id,
            CASE WHEN rr.status = 'pending' THEN 'review'
                 WHEN dr.status = 'pending' THEN 'deletion'
                 WHEN ar.status = 'pending' THEN 'access' END AS open_request,
            -- Name resolved here so the inbox never fetches the nest list for it.
            COALESCE(ns.name, n.nest_id) AS nest_name
       FROM notifications n
       LEFT JOIN nests ns ON ns.id = n.nest_id
       LEFT JOIN review_requests rr ON rr.id = n.subject_id
       LEFT JOIN deletion_requests dr ON dr.id = n.subject_id
       LEFT JOIN access_requests ar ON ar.id = n.subject_id
      WHERE LOWER(n.user_email) = LOWER(?)${byIds ? ` AND n.id IN (${byIds.map(() => "?").join(", ")})` : opts.unreadOnly || opts.everyUnread ? " AND n.read_at IS NULL" : ""}
      ORDER BY n.created_at DESC LIMIT ${scan}`,
    [userEmail, ...(byIds ?? [])],
  )) as Notification[];
  return (await readableNotifications(userEmail, rows)).slice(0, limit);
}

/** Kinds whose row is about a live document the person must still be able to open. A
 *  review verdict is about its document too (its node id comes from the review). */
const NODE_KINDS = new Set(["mention", "comment", "comment_reply", "assigned", "external_edit", "task_due", "doc_shared", "steward", "review_approved", "review_rejected"]);

/**
 * Inbox rows are written only for people who could read the node then, but
 * access can be lost afterwards (removed from the nest, a share revoked, a
 * server admin's chat cut off). At read time, keep a row only while its nest
 * — and its document, when it names one — is still open to this person, so
 * an inbox never repeats what a nest they can't read said. An account-level
 * row (no nest) is about the person alone, so there is no nest to check.
 */
// One batch access check per nest for the page's documents (filterAccessible,
// the list form of canReadNode), not one canOpenNode per document: that loop
// was about 1,000 queries per My Work read on a busy inbox (PO-1687). The batch
// check can be stricter than canOpenNode (a visibility-only reader's own draft
// or write-shared document), so whatever it leaves out is re-checked one by
// one with canOpenNode: the rows kept are exactly the per-document rule's.
// A page can still come back short when most of the scan is dropped.
async function readableNotifications(userEmail: string, rows: Notification[]): Promise<Notification[]> {
  if (rows.length === 0) return rows;
  const user = (await getDb().get("SELECT id FROM users WHERE LOWER(email) = LOWER(?)", [userEmail])) as { id: string } | undefined;
  if (!user) return [];
  const { resolveNestAccess } = await import("../shared/access.js");
  const { canOpenNode } = await import("./mention-notify.js");
  const { filterAccessible } = await import("./access-guard.js");
  const aboutNode = (r: Notification) => !!r.node_id && NODE_KINDS.has(r.kind);
  const nodesByNest = new Map<string, Set<string>>();
  for (const r of rows) {
    if (!r.nest_id) continue;
    const ids = nodesByNest.get(r.nest_id) ?? new Set<string>();
    if (aboutNode(r)) ids.add(r.node_id!);
    nodesByNest.set(r.nest_id, ids);
  }
  const key = (nestId: string, nodeId: string) => `${nestId}\u0000${nodeId}`;
  const readable = new Set<string>();
  for (const [nestId, ids] of nodesByNest) {
    const a = await resolveNestAccess(nestId, user.id).catch(() => null);
    // A nest that no longer exists keeps its rows ("… was deleted"): there
    // is nothing left in it to reveal.
    if (!a || (a.exists && a.permission === "none" && !a.hasGrant)) continue;
    readable.add(key(nestId, ""));
    if (ids.size === 0) continue;
    const nodeIds = [...ids];
    const batch = a.permission === "none"
      ? []
      : await filterAccessible(nestId, user.id, userEmail, nodeIds.map((id) => ({ id }))).catch((err) => {
          console.warn(`[inbox] batch access check failed for nest ${nestId}; checking one by one`, err);
          return [] as Array<{ id: string }>;
        });
    for (const n of batch) readable.add(key(nestId, n.id));
    for (const id of nodeIds) {
      if (readable.has(key(nestId, id))) continue;
      if (await canOpenNode(nestId, id, user.id, userEmail).catch(() => false)) readable.add(key(nestId, id));
    }
  }
  return rows.filter((r) => !r.nest_id || (readable.has(key(r.nest_id, "")) && (!aboutNode(r) || readable.has(key(r.nest_id, r.node_id!)))));
}

export async function markNotificationsRead(
  userEmail: string,
  ids: string[] | "all",
): Promise<void> {
  const db = getDb();
  const now = new Date().toISOString();
  if (ids === "all") {
    await db.run(
      "UPDATE notifications SET read_at = ? WHERE LOWER(user_email) = LOWER(?) AND read_at IS NULL",
      [now, userEmail],
    );
    return;
  }
  for (const id of ids.slice(0, 200)) {
    await db.run(
      "UPDATE notifications SET read_at = ? WHERE id = ? AND LOWER(user_email) = LOWER(?)",
      [now, id, userEmail],
    );
  }
}

/**
 * Once a request (review or deletion/archive) is resolved, the "X was
 * requested" inbox row it produced is no longer actionable — but nothing
 * else ever marks it read, so it sits in every recipient's /me/work list
 * looking exactly like a still-open ask (CU: reviewer declines an archive
 * request, the original "requested" notification stays unread forever).
 * `subjectId` is the review/deletion request's own id, which is exactly
 * what those rows were inserted with — not the resolved kind, so a stale
 * "requested" row is cleared for every recipient regardless of who acted.
 */
/**
 * A review that is approved, rejected or withdrawn is no longer an ask: clear
 * every "please review this" row it produced — the original request and any
 * SLA escalation — for every recipient, whoever resolved it. Best-effort: a
 * failure here must never fail the resolution.
 */
export async function markReviewNotificationsRead(reviewId: string): Promise<void> {
  try {
    await markNotificationsReadBySubject(reviewId, "review_requested");
    await markNotificationsReadBySubject(reviewId, "review_escalated");
  } catch (err) {
    console.error("[notify] clearing review rows failed", reviewId, err);
  }
}

export async function markNotificationsReadBySubject(
  subjectId: string,
  kind: string,
): Promise<void> {
  await getDb().run(
    "UPDATE notifications SET read_at = ? WHERE subject_id = ? AND kind = ? AND read_at IS NULL",
    [new Date().toISOString(), subjectId, kind],
  );
}
