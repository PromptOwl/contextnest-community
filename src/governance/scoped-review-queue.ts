/**
 * A nest's review queue as a document or tag steward sees it (rollup 4
 * walk-through 2, B-2).
 *
 * Such a steward reaches the nest like a share holder (red team R-2): the nest
 * itself was not given to them, so the nest-wide queue is not theirs. They see
 * a request when they may decide it (the same canUserApproveMany check approve
 * runs) or when they filed it. One rule for the nest's queue route and for My
 * Work.
 */
import { getReviewQueue } from "./review-service.js";
import { canUserApproveMany } from "./stewardship-service.js";
import type { ReviewRequestStatus } from "./types.js";

/** How many of a nest's requests the narrowing looks through: a steward's
 *  documents are a few among them. */
const SCAN = 1000;

export async function scopedReviewQueue(params: {
  nestId: string;
  email: string;
  status?: ReviewRequestStatus;
  nodeId?: string;
  /** Leave out the caller's own requests (My Work lists them as waiting). */
  othersOnly?: boolean;
}) {
  const me = params.email.toLowerCase();
  const { requests } = await getReviewQueue({
    nestId: params.nestId,
    status: params.status ?? "pending",
    ...(params.nodeId ? { nodeId: params.nodeId } : {}),
    limit: SCAN,
  });
  const verdicts = await canUserApproveMany(params.nestId, requests.map((r) => r.nodeId), params.email);
  const own = (r: (typeof requests)[number]) => r.requestedBy.toLowerCase() === me;
  const decides = (r: (typeof requests)[number]) => !own(r) && !!verdicts.get(r.nodeId)?.allowed;
  return {
    requests: requests.filter((r) => decides(r) || (!params.othersOnly && own(r))),
    verdicts,
  };
}
