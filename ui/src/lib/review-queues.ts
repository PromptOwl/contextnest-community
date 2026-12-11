/** The four queues of the My Work review workspace. Pure. */
import type { HomeDecision, MyDraft, WorkItem } from "./api";

export type ReviewQueueKey = "review" | "sent_back" | "drafts" | "mine";

/** A draft a reviewer sent back for changes lives in Sent back; the rest,
 *  including one rejected for good, in Drafts (glossary; #768 W2-1). */
export function splitDrafts(drafts: readonly MyDraft[]) {
  return {
    sentBack: drafts.filter((d) => d.sent_back === true),
    drafts: drafts.filter((d) => d.sent_back !== true),
  };
}

/** Whether My Work should open on Sent back instead of an empty Needs your
 *  decision (#768 W-10): only after the inbox loaded successfully with nothing
 *  waiting — never while it is loading or after it failed, where the Retry
 *  card must stay (EX-34, PO-1839) — and never over the person's own choice. */
export function opensOnSentBack(s: {
  chosen: boolean;
  loading: boolean;
  failed: boolean;
  draftsLoaded: boolean;
  paneOpen: boolean;
  queue: ReviewQueueKey;
  waiting: number;
  sentBack: number;
}): boolean {
  if (s.chosen || s.loading || s.failed || !s.draftsLoaded || s.paneOpen) return false;
  return s.queue === "review" && s.waiting === 0 && s.sentBack > 0;
}

/** Only the reviews whose version is still the newest. A server that doesn't
 *  say counts as up to date. Outdated rows are not selectable either. */
export function upToDateReviews(items: readonly WorkItem[]): WorkItem[] {
  return items.filter((w) => w.type === "review" && w.up_to_date !== false);
}

/** "nodes/ontology/core/x" → ["ontology", "core"]. */
export function crumbFolders(nodeId: string): string[] {
  const parts = nodeId.split("/");
  if (parts[0] === "nodes") parts.shift();
  return parts.slice(0, -1);
}

/** The Needs your decision queue's count across every page: the server's waiting-on-me
 *  total includes the open mentions, so they come off. */
export function reviewQueueTotal(waitingOnMeTotal: number | undefined, pageTotal: number, mentions: number): number {
  return Math.max(0, (waitingOnMeTotal ?? pageTotal) - mentions);
}

export interface OutsideEditsInNest {
  nest_id: string;
  nest_name: string;
  count: number;
}

/**
 * Edits made outside the app that wait on the viewer, per nest, in the order
 * their nests first appear (the server's newest-first). They are decided only
 * in the nest's Stream, so My Work names them in one line under its queue
 * rather than listing them: the queue plus this line is Home's count.
 */
export function outsideEditsByNest(
  decisions: readonly HomeDecision[] | undefined,
  inNest: (nestId: string) => boolean = () => true,
): OutsideEditsInNest[] {
  const byNest = new Map<string, OutsideEditsInNest>();
  for (const d of decisions ?? []) {
    if (d.kind !== "external_edit" || !inNest(d.nest_id)) continue;
    const row = byNest.get(d.nest_id) ?? { nest_id: d.nest_id, nest_name: d.nest_name, count: 0 };
    row.count += 1;
    byNest.set(d.nest_id, row);
  }
  return [...byNest.values()];
}
