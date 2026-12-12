/**
 * The one set of words for where a document stands and what a reviewer does
 * to it (community glossary). Every screen that names a status or the publish
 * verb reads it from here, so the document page, Documents, the Board, My
 * Drafts, My Work, the Stream and Home never disagree (#768 walk-through W-1
 * to W-3: "Pending Review", "In review" and "Draft" for one state; "Approve"
 * beside "Publish"; "Rejected" for a change that was only sent back).
 *
 * Mirrors decideDisplayStatus (src/governance/version-service.ts): a draft
 * or pending doc keeps serving its last approved version, if it has one.
 */
export interface LifecycleHintContext {
  /** Submitter of the open review (GET /nodes/:id `pendingReviewBy`). */
  submittedBy?: string | null;
  /** Nest has stewardship on — drafts go through review to go live. */
  stewardship?: boolean;
  /** The draft's last review was sent back for changes. */
  sentBack?: boolean;
}

/** How a closed review ended: sent back for changes (the default, and what a
 *  NULL kind means) or declined for good. */
export type ResolutionKind = "changes" | "reject";

/** The verb on every decision button that publishes a draft under review. */
export const PUBLISH = "Publish";

const STATUS_WORD: Record<string, string> = {
  draft: "Draft",
  pending_review: "In review",
  // The legacy approved state keeps its own word: a Board groups both, and two
  // columns may not share a heading.
  approved: "Approved",
  published: "Published",
  rejected: "Rejected",
  external_edit_pending: "External Edit",
};

/**
 * The status word for a document. A send-back is not a status: the document
 * is a draft again, and its last review ended "changes" (PO-1723 EX-1). So a
 * draft whose last review was sent back reads "Sent back"; `rejected` is only
 * ever a reject for good and reads "Rejected" (glossary; #768 W-3, W2-1).
 * Pass `kind` from GET /nodes/:id `resolutionKind`, a stream item's
 * `rejection.kind`, or My Drafts' `sent_back`.
 */
export function statusWord(status: string, kind?: ResolutionKind | null): string {
  if (isSentBack(status, kind)) return SENT_BACK;
  return STATUS_WORD[status] ?? status.replace(/_/g, " ");
}

/** A draft whose last review asked for changes: the one test for "Sent back"
 *  (badge word, badge colour, hint, the not-waiting card). */
export function isSentBack(status: string | null | undefined, kind: string | null | undefined): boolean {
  return status === "draft" && kind === "changes";
}

/** A request for changes, as the author's lists and badges name it. */
const SENT_BACK = "Sent back";

/** How a review ended without publishing, as one word: "Sent back" for a
 *  request for changes (and a NULL kind), "Rejected" for a reject for good. */
export function verdictWord(kind: string | null | undefined): string {
  return kind === "reject" ? "Rejected" : SENT_BACK;
}

/** The statuses a person can filter or group documents by, in their words. */
export const STATUS_FILTER_WORDS: Record<string, string> = {
  draft: statusWord("draft"),
  pending_review: statusWord("pending_review"),
  published: statusWord("published"),
  rejected: statusWord("rejected"),
};

/** A Stream line's verb for a change that was not published: "had a change
 *  sent back on" / "had a change rejected on" (Home and the nest Stream). */
export function verdictActivity(kind: ResolutionKind | null | undefined): string {
  return `had a change ${verdictWord(kind).toLowerCase()} on`;
}

/** "Published by Rita": how the history and the Stream name a publish, the
 *  same words the publish writes into the history (#768 W3-2). */
export function publishedLine(by: string): string {
  return `Published by ${by}`;
}

/** "Sent back by Rita" / "Rejected by Rita": the same words as the badges. */
export function verdictLine(kind: ResolutionKind | null | undefined, by: string): string {
  return `${verdictWord(kind)} by ${by}`;
}

const STILL_SERVING = "Readers and AI keep seeing the last published version, if there is one.";

export function lifecycleStatusHint(status: string, ctx: LifecycleHintContext = {}): string {
  switch (status) {
    case "draft":
      if (ctx.sentBack) return "Sent back by a reviewer. Read their note, edit, and submit again.";
      return ctx.stewardship
        ? `Draft — not published yet. Submit for review to send it to a reviewer. ${STILL_SERVING}`
        : `Draft — not published yet. ${STILL_SERVING}`;
    case "pending_review":
      return `Submitted for review${ctx.submittedBy ? ` by ${ctx.submittedBy}` : ""} — waiting for a reviewer to publish it or send it back. ${STILL_SERVING}`;
    case "approved":
    case "published":
      return "Published. This version is what readers and AI see.";
    case "rejected":
      return "Rejected by a reviewer for good. To try again, start a new review.";
    case "external_edit_pending":
      return "Changed outside the app (CLI, MCP or sync). Review the incoming edit to accept or discard it.";
    default:
      return "";
  }
}
