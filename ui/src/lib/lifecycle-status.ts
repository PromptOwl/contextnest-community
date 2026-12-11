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
  rejected: "Sent back",
  external_edit_pending: "External Edit",
};

/**
 * The status word for a document. `rejected` is the stored word for both
 * ways a review closes without publishing; only a reject for good reads
 * "Rejected", a request for changes reads "Sent back".
 */
export function statusWord(status: string, kind?: ResolutionKind | null): string {
  if (status === "rejected" && kind === "reject") return "Rejected";
  return STATUS_WORD[status] ?? status.replace(/_/g, " ");
}

/** The statuses a person can filter or group documents by, in their words. */
export const STATUS_FILTER_WORDS: Record<string, string> = {
  draft: statusWord("draft"),
  pending_review: statusWord("pending_review"),
  published: statusWord("published"),
  rejected: statusWord("rejected"),
};

/** "Changes requested by Rita" / "Rejected by Rita": the history's words. */
export function verdictLine(kind: ResolutionKind | null | undefined, by: string): string {
  return `${kind === "reject" ? "Rejected" : "Changes requested"} by ${by}`;
}

const STILL_SERVING = "Readers and AI keep seeing the last published version, if there is one.";

export function lifecycleStatusHint(status: string, ctx: LifecycleHintContext = {}): string {
  switch (status) {
    case "draft":
      return ctx.stewardship
        ? `Draft — not published yet. Submit for review to send it to a reviewer. ${STILL_SERVING}`
        : `Draft — not published yet. ${STILL_SERVING}`;
    case "pending_review":
      return `Submitted for review${ctx.submittedBy ? ` by ${ctx.submittedBy}` : ""} — waiting for a reviewer to publish it or send it back. ${STILL_SERVING}`;
    case "approved":
    case "published":
      return "Published. This version is what readers and AI see.";
    case "rejected":
      return "Sent back by a reviewer. Read their note, edit, and submit again.";
    case "external_edit_pending":
      return "Changed outside the app (CLI, MCP or sync). Review the incoming edit to accept or discard it.";
    default:
      return "";
  }
}
