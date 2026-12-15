/**
 * Approvals in a DM (PO-1762): review-service and the SLA loop tell
 * Surfaces when a review is requested, decided, withdrawn, moved to a new
 * version or escalated. Surface-neutral: governance never names Slack or
 * Teams. Kept tiny so governance can import it statically: the approval
 * service is loaded only when Surfaces is on, and the work runs in
 * the background, tracked, so it never slows down or fails the action that
 * raised it (PRD E3).
 */
import { surfacesEnabled } from "./flags.js";
import { track } from "./services/work.js";

export type ReviewDmEvent =
  /** A document was submitted for review (A1). */
  | { type: "requested"; reviewId: string; baseUrl?: string }
  /** Approved, sent back, rejected or withdrawn, from anywhere (C1, C2). */
  | { type: "resolved"; reviewId: string; baseUrl?: string }
  /** The author edited the submission: the same review is now on a newer version (B2). */
  | { type: "moved"; reviewId: string }
  /** The SLA escalated the review to these people (A6). */
  | { type: "escalated"; reviewId: string; recipients: string[] };

/**
 * Fire and forget. Called after the node lock is released. Never throws:
 * the review action that raised it has already happened, and nothing here
 * may turn it into an error (async failures are caught by `track`).
 */
export function surfacesReviewEvent(evt: ReviewDmEvent): void {
  try {
    if (!surfacesEnabled()) return;
    track(
      import("./services/approval-dm-service.js").then((m) => m.handleReviewEvent(evt)),
      `approval dm ${evt.type}`,
    );
  } catch (err) {
    console.error(`[surfaces] approval dm ${evt.type} not started: ${err instanceof Error ? err.name : "error"}`);
  }
}
