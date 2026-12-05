/**
 * What a review decision changes, in one place (PO-1629 follow-up,
 * 2026-12-05). A decision in Stream, the review pane or the document drops
 * one item from "Needs your decision", so every count of it goes stale at
 * once: the nest's Stream page and badge (under keys.nestStream), the review
 * queue the Documents header counts, external edits, deletion requests, the
 * document list, and My Work with the Home rail (under keys.myWorkAll).
 * Invalidating them together is what keeps the old number from staying on
 * screen until a reload.
 */
import type { QueryClient } from "@tanstack/react-query";
import { keys } from "./queries";

export function refreshAfterDecision(qc: QueryClient, nestId: string): Promise<unknown> {
  return Promise.all(
    [
      keys.nestStream(nestId),
      keys.reviewQueue(nestId, "pending"),
      keys.externalEdits(nestId),
      [...keys.nest(nestId), "deletion-requests"],
      keys.nodes(nestId),
      keys.myWorkAll(),
    ].map((queryKey) => qc.invalidateQueries({ queryKey })),
  );
}
