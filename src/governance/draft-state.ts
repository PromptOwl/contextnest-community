/**
 * What a write left behind, and the optional "send it to review" step: one
 * path for every write that offers `submit_review` (table rows, node PATCH
 * from a live view or anywhere else).
 */
import * as versions from "./version-service.js";
import * as reviews from "./review-service.js";
import { isStewardshipEnabled } from "../nests/service.js";
import type { ClientMetadata } from "../shared/client-metadata.js";

export type WriteState = "published" | "draft";

/** "published" when `version` is the node's approved version, else "draft". */
export async function writeStateOf(nestId: string, nodeId: string, version: number): Promise<WriteState> {
  return (await versions.getApprovedVersion(nestId, nodeId)) === version ? "published" : "draft";
}

/**
 * The state of the version a write produced and, when the caller asked and
 * the nest reviews, the review it is in: the author's own open review (which
 * the write was repointed into) or a new one. The write has already landed,
 * so a failed submission is reported beside it, never as a failed write.
 */
export async function submitDraftIfAsked(i: {
  nestId: string;
  nodeId: string;
  version: number;
  ask: boolean;
  requestedBy: string;
  note?: string;
  baseUrl?: string;
  client?: ClientMetadata;
}): Promise<{ state: WriteState; review_id?: string; review_error?: string }> {
  const state = await writeStateOf(i.nestId, i.nodeId, i.version);
  if (state !== "draft" || !i.ask || !(await isStewardshipEnabled(i.nestId))) return { state };
  const pending = await reviews.getPendingReview(i.nestId, i.nodeId);
  if (pending) return { state, review_id: pending.id };
  try {
    const request = await reviews.submitForReview({
      nestId: i.nestId,
      nodeId: i.nodeId,
      version: i.version,
      requestedBy: i.requestedBy,
      note: i.note,
      baseUrl: i.baseUrl,
      client: i.client,
    });
    return { state, review_id: request.id };
  } catch (err) {
    return { state, review_error: err instanceof Error ? err.message : String(err) };
  }
}
