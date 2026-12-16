/**
 * Review Service — approval workflow ported from PromptOwl's documentLifecycle.ts.
 *
 * Handles: submit for review, approve, reject, cancel, review queue.
 * Permission checks use the stewardship resolution from stewardship-service.
 */

import { announceReviewChange } from "../me/work-events.js";
import { v4 as uuid } from "uuid";
import { getDb } from "../db/client.js";
import type { Querier } from "../db/adapter.js";
import type { ClientMetadata } from "../shared/client-metadata.js";
import { personalNestRefusal, surfacesPersonalOwner } from "../surfaces/draft-visibility.js";
import { adminFolderRefusal } from "../surfaces/admin-folders.js";
import { CodedError, ConflictError, ReviewMoved, ReviewRefusal, ValidationError } from "../shared/errors.js";
import { surfacesReviewEvent } from "../surfaces/review-dm-hook.js";
import { assertDeletionRequestable } from "../structure/writes.js";
import {
  notifyReviewRequested,
  notifyReviewResolved,
  markNotificationsReadBySubject,
  markReviewNotificationsRead,
} from "./notify-service.js";
import { dispatchEvent } from "../notify/dispatch.js";
import { notifyNestEvent } from "../notify/notify.js";
import { sendEmailToRecipient } from "../notify/email.js";
import { insertOrReplace, nowExpr } from "../db/sql.js";
import { withNodeWriteLock, withNodeWriteLocks, nodeWriteKey } from "../shared/node-write-lock.js";
import { engineCache, engineApi, opContext } from "../nodes/engine.js";
import {
  resolveStewardsForNode,
  canUserApprove,
  canUserApproveMany,
  stewardRowsForNodes,
} from "./stewardship-service.js";
import * as versions from "./version-service.js";
import {
  buildTitleMap,
  titleForNode,
  buildDocContext,
  nestName,
  prettyFolderPath,
} from "./title-resolver.js";
import type {
  ReviewRequest,
  ReviewRequestPriority,
  ReviewRequestStatus,
  ResolvedSteward,
} from "./types.js";
import { insertNotification, personLabel } from "../notify/inbox.js";
import { withWriteStats } from "../nodes/io-stats.js";

// ─── Submit for Review ──────────────────────────────────────────────────
// Ported from PromptOwl submitForReview()

/**
 * What a reviewer is told when the document they are deciding is no longer in
 * review. "No pending review for this node" read like a server fault; this
 * says what happened and what to do (PO-drift, 2026-12-07).
 */
export const NOT_IN_REVIEW =
  "This document isn't waiting for review any more: it was already published, sent back or withdrawn. Reload it to see where it stands.";

/**
 * The file's own status follows the review: the one place it is aligned, in
 * both directions, always under the node lock.
 *
 * "open" (submit, approve): the file has to agree before anything is sealed
 * or published. An edit that names `status: rejected` (or "archived", which
 * engine 3.x stores as rejected without archiving) leaves the file rejected
 * while the DB still treats the document as a live draft; it can be moved
 * and submitted, and then every approval fails with the engine's
 * `Document "…" is rejected — change status before publishing`. Submitting
 * and approving are both the intent to publish, so they put a rejected file
 * back in review. A really archived document (it carries `archived`) is
 * refused in plain words instead: archive is a decision only Restore undoes.
 *
 * "closed" (send-back, withdraw): a file put in review above goes back to
 * `draft`, what a working file says after a send-back in the ordinary flow.
 * Left at `pending_review` it said "in review" with no review open
 * (PO-1723). A file that says anything else is not rewritten.
 */
async function alignFileWithReview(nestId: string, nodeId: string, review: "open" | "closed"): Promise<void> {
  const { storage } = await engineCache.get(nestId);
  const live = await storage.readDocument(nodeId).catch(() => null);
  if (!live) return;
  if (review === "closed") {
    if ((live.frontmatter.status as string) === "pending_review") await storage.patchFrontmatter(live, { status: "draft" as any });
    return;
  }
  if (live.frontmatter.archived) {
    throw new ReviewRefusal(
      "This document is archived, so it can't be published. Restore it first (document menu, Restore), then publish it.",
      "ARCHIVED",
    );
  }
  if (live.frontmatter.status !== "rejected") return;
  await storage.patchFrontmatter(live, { status: "pending_review" as any });
}

/** A person as the history names them: the inbox's label (display name, else
 *  the email), never more of an email than the part before the @. */
async function historyName(email: string): Promise<string> {
  return (await personLabel(email)).split("@")[0];
}

/** The code cancelReview refuses with when the caller may not withdraw. */
const WITHDRAW_REFUSED = "WITHDRAW_REFUSED";

/**
 * The author marked their document rejected while it was in review: that is
 * their decision to pull it, so the open review is withdrawn with it
 * (PO-1724). Left open, Approve "healed" the file and published a document
 * its author had rejected. Called by updateNode, which holds the node lock.
 * The heal in approve stays for a file that says rejected with a review
 * still open and no such edit behind it (documents stuck before the
 * alignment existed).
 */
export async function withdrawReviewForRejectedFile(params: { nestId: string; nodeId: string; by: string }): Promise<void> {
  try {
    await cancelReview({ nestId: params.nestId, nodeId: params.nodeId, cancelledBy: params.by, underNodeLock: true });
  } catch (err) {
    // Someone who may not withdraw it (an editor who is neither its submitter
    // nor a reviewer, possible only where stewardship is off) leaves the
    // review open for its reviewer to decide. Their status write stands.
    if (!(err instanceof ReviewRefusal && err.code === WITHDRAW_REFUSED)) throw err;
  }
}

/** The engine's refusals, in words a reviewer can act on. */
function publishFailure(err: any): Error {
  const code = err?.code;
  if (code === "REJECTED_DOCUMENT") {
    return new ReviewRefusal(
      "This document is marked rejected, so it can't be published. Open it, save it once, then publish it.",
      "REJECTED_DOCUMENT",
    );
  }
  if (code === "SUPERSEDED_DOCUMENT") {
    return new ReviewRefusal(
      "This document was replaced by a newer one, so it can't be published. Publish the newer document instead.",
      "SUPERSEDED_DOCUMENT",
    );
  }
  return new Error(`Couldn't publish this document: ${err?.message ?? err}`);
}

export async function submitForReview(params: {
  nestId: string;
  nodeId: string;
  version: number;
  requestedBy: string;
  note?: string;
  priority?: ReviewRequestPriority;
  /** Request origin, for building the notification's document link. */
  baseUrl?: string;
  /** Caller attribution for the submission (§9.4). Submitting is the moment a
   *  draft reaches the engine's append-only chain, so it lands on the entry
   *  sealed below — the engine models `client` on VersionEntry. */
  client?: ClientMetadata;
}): Promise<ReviewRequest> {
  const db = getDb();

  // Everything that decides WHICH version goes to review — and the chain append
  // that seals it — runs under the same per-node lock approve/reject take, and
  // that updateNode takes for a draft save. Submitting is the one moment a
  // draft reaches the engine's append-only history, so an unguarded append here
  // is the exact drift `version-chain-graft.test.ts` exists to catch: an author
  // save landing between the read below and the seal would let the chain be
  // appended against a version that had already moved.
  const { id, version } = await withNodeWriteLock(
    nodeWriteKey(params.nestId, params.nodeId),
    async () => {
      // Under the lock archiveNode takes, so an archive can't land between this and the seal.
      const { storage: vault } = await engineCache.get(params.nestId);
      const live = await vault.readDocument(params.nodeId).catch(() => null);
      if (live?.frontmatter.archived) {
        throw new ValidationError("This document is archived. Restore it first.");
      }
      // A file left `status: rejected` by an edit would make the approval
      // this submission asks for impossible: put it in review with the row.
      await alignFileWithReview(params.nestId, params.nodeId, "open");

      // Check no pending review already exists for this node
      const existing = (await db.get(
        "SELECT id FROM review_requests WHERE nest_id = ? AND node_id = ? AND status = 'pending'",
        [params.nestId, params.nodeId],
      )) as { id: string } | undefined;

      if (existing) {
        throw new ReviewRefusal("A review is already pending for this node");
      }

      // Read INSIDE the lock, for the reason approve does: the caller's
      // `version` was read before the lock and an author save may have moved
      // the document since. The review row, the status flip and the seal below
      // must all name the same version, and it must be the current one.
      const version =
        (await versions.getCurrentVersion(params.nestId, params.nodeId)) ||
        params.version;

      const id = uuid();
      await db.run(
        `INSERT INTO review_requests
     (id, nest_id, node_id, version, requested_by, request_note, priority)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          params.nestId,
          params.nodeId,
          version,
          params.requestedBy,
          params.note || null,
          params.priority || "normal",
        ],
      );

      // Update node version status to pending_review
      await db.run(
        "UPDATE node_versions SET status = 'pending_review' WHERE nest_id = ? AND node_id = ? AND version = ?",
        [params.nestId, params.nodeId, version],
      );

      // Seal the submitted bytes into the engine's history chain. Draft saves
      // no longer do this (see the draft branch of updateNode) precisely so
      // they stay discardable — but handing work to a reviewer is not a draft
      // save. From here the exact reviewed version is reconstructable, which is
      // what the review panel, the version list and the audit trail all read.
      //
      // Best-effort: a broken chain must not cost someone their submission, and
      // the reviewer reads the live file either way.
      try {
        const { storage, versions: versionManager } = await engineCache.get(
          params.nestId,
        );
        const node = await storage.readDocument(params.nodeId);
        const history = await versionManager.getHistory(params.nodeId);
        // Resubmitting without editing (a rejection bounced straight back)
        // leaves the version where it was — already sealed, and appending it
        // twice would put a duplicate number in the chain.
        const alreadySealed = (history?.versions ?? []).some(
          (v) => v.version === (node.frontmatter.version ?? 1),
        );
        if (!alreadySealed) {
          await versionManager.createVersion(node, params.requestedBy, {
            note: params.note || "Submitted for review",
            ...(params.client ? { client: params.client } : {}),
            // Read just above under the node lock — no second read.
            knownHistory: history,
          });
        }
      } catch (err) {
        console.error(
          "VersionManager.createVersion failed (submit for review)",
          params.nestId,
          params.nodeId,
          err,
        );
      }

      return { id, version };
    },
  );

  // Notifications run OUTSIDE the lock: they are I/O against Slack, Teams and
  // SMTP, and holding a node's write lock across them would block the author's
  // next save on someone else's mail server.
  const reviewCtx = await buildDocContext(params.nestId, params.nodeId, params.baseUrl);
  void dispatchEvent({
    kind: "review_requested",
    nestId: params.nestId,
    subjectId: params.nodeId,
    actor: params.requestedBy,
    message: `Review requested on *${reviewCtx.label}* (v${version}) by ${params.requestedBy}${params.note ? ` — "${params.note}"` : ""}`,
  });
  // SLACK_WEBHOOK_URL + email connector (digest-batched). Complements the
  // connector-table dispatch above; email is the piece connectors don't cover.
  void notifyNestEvent(
    params.nestId,
    `:memo: Review requested on *${reviewCtx.label}* (v${version}) by ${params.requestedBy}${params.note ? ` — "${params.note}"` : ""}`,
    {
      status: "pending_review",
      docTitle: reviewCtx.docTitle,
      path: reviewCtx.path,
      link: reviewCtx.link,
      actor: params.requestedBy,
      version,
      note: params.note || null,
    },
  );

  // Fan out to watchers of this doc + of agents flowing into it (HITL tags).
  // Best-effort inside notifyReviewRequested — never fails the submission.
  await notifyReviewRequested({
    nestId: params.nestId,
    nodeId: params.nodeId,
    requestedBy: params.requestedBy,
    reviewId: id,
  });

  // Email every reviewer steward so the people who can approve it know it's
  // waiting — one send to the whole list, best-effort, complementing the
  // team-channel digest + inbox fan-out above. Skip the submitter.
  try {
    const stewards = await resolveStewardsForNode(params.nestId, params.nodeId);
    const reviewers = [
      ...new Set(
        stewards
          .filter((s) => s.steward.role === "reviewer")
          .map((s) => s.steward.userEmail.toLowerCase()),
      ),
    ].filter((email) => email !== params.requestedBy.toLowerCase());
    if (reviewers.length > 0) {
      void sendEmailToRecipient(reviewers, {
        status: "pending_review",
        docTitle: reviewCtx.docTitle,
        path: reviewCtx.path,
        link: reviewCtx.link,
        actor: params.requestedBy,
        version,
        note: params.note || null,
      }, { nestId: params.nestId });
    }
  } catch (err) {
    console.error(
      "[notify] reviewer email fan-out failed",
      params.nestId,
      params.nodeId,
      err,
    );
  }

  // Approvals in Slack (PO-1762 A1): each eligible reviewer with a linked
  // Slack account gets a DM. Background; never fails the submission.
  surfacesReviewEvent({ type: "requested", reviewId: id, baseUrl: params.baseUrl });
  void announceReviewChange(params.nestId, params.requestedBy);
  return (await getReviewRequest(id))!;
}

// ─── Repoint pending review ─────────────────────────────────────────────
// The author edited their own pending submission, so updateNode drafted a new
// version (N+1). That revision is NOT in the engine's hash chain — draft saves
// stopped appending to it, and only submitting or publishing seals one — so the
// version this repoints onto is unsealed until the review resolves. Approving
// publishes it and seals it then; rejecting leaves it as the discardable draft
// it already was.
//
// All this does is move the open review request onto the new version so the
// steward approves the edited content, keeping the SAME review row (no restart,
// no re-notify, no duplicate submission). The old version drops back to draft;
// the new one carries the pending_review flag. history.yaml is untouched here,
// as it always was.
export async function repointPendingReview(params: {
  nestId: string;
  nodeId: string;
  newVersion: number;
}): Promise<void> {
  const db = getDb();

  const pending = (await db.get(
    "SELECT id, version FROM review_requests WHERE nest_id = ? AND node_id = ? AND status = 'pending' ORDER BY requested_at DESC LIMIT 1",
    [params.nestId, params.nodeId],
  )) as { id: string; version: number } | undefined;

  if (!pending || pending.version === params.newVersion) return;

  // One transaction: the review pointer and both version-status flips must
  // land together. A partial write would leave review_requests.version and
  // node_versions.status disagreeing about which version is under review —
  // wrong per-version history badges until the next resolve.
  await db.transaction(async (tx) => {
    await tx.run("UPDATE review_requests SET version = ? WHERE id = ?", [
      params.newVersion,
      pending.id,
    ]);
    await tx.run(
      "UPDATE node_versions SET status = 'draft' WHERE nest_id = ? AND node_id = ? AND version = ?",
      [params.nestId, params.nodeId, pending.version],
    );
    await tx.run(
      "UPDATE node_versions SET status = 'pending_review' WHERE nest_id = ? AND node_id = ? AND version = ?",
      [params.nestId, params.nodeId, params.newVersion],
    );
  });

  // Approvals in Slack (PO-1762 B2): reviewer DMs move to the new version.
  surfacesReviewEvent({ type: "moved", reviewId: pending.id });
}

/**
 * Approvals in Slack (PO-1762 B2/B3): a decision bound to one review and
 * version refuses a review that has moved on. Runs inside the node lock, so
 * an author edit can't land between this check and the decision.
 */
export interface ExpectedReview {
  reviewId: string;
  version: number;
}
/**
 * Runs before the "not in review" check on purpose: a caller that names a
 * review (a Slack DM) must hear that it was decided or moved (ReviewMoved,
 * which updates the DM) rather than the generic NOT_IN_REVIEW refusal.
 * Without `expect` it does nothing, so other callers see no change.
 */
function assertExpectedReview(
  pending: { id: string; version: number } | undefined,
  current: number,
  expect: ExpectedReview | undefined,
): void {
  if (!expect) return;
  if (!pending || pending.id !== expect.reviewId) {
    throw new ReviewMoved("decided", null, "This review was already decided or withdrawn.");
  }
  // A decision acts on the document's current version (approve publishes it).
  // The review row follows it: author and reviewer edits repoint it under this
  // lock. Checked against the current version alone, so a row that ever lagged
  // could still be decided once the person has seen the current version.
  const now = Number(current || pending.version);
  if (now !== expect.version) {
    throw new ReviewMoved("version", now, `Updated to v${now}. Review again.`);
  }
}

// ─── Approve ────────────────────────────────────────────────────────────
// Ported from PromptOwl approveVersion()

export async function approve(params: {
  nestId: string;
  nodeId: string;
  approvedBy: string;
  note?: string;
  override?: boolean;
  /** Request origin, for building the notification's document link. */
  baseUrl?: string;
  /** Caller attribution for the approval (§9.4). An approval publishes, so
   *  when the engine bumps the version it seals, the new row carries it. */
  client?: ClientMetadata;
  /** The reviewer edited the document just before approving (approve-with-edits). */
  withEdits?: boolean;
  /** The API key the decision came on (null: a session). Tells an agent's own key from its hirer's login. */
  deciderKeyId?: string | null;
  /** Act only on this review at this version (Approvals in Slack, PO-1762 B2/B3); else ReviewMoved. */
  expect?: ExpectedReview;
  /** The version the reviewer was shown. Approve publishes the current
   *  version, so a different one is refused: nobody read it (PO-1736). */
  baseVersion?: number;
}): Promise<ReviewRequest> {
  return withWriteStats(params.nestId, "approve", () => approveInner(params));
}

/**
 * Why an approval of `seen` is refused when the document is now at `current`:
 * the author may revise a pending submission, and approve publishes whatever
 * is current, so approving an older version would publish text the reviewer
 * never read. One message for approve, bulk approve and MCP (PO-1736).
 */
export function versionChangedSince(seen: number | undefined, current: number): string | null {
  if (seen === undefined || seen === current) return null;
  return `This document changed since you opened it (you were shown v${seen}, it is now v${current}). Read the new changes, then publish.`;
}

async function approveInner(params: Parameters<typeof approve>[0]): Promise<ReviewRequest> {
  // Serialize against a concurrent author edit of the same node. Authors can
  // now revise their own pending submission, so an autosave/save and this
  // approval could otherwise interleave — resolving the review against a stale
  // version and orphaning the freshly-drafted edit. The version to approve is
  // read INSIDE the lock so it reflects the author's latest committed edit.
  const { pending, version } = await withNodeWriteLock(nodeWriteKey(params.nestId, params.nodeId), async () => {
    const db = getDb();
    const version = await versions.getCurrentVersion(params.nestId, params.nodeId);

    // Find pending review
    const pending = (await db.get(
      "SELECT * FROM review_requests WHERE nest_id = ? AND node_id = ? AND status = 'pending' ORDER BY requested_at DESC LIMIT 1",
      [params.nestId, params.nodeId],
    )) as any;

    assertExpectedReview(pending, version, params.expect);
    if (!pending) {
      throw new ReviewRefusal(NOT_IN_REVIEW, "NOT_IN_REVIEW");
    }

    // A Surfaces personal (DM) nest is reviewed by its owner only — no
    // override, not even a super admin's (Misha, 2026-11-01).
    const personal = await surfacesPersonalOwner(params.nestId);
    if (personal && personal.email.toLowerCase() !== params.approvedBy.toLowerCase()) {
      throw new ReviewRefusal(personalNestRefusal(personal));
    }
    // A seed's admin-only folders: nest admins only, no override (S7-R2 L4).
    const adminOnly = await adminFolderRefusal(params.nestId, params.nodeId, params.approvedBy);
    if (adminOnly) throw new ReviewRefusal(adminOnly);

    // Check permissions (unless override by super admin)
    if (!params.override) {
      const check = await canUserApprove(
        params.nestId,
        params.nodeId,
        params.approvedBy,
        { requestedBy: pending.requested_by },
      );
      if (!check.allowed) {
        throw new ReviewRefusal(check.reason);
      }
    }

    // After the permission checks, so a caller who may not approve learns
    // nothing about the document's versions.
    const changed = versionChangedSince(params.baseVersion, version);
    if (changed) throw new CodedError(409, changed, "version_changed", { current_version: version });

    // Publish FIRST, then record: a document the engine will not publish must
    // not be recorded as approved (same as bulk approve). The engine publish
    // gives the file frontmatter.checksum + status:published, without which
    // drift detection silently no-ops on later local edits.
    // The history's words: the verb on the button and the person, never an id
    // (#768 walk-through W2-3).
    const note = params.note || `Published by ${await historyName(params.approvedBy)}`;
    // Heals documents submitted before submit aligned the file (the stuck
    // production case): a pending review on a file that says rejected.
    await alignFileWithReview(params.nestId, params.nodeId, "open");
    let engineVersion: number;
    try {
      // Publish through the engine's canonical operation, so an approval seals
      // its version and checkpoint exactly the way every other surface does —
      // and regenerates the index, which a bare publish call does not.
      ({ version: engineVersion } = await engineApi.run<{ version: number }>(
        "context_publish",
        { id: params.nodeId, note },
        await opContext(params.nestId, params.approvedBy),
      ));
    } catch (err: any) {
      throw publishFailure(err);
    }

    await markApproved({
      nestId: params.nestId,
      nodeId: params.nodeId,
      approvedBy: params.approvedBy,
      note: params.note,
      override: params.override,
      reviewId: pending.id,
      version,
    });

    try {
      await mirrorPublished({
        nestId: params.nestId,
        nodeId: params.nodeId,
        version,
        engineVersion,
        approvedBy: params.approvedBy,
        note,
        client: params.client,
      });
    } catch (err) {
      // Published and recorded; only the DB's copy of the new version failed.
      console.error(
        `version mirror failed for ${params.nestId}/${params.nodeId} on approve:`,
        err,
      );
    }

    return { pending, version };
  });

  // Notifications run OUTSIDE the lock, as in submitForReview: the approval is
  // committed, and the author's next save shouldn't wait on the fan-out.
  await notifyApproved({
    nestId: params.nestId,
    nodeId: params.nodeId,
    approvedBy: params.approvedBy,
    note: params.note,
    baseUrl: params.baseUrl,
    pending,
    version,
    withEdits: params.withEdits,
    deciderKeyId: params.deciderKeyId,
  });

  return (await getReviewRequest(pending.id))!;
}

/**
 * Approve many documents of one nest with ONE engine publish: every document
 * is published in parallel and sealed by a single checkpoint and one index
 * rebuild, instead of a full publish per document. Per document it records the
 * same rows and sends the same notifications as `approve`. A document that is
 * not pending, not approvable by the caller, or not published by the engine is
 * reported as failed and left untouched — its review stays pending.
 */
export async function approveMany(params: {
  nestId: string;
  nodeIds: string[];
  approvedBy: string;
  note?: string;
  baseUrl?: string;
  client?: ClientMetadata;
  deciderKeyId?: string | null;
  /** The version the reviewer was shown, per document (see approve's baseVersion). */
  baseVersions?: Record<string, number>;
}): Promise<Array<{ nodeId: string; ok: boolean; error?: string }>> {
  const ids = [...new Set(params.nodeIds)];
  const outcome = new Map<string, string | null>(); // null = approved
  const approved: Array<{ nodeId: string; pending: any; version: number }> = [];

  // Every selected node is held for the whole check → publish → record span,
  // so an author save cannot land between the check and the publish.
  await withNodeWriteLocks(
    ids.map((id) => nodeWriteKey(params.nestId, id)),
    async () => {
      const db = getDb();
      const [pendingRows, currentVersions, verdicts] = await Promise.all([
        db.all(
          `SELECT * FROM review_requests
             WHERE nest_id = ? AND status = 'pending' AND node_id IN (${ids.map(() => "?").join(",")})
             ORDER BY requested_at DESC`,
          [params.nestId, ...ids],
        ) as Promise<any[]>,
        versions.getCurrentVersions(params.nestId, ids),
        canUserApproveMany(params.nestId, ids, params.approvedBy),
      ]);
      // Newest first, so the first row per node is its latest pending review.
      const pendingByNode = new Map<string, any>();
      for (const r of pendingRows) if (!pendingByNode.has(r.node_id)) pendingByNode.set(r.node_id, r);

      const eligible: string[] = [];
      for (const id of ids) {
        const verdict = verdicts.get(id);
        if (!pendingByNode.has(id)) outcome.set(id, NOT_IN_REVIEW);
        else if (!verdict?.allowed) outcome.set(id, verdict?.reason ?? "Not allowed");
        else {
          // Refuse a document the reviewer did not see first (PO-1736): it
          // writes nothing. Then the same file/review alignment as single
          // approve, per document (PO-1683).
          const seen = params.baseVersions?.[id];
          // A version the reviewer named but the server can't read is never
          // treated as v0: refuse rather than guess.
          const changed =
            seen !== undefined && !currentVersions.has(id)
              ? "Couldn't read this document's current version. Reload it and try again."
              : versionChangedSince(seen, currentVersions.get(id) ?? 0);
          if (changed) {
            outcome.set(id, changed);
            continue;
          }
          try {
            // Before the publish, as single approve. If the engine then refuses
            // this document, its file says pending_review — consistent with the
            // review that stays open.
            await alignFileWithReview(params.nestId, id, "open");
            eligible.push(id);
          } catch (err: any) {
            outcome.set(id, err?.message ?? String(err));
          }
        }
      }
      if (eligible.length === 0) return;

      const note = params.note || `Published in a batch by ${await historyName(params.approvedBy)}`;
      let result: { published: Array<{ id: string; version: number }>; failed: Array<{ id?: string; error: string }> };
      try {
        result = await engineApi.run("context_import", {
          ids: eligible,
          note,
          ...(params.client ? { client: params.client } : {}),
        }, await opContext(params.nestId, params.approvedBy));
      } catch (err: any) {
        for (const id of eligible) outcome.set(id, err?.message || "Publish failed");
        return;
      }
      for (const f of result.failed) if (f.id) outcome.set(f.id, f.error);

      for (const { id, version: engineVersion } of result.published) {
        const pending = pendingByNode.get(id);
        const version = currentVersions.get(id) ?? 0;
        await markApproved({
          nestId: params.nestId,
          nodeId: id,
          approvedBy: params.approvedBy,
          note: params.note,
          reviewId: pending.id,
          version,
        });
        try {
          await mirrorPublished({
            nestId: params.nestId,
            nodeId: id,
            version,
            engineVersion,
            approvedBy: params.approvedBy,
            note,
            client: params.client,
          });
        } catch (err) {
          // As single approve: published and recorded, only the DB's copy of
          // the new version failed. Don't drop the rest of the batch.
          console.error(`version mirror failed for ${params.nestId}/${id} on bulk approve:`, err);
        }
        outcome.set(id, null);
        approved.push({ nodeId: id, pending, version });
      }
    },
  );

  for (const a of approved) {
    await notifyApproved({
      nestId: params.nestId,
      nodeId: a.nodeId,
      approvedBy: params.approvedBy,
      note: params.note,
      baseUrl: params.baseUrl,
      pending: a.pending,
      version: a.version,
      deciderKeyId: params.deciderKeyId,
    });
  }

  return ids.map((nodeId) => {
    const error = outcome.get(nodeId);
    return error === null ? { nodeId, ok: true } : { nodeId, ok: false, error: error ?? "Not published" };
  });
}

/** Who closed a pending row that a decision on a newer one left behind. */
export const SUPERSEDED_BY_SYSTEM = "system:superseded";

/**
 * The one place a review row is resolved: approve (single and bulk), reject,
 * withdraw and the system withdrawal all end here, under the node's lock.
 *
 * Sets the verdict on this row while it is still pending (false when someone
 * else resolved it first), marks its "review requested" inbox rows read, and
 * closes every OTHER pending row of the same document. There should be none:
 * submitForReview refuses a second one. But that check runs under an
 * in-process lock, so two server instances, or rows from an older build, can
 * leave two; each decision used to resolve the newest and strand the rest in
 * the queue for ever (PO-1686). The document was decided, so they are closed
 * as superseded rather than left to be decided again.
 */
async function resolveReview(
  reviewId: string,
  verdict: {
    status: "approved" | "rejected" | "cancelled";
    by: string;
    note?: string | null;
    kind?: string | null;
    override?: boolean;
  },
  // More writes that must commit with the verdict (closeReview's version status).
  alsoInTx?: (tx: Querier) => Promise<unknown>,
): Promise<boolean> {
  const db = getDb();
  // One transaction, so a failure part way never leaves this row decided and
  // a superseded one still pending (the multi-instance case this exists for).
  const closed = await db.transaction(async (tx) => {
    const r = await tx.run(
      `UPDATE review_requests
          SET status = ?, resolved_by = ?, resolved_at = ${nowExpr(db)},
              resolution_note = ?, resolution_kind = ?, is_override = ?
        WHERE id = ? AND status = 'pending'`,
      [verdict.status, verdict.by, verdict.note ?? null, verdict.kind ?? null, verdict.override ? 1 : 0, reviewId],
    );
    if (r.changes === 0) return null;
    await alsoInTx?.(tx);
    const others = (await tx.all(
      `SELECT o.id FROM review_requests o
         JOIN review_requests r ON r.nest_id = o.nest_id AND r.node_id = o.node_id
        WHERE r.id = ? AND o.id <> r.id AND o.status = 'pending'`,
      [reviewId],
    )) as Array<{ id: string }>;
    for (const o of others) {
      await tx.run(
        `UPDATE review_requests
            SET status = 'cancelled', resolved_by = ?, resolved_at = ${nowExpr(db)}, resolution_note = ?
          WHERE id = ? AND status = 'pending'`,
        [SUPERSEDED_BY_SYSTEM, `Superseded by review ${reviewId} (${verdict.status})`, o.id],
      );
    }
    return [reviewId, ...others.map((o) => o.id)];
  });
  if (!closed) return false;
  // The requests (and any SLA escalation of them) are answered.
  for (const id of closed) await markReviewNotificationsRead(id);
  return true;
}

/**
 * Close a review without publishing (send back, reject, withdraw, system
 * withdrawal): resolve the row (PO-1686), set the reviewed version's status,
 * and take the file back out of review (PO-1723). Under the node's lock.
 */
async function closeReview(
  nestId: string,
  nodeId: string,
  pending: { id: string },
  verdict: Parameters<typeof resolveReview>[1] & { status: "rejected" | "cancelled" },
  versionUpdate: { version: number; status: "rejected" | "draft" },
): Promise<boolean> {
  // File first: if the patch throws, nothing is decided and the action can be
  // retried. Safe even if another instance just closed the review — no open
  // review means the file must not say pending_review anyway.
  await alignFileWithReview(nestId, nodeId, "closed");
  return resolveReview(pending.id, verdict, (tx) =>
    tx.run("UPDATE node_versions SET status = ? WHERE nest_id = ? AND node_id = ? AND version = ?", [
      versionUpdate.status,
      nestId,
      nodeId,
      versionUpdate.version,
    ]),
  );
}

/** Resolve the review, mark the reviewed version published, and pin it as approved. */
async function markApproved(p: {
  nestId: string;
  nodeId: string;
  approvedBy: string;
  note?: string;
  override?: boolean;
  reviewId: string;
  version: number;
}): Promise<void> {
  const db = getDb();
  // Single and bulk approve both land here.
  await resolveReview(p.reviewId, { status: "approved", by: p.approvedBy, note: p.note || null, override: p.override });

  // Update version status. We write 'published' (not 'approved') so the DB
  // mirrors the engine's terminal status — history.yaml/frontmatter record
  // the post-approve state as published, and divergence between the two
  // breaks drift detection and display-status resolution.
  //
  // No `client_json` here on purpose: this row was sealed by the AUTHOR's
  // write and already carries the author's attribution. Overwriting it with
  // the approver's would rewrite history — the approver's block belongs on
  // the version the engine's publish bumps to (mirrorPublished).
  await db.run(
    "UPDATE node_versions SET status = 'published' WHERE nest_id = ? AND node_id = ? AND version = ?",
    [p.nestId, p.nodeId, p.version],
  );

  // Pin this as the approved version (for AI queries)
  await db.run(
    insertOrReplace(
      db,
      `INSERT INTO approved_versions (nest_id, node_id, approved_version, approved_by)
       VALUES (?, ?, ?, ?)`,
      ["nest_id", "node_id"],
      `approved_version = excluded.approved_version, approved_by = excluded.approved_by, approved_at = ${nowExpr(db)}`,
    ),
    [p.nestId, p.nodeId, p.version, p.approvedBy],
  );
}

/**
 * The engine's publish bumps the on-disk version (N → N+1) and appends it to
 * history.yaml. Mirror that into node_versions and re-pin it, so the DB's
 * "latest version" stays in lockstep with the file — otherwise the next save
 * sends X-Base-Version N+1 against a DB stuck at N and 409s. No-op when the
 * engine did not bump.
 */
async function mirrorPublished(p: {
  nestId: string;
  nodeId: string;
  version: number;
  engineVersion: number;
  approvedBy: string;
  note: string;
  client?: ClientMetadata;
}): Promise<void> {
  if (p.engineVersion === p.version) return;
  // The publish just wrote the document through this process, so the cache
  // holds exactly those bytes; read disk only if the cache has no entry.
  const { storage, cachedDocument } = await engineCache.get(p.nestId);
  const node = cachedDocument(p.nodeId) ?? (await storage.readDocument(p.nodeId));
  await versions.createVersion({
    nestId: p.nestId,
    nodeId: p.nodeId,
    version: p.engineVersion,
    content: node.body || "",
    author: p.approvedBy,
    status: "published",
    tags: (node.frontmatter.tags || []) as string[],
    changeNote: p.note,
    client: p.client,
  });
  // Re-pin to the engine-bumped version so getDisplayStatus() resolves the
  // latest row (N+1) as "approved" rather than falling through to "draft".
  await versions.setApprovedVersion(p.nestId, p.nodeId, p.engineVersion, p.approvedBy);
}

/** Wake the agent whose approve card this review is, if any (stream/agent-wake.ts). */
async function wakeProposer(nestId: string, nodeId: string, reviewId: string, status: "approved" | "rejected", decidedBy: string, deciderKeyId?: string | null): Promise<void> {
  try {
    const { wakeOnProposalDecided } = await import("../stream/agent-wake.js");
    await wakeOnProposalDecided({ nestId, nodeId, reviewId, status, decidedBy, deciderKeyId });
  } catch (err) {
    console.error("[review] decision wake failed", nestId, nodeId, err instanceof Error ? err.message : err);
  }
}

/** The verdict fan-out for one approval. Runs outside any lock. */
async function notifyApproved(p: {
  nestId: string;
  nodeId: string;
  approvedBy: string;
  note?: string;
  baseUrl?: string;
  pending: { id: string; requested_by: string };
  version: number;
  withEdits?: boolean;
  deciderKeyId?: string | null;
}): Promise<void> {
  void announceReviewChange(p.nestId, p.pending.requested_by);
  // A Forget rule's agent document: approval activates the rule or its edit (Memory §11.12).
  if (p.nodeId.startsWith("nodes/agents/memory/")) {
    try {
      const { ruleDocumentApproved } = await import("../memory/service.js");
      await ruleDocumentApproved(p.nestId, p.nodeId);
    } catch (err) {
      console.error("[review] memory rule activation failed", p.nestId, p.nodeId, err instanceof Error ? err.message : err);
    }
  }
  const ctx = await buildDocContext(p.nestId, p.nodeId, p.baseUrl);
  const verdict = p.withEdits ? "edited and approved" : "approved";
  void dispatchEvent({
    kind: "review_approved",
    nestId: p.nestId,
    subjectId: p.nodeId,
    actor: p.approvedBy,
    message: `*${ctx.label}* v${p.version} ${verdict} by ${p.approvedBy}`,
  });

  // An agent's approve card (chat as orchestration): the decision wakes the
  // agent that filed it. Fire-and-forget; never fails the approval.
  void wakeProposer(p.nestId, p.nodeId, p.pending.id, "approved", p.approvedBy, p.deciderKeyId);

  // Verdict fan-out: submitter + watchers hear the approval. Best-effort.
  await notifyReviewResolved({
    nestId: p.nestId,
    nodeId: p.nodeId,
    status: "approved",
    resolvedBy: p.approvedBy,
    requestedBy: p.pending.requested_by,
    reviewId: p.pending.id,
    label: ctx.label,
    withEdits: p.withEdits,
  });

  void notifyNestEvent(
    p.nestId,
    `:white_check_mark: *${ctx.label}* v${p.version} ${verdict} by ${p.approvedBy}`,
    {
      status: "approved",
      docTitle: ctx.docTitle,
      path: ctx.path,
      link: ctx.link,
      actor: p.approvedBy,
      version: p.version,
    },
    // The verdict emails the submitter directly (below), not the shared
    // NOTIFY_EMAIL_TO team inbox — skip the team-channel email; Slack/Teams fire.
    { skipEmail: true },
  );

  // Email the submitter their verdict, unless they approved it themselves.
  // …and only a submitter with an address: an agent (hootie, team chat C7)
  // submits under its handle.
  if (p.pending.requested_by?.includes("@") && p.pending.requested_by.toLowerCase() !== p.approvedBy.toLowerCase()) {
    void sendEmailToRecipient(p.pending.requested_by, {
      status: "approved",
      docTitle: ctx.docTitle,
      path: ctx.path,
      link: ctx.link,
      actor: p.approvedBy,
      version: p.version,
      note: p.note || null,
    }, { nestId: p.nestId });
  }

  // Approvals in Slack (PO-1762 C1, C2): reviewer DMs update in place; the
  // submitter, if linked, hears the verdict.
  surfacesReviewEvent({ type: "resolved", reviewId: p.pending.id, baseUrl: p.baseUrl });
}

// ─── Reject ─────────────────────────────────────────────────────────────
// Ported from PromptOwl rejectVersion()

export async function reject(params: {
  nestId: string;
  nodeId: string;
  rejectedBy: string;
  note: string;
  /** "changes" sends it back expecting a revision (the default); "reject"
   *  declines it for good. Same status either way; the kind is recorded so
   *  the author and the history can tell them apart. */
  kind?: "changes" | "reject";
  /** Request origin, for building the notification's document link. */
  baseUrl?: string;
  deciderKeyId?: string | null;
  /** Act only on this review at this version (Approvals in Slack, PO-1762 B2/B3); else ReviewMoved. */
  expect?: ExpectedReview;
}): Promise<ReviewRequest> {
  const kind = params.kind === "reject" ? "reject" : "changes";
  // Same lock as approve: serialize against a concurrent author edit so the
  // rejected version reflects the author's latest committed edit.
  const { pending, version } = await withNodeWriteLock(nodeWriteKey(params.nestId, params.nodeId), async () => {
    const db = getDb();
    const version = await versions.getCurrentVersion(params.nestId, params.nodeId);

    const pending = (await db.get(
      "SELECT * FROM review_requests WHERE nest_id = ? AND node_id = ? AND status = 'pending' ORDER BY requested_at DESC LIMIT 1",
      [params.nestId, params.nodeId],
    )) as any;

    assertExpectedReview(pending, version, params.expect);
    if (!pending) {
      throw new ReviewRefusal(NOT_IN_REVIEW, "NOT_IN_REVIEW");
    }

    const check = await canUserApprove(
      params.nestId,
      params.nodeId,
      params.rejectedBy,
      { requestedBy: pending.requested_by, ignoreAdminFolders: true },
    );
    if (!check.allowed) {
      throw new ReviewRefusal(check.reason);
    }

    await closeReview(params.nestId, params.nodeId, pending, { status: "rejected", by: params.rejectedBy, note: params.note, kind },
      // A send-back makes it a draft again; "Sent back" is how the review
      // ended, not a status (PO-1723 EX-1). Only a reject for good stays
      // rejected.
      { version, status: kind === "reject" ? "rejected" : "draft" });

    return { pending, version };
  });

  // Notifications run outside the lock, same as approve.
  void announceReviewChange(params.nestId, pending.requested_by);
  const rejectCtx = await buildDocContext(params.nestId, params.nodeId, params.baseUrl);
  void dispatchEvent({
    kind: "review_rejected",
    nestId: params.nestId,
    subjectId: params.nodeId,
    actor: params.rejectedBy,
    message: `*${rejectCtx.label}* v${version} ${kind === "reject" ? "rejected" : "sent back for changes"} by ${params.rejectedBy}${params.note ? ` — "${params.note}"` : ""}`,
  });
  void notifyNestEvent(
    params.nestId,
    `:x: *${rejectCtx.label}* v${version} ${kind === "reject" ? "rejected" : "sent back for changes"} by ${params.rejectedBy} — "${params.note}"`,
    {
      status: "rejected",
      docTitle: rejectCtx.docTitle,
      path: rejectCtx.path,
      link: rejectCtx.link,
      actor: params.rejectedBy,
      version: version,
      note: params.note || null,
    },
    // Verdict emails the submitter directly (below), not the team inbox.
    { skipEmail: true },
  );

  // Email the submitter their verdict, unless they rejected it themselves.
  if (pending.requested_by?.includes("@") && pending.requested_by.toLowerCase() !== params.rejectedBy.toLowerCase()) {
    void sendEmailToRecipient(pending.requested_by, {
      status: "rejected",
      docTitle: rejectCtx.docTitle,
      path: rejectCtx.path,
      link: rejectCtx.link,
      actor: params.rejectedBy,
      version: version,
      note: params.note || null,
    }, { nestId: params.nestId });
  }

  void wakeProposer(params.nestId, params.nodeId, pending.id, "rejected", params.rejectedBy, params.deciderKeyId);

  // Verdict fan-out: submitter + watchers hear the rejection. Best-effort.
  await notifyReviewResolved({
    nestId: params.nestId,
    nodeId: params.nodeId,
    status: "rejected",
    resolvedBy: params.rejectedBy,
    requestedBy: pending.requested_by,
    reviewId: pending.id,
    label: rejectCtx.label,
  });

  // Approvals in Slack (PO-1762 C1, C2).
  surfacesReviewEvent({ type: "resolved", reviewId: pending.id, baseUrl: params.baseUrl });

  return (await getReviewRequest(pending.id))!;
}

export interface VersionResolution {
  status: string;
  resolvedBy: string;
  resolutionNote?: string;
  resolutionKind?: string;
}

/** The latest approve/reject decision per version, with its reason. node_versions
 *  carries the status only; the reviewer and note live on review_requests. */
export async function versionResolutions(nestId: string, nodeId: string): Promise<Map<number, VersionResolution>> {
  const rows = (await getDb().all(
    `SELECT version, status, resolved_by, resolution_note, resolution_kind
       FROM review_requests
      WHERE nest_id = ? AND node_id = ?
        AND status IN ('approved', 'rejected')
        AND resolved_by IS NOT NULL
      ORDER BY resolved_at DESC`,
    [nestId, nodeId],
  )) as Array<{
    version: number;
    status: string;
    resolved_by: string;
    resolution_note: string | null;
    resolution_kind: string | null;
  }>;
  const byVersion = new Map<number, VersionResolution>();
  for (const r of rows) {
    if (byVersion.has(r.version)) continue;
    byVersion.set(r.version, {
      status: r.status,
      resolvedBy: r.resolved_by,
      resolutionNote: r.resolution_note?.trim() || undefined,
      resolutionKind: r.status === "rejected" ? versions.verdictKind(r.resolution_kind) : undefined,
    });
  }
  return byVersion;
}

// ─── Cancel ─────────────────────────────────────────────────────────────

export async function cancelReview(params: {
  nestId: string;
  nodeId: string;
  cancelledBy: string;
  /** The caller already holds this node's write lock (updateNode: the
   *  document was marked rejected). The withdraw rights are checked all the
   *  same: holding the lock is not a permission. */
  underNodeLock?: boolean;
}): Promise<ReviewRequest | null> {
  // Same lock as approve/reject so a cancel can't interleave with an author
  // edit and release the lock while an edit is mid-write.
  const locked = <T>(fn: () => Promise<T>) => (params.underNodeLock ? fn() : withNodeWriteLock(nodeWriteKey(params.nestId, params.nodeId), fn));
  const cancelled = await locked(async () => {
    const db = getDb();

    const pending = (await db.get(
      "SELECT * FROM review_requests WHERE nest_id = ? AND node_id = ? AND status = 'pending' ORDER BY requested_at DESC LIMIT 1",
      [params.nestId, params.nodeId],
    )) as any;

    if (!pending) return null;

    // Withdrawing is the author's own undo, so the submitter always may.
    // Anyone else needs the rights they'd need to resolve it any other way.
    if (String(pending.requested_by).toLowerCase() !== params.cancelledBy.toLowerCase()) {
      const verdict = await canUserApprove(
        params.nestId,
        params.nodeId,
        params.cancelledBy,
        { requestedBy: pending.requested_by },
      );
      if (!verdict.allowed) {
        throw new ReviewRefusal("Only the submitter or a reviewer can withdraw this review", WITHDRAW_REFUSED);
      }
    }

    await closeReview(params.nestId, params.nodeId, pending, { status: "cancelled", by: params.cancelledBy }, { version: pending.version, status: "draft" });

    return (await getReviewRequest(pending.id))!;
  });
  // After every write, outside the lock, same as approve and reject.
  if (cancelled) void announceReviewChange(params.nestId, cancelled.requestedBy);
  // Approvals in Slack (PO-1762 C1): withdrawn, so reviewer DMs say so.
  if (cancelled) surfacesReviewEvent({ type: "resolved", reviewId: cancelled.id });
  return cancelled;
}

/**
 * Withdraw a pending review as the SYSTEM (Surfaces: the binding that
 * proposed it was paused, removed or uninstalled). Unlike cancelReview it
 * needs no person's rights and no proposer identity to still exist, so a
 * withdrawal can't be stranded by a deleted agent (security round 2, M2).
 *
 * Compare-and-set on this exact review id while still pending, under the
 * node lock approve/reject take: a review a person already decided is left
 * alone. Returns the review's submitter and node so the caller can discard
 * the draft, or null when there was nothing (left) to withdraw.
 */
export const SYSTEM_WITHDRAWER = "system:surfaces";

export async function withdrawReviewAsSystem(params: {
  nestId: string;
  reviewId: string;
  reason: string;
}): Promise<{ nodeId: string; version: number; requestedBy: string } | null> {
  const db = getDb();
  const row = (await db.get("SELECT node_id FROM review_requests WHERE id = ? AND nest_id = ?", [params.reviewId, params.nestId])) as
    | { node_id: string }
    | undefined;
  if (!row) return null;
  const withdrawn = await withNodeWriteLock(nodeWriteKey(params.nestId, row.node_id), async () => {
    const pending = (await db.get("SELECT * FROM review_requests WHERE id = ? AND nest_id = ? AND status = 'pending'", [params.reviewId, params.nestId])) as any;
    if (!pending) return null;
    const closed = await closeReview(
      params.nestId,
      String(pending.node_id),
      pending,
      { status: "cancelled", by: SYSTEM_WITHDRAWER, note: params.reason.slice(0, 200) },
      { version: Number(pending.version), status: "draft" },
    );
    if (!closed) return null;
    return { nodeId: String(pending.node_id), version: Number(pending.version), requestedBy: String(pending.requested_by) };
  });
  // After every write, outside the lock, same as approve and reject.
  if (withdrawn) void announceReviewChange(params.nestId, withdrawn.requestedBy);
  if (withdrawn) surfacesReviewEvent({ type: "resolved", reviewId: params.reviewId });
  return withdrawn;
}

// ─── Queue ──────────────────────────────────────────────────────────────

export async function getReviewQueue(params: {
  nestId?: string;
  nestIds?: string[];
  status?: ReviewRequestStatus | ReviewRequestStatus[];
  stewardEmail?: string;
  // SQL-level "requested by" filter (distinct from stewardEmail, which
  // post-filters by steward resolution). Used by /me/work to get an exact
  // COUNT of a caller's own pending requests in nests they can't otherwise
  // approve — a JS post-filter over one paginated page can't produce an
  // accurate total.
  requestedByEmail?: string;
  /** Only requests filed at this priority (My Work's urgent count). */
  priority?: ReviewRequestPriority;
  /** Only this document's requests (the review pane reading the one it shows). */
  nodeId?: string;
  limit?: number;
  offset?: number;
}): Promise<{ requests: ReviewRequest[]; total: number }> {
  const db = getDb();
  let whereClauses: string[] = [];
  const args: any[] = [];

  if (params.nestId) {
    whereClauses.push("nest_id = ?");
    args.push(params.nestId);
  }

  // Scope to a set of nests (the caller's visible nests, for the cross-nest
  // /me/work inbox). An empty set means "no visible nests" — short-circuit
  // rather than emit `IN ()`, which is invalid SQL and would otherwise scan
  // every nest before the caller filters them out anyway.
  if (params.nestIds) {
    if (params.nestIds.length === 0) return { requests: [], total: 0 };
    whereClauses.push(
      `nest_id IN (${params.nestIds.map(() => "?").join(",")})`,
    );
    args.push(...params.nestIds);
  }

  if (params.status) {
    const statuses = Array.isArray(params.status)
      ? params.status
      : [params.status];
    whereClauses.push(
      `status IN (${statuses.map(() => "?").join(",")})`,
    );
    args.push(...statuses);
  }

  if (params.requestedByEmail) {
    whereClauses.push("requested_by = ?");
    args.push(params.requestedByEmail);
  }

  if (params.priority) {
    whereClauses.push("priority = ?");
    args.push(params.priority);
  }

  if (params.nodeId) {
    whereClauses.push("node_id = ?");
    args.push(params.nodeId);
  }

  const where =
    whereClauses.length > 0 ? `WHERE ${whereClauses.join(" AND ")}` : "";

  // Number(): Postgres returns COUNT(*) as a string (bigint); coerce so
  // callers (e.g. /me/work's pagination.total) get a real number, not "3".
  const total = Number(
    (
      (await db.get(
        `SELECT COUNT(*) as c FROM review_requests ${where}`,
        args,
      )) as { c: number }
    ).c,
  );

  const limit = params.limit || 50;
  const offset = params.offset || 0;

  const rows = (await db.all(
    `SELECT * FROM review_requests ${where}
       ORDER BY
         CASE priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
         requested_at DESC
       LIMIT ? OFFSET ?`,
    [...args, limit, offset],
  )) as any[];

  // If filtering by steward email, post-filter by steward resolution.
  // Resolver reads node_tag_index directly — no tags argument needed.
  let requests = rows.map(rowToReviewRequest);
  if (params.stewardEmail) {
    // One steward query per nest on the page, not one per request.
    const byNest = new Map<string, string[]>();
    for (const r of requests) byNest.set(r.nestId, [...(byNest.get(r.nestId) ?? []), r.nodeId]);
    const stewardsByNest = new Map(
      await Promise.all(
        [...byNest].map(async ([nid, ids]) => [nid, await stewardRowsForNodes(nid, ids)] as const),
      ),
    );
    requests = requests.filter((r) =>
      (stewardsByNest.get(r.nestId)?.get(r.nodeId) ?? []).some(
        (s) => s.userEmail === params.stewardEmail,
      ),
    );
  }

  // Resolve human-facing document titles. The governance DB only stores
  // node ids like "nodes/api-rate-limits"; rendering those raw leaks the
  // storage path into the UI (CU bug — steward review queue showed
  // "nodes/TitleA" instead of "TitleA"). One node_index lookup per nest on
  // the page, for that page's ids only.
  const titleMapsByNest = new Map<string, Map<string, string>>();
  const nestIds = new Set(requests.map((r) => r.nestId));
  for (const nid of nestIds) {
    titleMapsByNest.set(
      nid,
      await buildTitleMap(nid, requests.filter((r) => r.nestId === nid).map((r) => r.nodeId)),
    );
  }
  requests = requests.map((r) => ({
    ...r,
    title: titleMapsByNest.get(r.nestId)?.get(r.nodeId) || undefined,
  }));

  return { requests, total };
}

export async function getReviewHistory(
  nestId: string,
  nodeId: string,
): Promise<ReviewRequest[]> {
  const db = getDb();
  const rows = (await db.all(
    "SELECT * FROM review_requests WHERE nest_id = ? AND node_id = ? ORDER BY requested_at DESC",
    [nestId, nodeId],
  )) as any[];
  return rows.map(rowToReviewRequest);
}

export async function getPendingReview(
  nestId: string,
  nodeId: string,
): Promise<ReviewRequest | null> {
  const db = getDb();
  const row = (await db.get(
    "SELECT * FROM review_requests WHERE nest_id = ? AND node_id = ? AND status = 'pending' ORDER BY requested_at DESC LIMIT 1",
    [nestId, nodeId],
  )) as any;
  return row ? rowToReviewRequest(row) : null;
}

// ─── Deletion Requests ──────────────────────────────────────────────────
// Deleting a node is write-tier, so a reader/editor without that tier flags it
// here with a reason and a writer resolves it from the queue. Separate rows
// from review_requests on purpose: a flagged node is NOT under review, and
// reusing that table would lock it against edits and surface it in the
// content-review feed. Honouring a request deletes the node, which purges the
// row via NODE_KEYED_TABLES; declining keeps it with the resolver's note.

/**
 * "nest_archive" is an editor asking for the nest to be ARCHIVED rather than
 * destroyed (CU-wdqcpzy80h). It rides this table because the request, queue,
 * notification, decline and withdraw paths are identical to a deletion's — only
 * what honouring it does differs, in one branch of the resolve route. The
 * column is plain TEXT with no CHECK, so the extra value needs no migration.
 */
export type DeletionTargetType =
  | "document"
  | "folder"
  | "nest"
  | "nest_archive";

/** True for the two whole-nest targets — same label, same admin gate. */
export function isNestTarget(t: DeletionTargetType): boolean {
  return t === "nest" || t === "nest_archive";
}

export interface DeletionRequest {
  id: string;
  nestId: string;
  /** The target: a node id, a folder path ("api/limits"), or the nest id.
   *  `targetType` says which — one column, one code path for all three. */
  nodeId: string;
  targetType: DeletionTargetType;
  title?: string;
  requestedBy: string;
  reason: string;
  status: "pending" | "declined";
  createdAt: string;
  resolvedBy?: string;
  resolvedAt?: string;
  resolutionNote?: string;
}

/** Human label for a target, used in the queue, inbox rows and emails. */
export async function deletionTargetTitle(
  request: Pick<DeletionRequest, "nestId" | "nodeId" | "targetType">,
  titles?: Map<string, string>,
): Promise<string> {
  if (request.targetType === "folder") return prettyFolderPath(request.nodeId);
  if (isNestTarget(request.targetType)) return await nestName(request.nestId);
  return (
    titles?.get(request.nodeId) ||
    (await titleForNode(request.nestId, request.nodeId))
  );
}

/** Emails of the people who can action a deletion: the nest owner plus
 *  owner/admin collaborators. Mirrors the UI's `canManage` — the tier that
 *  sees the Delete affordance is the tier that gets told about a request. */
export async function nestAdminEmails(nestId: string): Promise<string[]> {
  const db = getDb();
  const rows = (await db.all(
    `SELECT u.email FROM nests n JOIN users u ON u.id = n.user_id WHERE n.id = ?
     UNION
     SELECT u.email FROM nest_collaborators nc JOIN users u ON u.id = nc.user_id
      WHERE nc.nest_id = ? AND nc.permission IN ('owner', 'admin')`,
    [nestId, nestId],
  )) as Array<{ email: string }>;
  return [...new Set(rows.map((r) => r.email.toLowerCase()))];
}

/** Inbox rows for /me/work. Best-effort by contract, like every other
 *  notification path here — a delivery failure must never fail the action. */
export async function inboxInsert(
  nestId: string,
  recipients: string[],
  kind: string,
  subjectId: string,
  message: string,
): Promise<void> {
  const db = getDb();
  const now = new Date().toISOString();
  for (const email of recipients) {
    try {
      await insertNotification({ nestId, userEmail: email, kind, subjectId, message, createdAt: now });
    } catch (err) {
      console.error(`[notify] ${kind} inbox insert failed`, nestId, email, err);
    }
  }
}

/**
 * Notification context for any target kind. Documents keep buildDocContext's
 * title + folder + deep link; a folder or nest has no document to describe, so
 * the label is the path / nest name and the link points at the nest.
 */
async function deletionTargetContext(
  request: DeletionRequest,
  baseUrl?: string,
): Promise<{
  noun: string;
  label: string;
  docTitle: string;
  path: string;
  link: string;
}> {
  if (request.targetType === "document") {
    const ctx = await buildDocContext(request.nestId, request.nodeId, baseUrl);
    return { noun: "document", ...ctx };
  }
  const name = await nestName(request.nestId);
  const label =
    request.targetType === "folder"
      ? prettyFolderPath(request.nodeId)
      : name;
  return {
    noun: request.targetType === "nest_archive" ? "nest" : request.targetType,
    label,
    docTitle: label,
    path: name,
    link: baseUrl
      ? `${baseUrl}/?nest=${encodeURIComponent(request.nestId)}`
      : "",
  };
}

/**
 * Tell the nest admins a document was flagged: inbox row, Slack/Teams (via
 * both the connector table and the digest), and a direct email. The requester
 * is skipped — they know, they asked.
 */
async function notifyDeletionRequested(
  request: DeletionRequest,
  baseUrl?: string,
): Promise<void> {
  try {
    const ctx = await deletionTargetContext(request, baseUrl);
    // A nest_archive request is an ask to ARCHIVE, not delete (CU-wdqcpzy80h) —
    // the notification has to say so, mirroring the "archived" vs "deleted"
    // verb split notifyDeletionResolved already makes for the verdict.
    const isArchiveRequest = request.targetType === "nest_archive";
    const line = isArchiveRequest
      ? `Archive requested for ${ctx.noun} *${ctx.label}* by ${request.requestedBy} — "${request.reason}"`
      : `Deletion requested for ${ctx.noun} *${ctx.label}* by ${request.requestedBy} — "${request.reason}"`;
    const admins = (await nestAdminEmails(request.nestId)).filter(
      (e) => e !== request.requestedBy.toLowerCase(),
    );

    await inboxInsert(
      request.nestId,
      admins,
      "deletion_requested",
      request.id,
      isArchiveRequest
        ? `${ctx.noun} "${ctx.docTitle}" was requested to be archived by ${request.requestedBy} — "${request.reason}"`
        : `${ctx.noun === "document" ? "" : `${ctx.noun} `}"${ctx.docTitle}" was flagged for deletion by ${request.requestedBy} — "${request.reason}"`,
    );

    void dispatchEvent({
      kind: "deletion_requested",
      nestId: request.nestId,
      subjectId: request.nodeId,
      actor: request.requestedBy,
      message: line,
    });
    void notifyNestEvent(
      request.nestId,
      `:wastebasket: ${line}`,
      {
        status: "deletion_requested",
        docTitle: ctx.docTitle,
        path: ctx.path,
        link: ctx.link,
        actor: request.requestedBy,
        note: request.reason,
      },
      // The admins are emailed directly below; don't also hit the shared
      // NOTIFY_EMAIL_TO team inbox with the same event.
      { skipEmail: true },
    );
    if (admins.length > 0) {
      void sendEmailToRecipient(admins, {
        status: "deletion_requested",
        docTitle: ctx.docTitle,
        path: ctx.path,
        link: ctx.link,
        actor: request.requestedBy,
        note: request.reason,
      }, { nestId: request.nestId });
    }
  } catch (err) {
    console.error(
      "[notify] deletion request fan-out failed",
      request.nestId,
      request.nodeId,
      err,
    );
  }
}

/**
 * Tell the requester the verdict — the only way they learn it, since an
 * honoured request takes the document (and its row) with it. `docTitle` is
 * passed in because on the delete path the node is already gone by now.
 */
export async function notifyDeletionResolved(params: {
  nestId: string;
  nodeId: string;
  docTitle: string;
  outcome: "deleted" | "declined";
  requestedBy: string;
  resolvedBy: string;
  requestId: string;
  targetType?: DeletionTargetType;
  note?: string;
  baseUrl?: string;
}): Promise<void> {
  try {
    const { outcome, resolvedBy, note } = params;
    // Honouring a nest_archive request archives rather than destroys, so the
    // verdict has to say so — the requester is told what actually happened.
    const archivedInstead =
      outcome === "deleted" && params.targetType === "nest_archive";
    // A nest_archive request turned down is a "no" to an ARCHIVE ask, not a
    // deletion — the rejection verdict has to say so too, mirroring the split
    // notifyDeletionRequested already makes on the request side.
    const isArchiveRequest = params.targetType === "nest_archive";
    const verb = archivedInstead
      ? "archived"
      : outcome === "deleted"
        ? "deleted"
        : isArchiveRequest
          ? "declined the archive request for"
          : "rejected the deletion of";
    const line = `${resolvedBy} ${verb} *${params.docTitle}*${note ? ` — "${note}"` : ""}`;
    const recipient = params.requestedBy.toLowerCase();

    // The "requested" inbox row(s) this resolves are done being actionable —
    // clear them for every admin who got one, not just whoever clicked
    // approve/decline, so the ask doesn't keep reading as still-open.
    await markNotificationsReadBySubject(params.requestId, "deletion_requested");

    // An honoured NEST deletion has no inbox row to write: notifications are
    // nest-scoped and cascade with the nest that just went away. Email and the
    // connectors carry that verdict instead — they aren't rows.
    const canInbox = !(params.targetType === "nest" && outcome === "deleted");

    // Nothing to tell someone about their own click.
    if (canInbox && recipient !== resolvedBy.toLowerCase()) {
      await inboxInsert(
        params.nestId,
        [recipient],
        `deletion_${outcome}`,
        params.requestId,
        outcome === "deleted"
          ? `"${params.docTitle}" was ${archivedInstead ? "archived" : "deleted"} by ${resolvedBy} — your request was accepted`
          : `Your ${isArchiveRequest ? "archive" : "deletion"} request for "${params.docTitle}" was rejected by ${resolvedBy}${note ? ` — "${note}"` : ""}`,
      );
    }

    void dispatchEvent({
      kind: `deletion_${outcome}`,
      nestId: params.nestId,
      subjectId: params.nodeId,
      actor: resolvedBy,
      message: line,
    });
    void notifyNestEvent(
      params.nestId,
      `${outcome === "deleted" ? ":wastebasket:" : ":no_entry_sign:"} ${line}`,
      undefined,
      // Verdict emails the requester directly (below), not the team inbox.
      { skipEmail: true },
    );
    if (recipient !== resolvedBy.toLowerCase()) {
      // A deleted document has no link left to offer — the nest does.
      const link = params.baseUrl
        ? `${params.baseUrl}/?nest=${encodeURIComponent(params.nestId)}`
        : "";
      void sendEmailToRecipient(recipient, {
        // The email has to agree with the inbox row and the channel line above:
        // an honoured archive is not a deletion, and the deletion template says
        // the nest is gone.
        status: archivedInstead
          ? "deletion_archived"
          : outcome === "deleted"
            ? "deletion_deleted"
            : "deletion_declined",
        docTitle: params.docTitle,
        path: params.nestId,
        link: outcome === "deleted" ? link : undefined,
        actor: resolvedBy,
        note: note || null,
      }, { nestId: params.nestId });
    }
  } catch (err) {
    console.error(
      "[notify] deletion verdict fan-out failed",
      params.nestId,
      params.nodeId,
      err,
    );
  }
}

export async function requestDeletion(params: {
  nestId: string;
  /** Node id, folder path, or nest id — see `targetType`. */
  nodeId: string;
  targetType?: DeletionTargetType;
  requestedBy: string;
  reason: string;
  /** Request origin, for building the notification's document link. */
  baseUrl?: string;
}): Promise<DeletionRequest> {
  const db = getDb();
  const targetType = params.targetType || "document";
  const noun =
    targetType === "document" ? "node" : targetType === "folder" ? "folder" : "nest";
  // A nest and a nest_archive request target the same nest id and can both be
  // open, so the clash message has to name which one is already there.
  const kind =
    targetType === "nest_archive" ? "An archive request" : "A deletion request";
  const existing = await db.get(
    "SELECT id FROM deletion_requests WHERE nest_id = ? AND node_id = ? AND target_type = ? AND status = 'pending'",
    [params.nestId, params.nodeId, targetType],
  );
  if (existing) {
    throw new ConflictError(`${kind} is already pending for this ${noun}`);
  }
  // Refused when asked rather than later at approval: a required file, or a
  // required folder alone, under enforced structure rules.
  if (targetType === "document" || targetType === "folder") {
    const { storage } = await engineCache.get(params.nestId);
    await assertDeletionRequestable(storage, targetType, params.nodeId);
  }

  const id = uuid();
  try {
    await db.run(
      `INSERT INTO deletion_requests (id, nest_id, node_id, target_type, requested_by, reason)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        id,
        params.nestId,
        params.nodeId,
        targetType,
        params.requestedBy,
        params.reason,
      ],
    );
  } catch (err) {
    // The partial unique index is the backstop for two concurrent flags racing
    // past the check above — same answer as the check, not a 500. Log first:
    // any OTHER insert failure (FK, connection drop) would otherwise be
    // reported to the user as a misleading "already pending".
    console.error(
      "[deletion] request insert failed",
      params.nestId,
      params.nodeId,
      err,
    );
    throw new ConflictError(`${kind} is already pending for this ${noun}`);
  }
  const request = (await getDeletionRequest(id))!;
  await notifyDeletionRequested(request, params.baseUrl);
  return request;
}

/** The node's most recent request, whatever its state. Drives the document
 *  badge: pending hides the flag affordance, declined tells the person who
 *  asked what the answer was — without it a decline is silent. */
export async function getLatestDeletionRequest(
  nestId: string,
  nodeId: string,
): Promise<DeletionRequest | null> {
  const db = getDb();
  const row = (await db.get(
    `SELECT * FROM deletion_requests WHERE nest_id = ? AND node_id = ?
       ORDER BY created_at DESC LIMIT 1`,
    [nestId, nodeId],
  )) as any;
  return row ? rowToDeletionRequest(row) : null;
}

export async function getDeletionRequest(
  id: string,
): Promise<DeletionRequest | null> {
  const db = getDb();
  // A Memory digest (target_type document_archive) is decided line by line on
  // its own route (src/memory), never declined or withdrawn as one request.
  const row = (await db.get(
    "SELECT * FROM deletion_requests WHERE id = ? AND target_type <> 'document_archive'",
    [id],
  )) as any;
  return row ? rowToDeletionRequest(row) : null;
}

export async function listDeletionRequests(params: {
  nestId?: string;
  /** Cross-nest scope for the /me/work inbox — the caller's visible nests. */
  nestIds?: string[];
  /** "all" returns pending + declined — one call for a client that badges
   *  both states (a declined flag is how the requester learns the answer). */
  status?: "pending" | "declined" | "all";
}): Promise<DeletionRequest[]> {
  const db = getDb();
  const status = params.status || "pending";
  // Memory digests are listed by src/memory (their lines, their reviewer).
  const where: string[] = ["target_type <> 'document_archive'"];
  const args: any[] = [];
  if (params.nestId) {
    where.push("nest_id = ?");
    args.push(params.nestId);
  }
  if (params.nestIds) {
    // Empty set = no visible nests. Short-circuit rather than emit `IN ()`.
    if (params.nestIds.length === 0) return [];
    where.push(`nest_id IN (${params.nestIds.map(() => "?").join(",")})`);
    args.push(...params.nestIds);
  }
  if (status !== "all") {
    where.push("status = ?");
    args.push(status);
  }
  const rows = (await db.all(
    `SELECT * FROM deletion_requests${
      where.length ? ` WHERE ${where.join(" AND ")}` : ""
    } ORDER BY created_at DESC`,
    args,
  )) as any[];
  if (rows.length === 0) return [];
  // Same reason the review queue resolves titles: the DB only stores node ids
  // like "nodes/api-rate-limits", and rendering those raw leaks storage paths.
  // One title map per nest — the queue can span nests via nestIds. Folder and
  // nest targets resolve their own label (no document to look up).
  const titlesByNest = new Map<string, Map<string, string>>();
  for (const nid of new Set(rows.map((r) => r.nest_id as string))) {
    titlesByNest.set(nid, await buildTitleMap(nid));
  }
  const out: DeletionRequest[] = [];
  for (const r of rows) {
    const request = rowToDeletionRequest(r);
    out.push({
      ...request,
      title: await deletionTargetTitle(request, titlesByNest.get(r.nest_id)),
    });
  }
  return out;
}

/**
 * Drop a request that was honoured. A document's row is purged with the rest
 * of its node-keyed rows by deleteNode, and a nest's cascades with the nest —
 * a folder is neither, so its row is removed here. Same end state for all
 * three: an honoured request leaves the queue rather than lingering resolved.
 */
export async function dropDeletionRequest(id: string): Promise<void> {
  await getDb().run("DELETE FROM deletion_requests WHERE id = ?", [id]);
}

/** Withdraw a pending deletion request. Only the original requester may do so.
 *  Returns null if the request doesn't exist, isn't pending, or belongs to
 *  another user. The row is deleted — unlike decline, there's no verdict to
 *  record when someone changes their own mind. */
export async function withdrawDeletionRequest(params: {
  nestId: string;
  id: string;
  withdrawnBy: string;
}): Promise<DeletionRequest | null> {
  const db = getDb();
  const pending = await getDeletionRequest(params.id);
  if (
    !pending ||
    pending.nestId !== params.nestId ||
    pending.status !== "pending" ||
    pending.requestedBy.toLowerCase() !== params.withdrawnBy.toLowerCase()
  ) {
    return null;
  }
  await db.run("DELETE FROM deletion_requests WHERE id = ?", [params.id]);
  return pending;
}

/** Decline a pending request, keeping the row (and the note) as the record.
 *  Returns null when it is already resolved or belongs to another nest. */
export async function declineDeletion(params: {
  nestId: string;
  id: string;
  declinedBy: string;
  note: string;
  /** Request origin, for building the notification's document link. */
  baseUrl?: string;
}): Promise<DeletionRequest | null> {
  const db = getDb();
  const pending = await getDeletionRequest(params.id);
  if (!pending || pending.nestId !== params.nestId || pending.status !== "pending") {
    return null;
  }
  // The read above and this write aren't atomic, so two declines can both pass
  // it — the `status = 'pending'` predicate lets exactly one through. Without
  // checking `changes`, the loser would also notify, telling the requester it
  // was declined by the wrong admin with the wrong note.
  const { changes } = await db.run(
    `UPDATE deletion_requests
       SET status = 'declined', resolved_by = ?, resolved_at = ${nowExpr(db)},
           resolution_note = ?
     WHERE id = ? AND status = 'pending'`,
    [params.declinedBy, params.note, params.id],
  );
  if (changes === 0) return null;
  const declined = await getDeletionRequest(params.id);
  if (declined) {
    await notifyDeletionResolved({
      nestId: params.nestId,
      nodeId: declined.nodeId,
      docTitle: await deletionTargetTitle(declined),
      outcome: "declined",
      requestedBy: declined.requestedBy,
      resolvedBy: params.declinedBy,
      requestId: declined.id,
      targetType: declined.targetType,
      note: params.note,
      baseUrl: params.baseUrl,
    });
  }
  return declined;
}

function rowToDeletionRequest(row: any): DeletionRequest {
  return {
    id: row.id,
    nestId: row.nest_id,
    nodeId: row.node_id,
    targetType: (row.target_type || "document") as DeletionTargetType,
    requestedBy: row.requested_by,
    reason: row.reason,
    status: row.status,
    createdAt: row.created_at,
    resolvedBy: row.resolved_by || undefined,
    resolvedAt: row.resolved_at || undefined,
    resolutionNote: row.resolution_note || undefined,
  };
}

// ─── Permission Check ───────────────────────────────────────────────────
// Single source of truth lives in stewardship-service (with owner-cannot-approve
// separation-of-duties enforcement). Re-exported here for call-site compatibility.
export { canUserApprove };

// ─── Helpers ────────────────────────────────────────────────────────────

async function getReviewRequest(id: string): Promise<ReviewRequest | null> {
  const db = getDb();
  const row = (await db.get(
    "SELECT * FROM review_requests WHERE id = ?",
    [id],
  )) as any;
  return row ? rowToReviewRequest(row) : null;
}

function rowToReviewRequest(row: any): ReviewRequest {
  return {
    id: row.id,
    nestId: row.nest_id,
    nodeId: row.node_id,
    version: row.version,
    requestedBy: row.requested_by,
    requestedAt: row.requested_at,
    requestNote: row.request_note || undefined,
    status: row.status,
    resolvedBy: row.resolved_by || undefined,
    resolvedAt: row.resolved_at || undefined,
    resolutionNote: row.resolution_note || undefined,
    resolutionKind: row.status === "rejected" ? versions.verdictKind(row.resolution_kind) : undefined,
    priority: row.priority,
    ...(row.run_id ? { runId: row.run_id } : {}),
    escalationLevel: Number(row.escalation_level ?? 0),
    escalatedAt: row.escalated_at || undefined,
  };
}
