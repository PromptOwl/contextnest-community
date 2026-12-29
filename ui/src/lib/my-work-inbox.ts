/**
 * My Work's Mentions as an inbox (PO-1200, AC-C3-08): rows grouped by nest,
 * nests in the order their newest mention arrived, rows newest first inside
 * each (the server's order). Pure.
 */
import type { MentionItem, WorkPagination } from "./api";
import { channelLabel } from "./channels";

export interface MentionGroup {
  nest_id: string;
  nest_name: string;
  rows: MentionItem[];
}

export function groupMentionsByNest(mentions: readonly MentionItem[]): MentionGroup[] {
  const groups = new Map<string, MentionGroup>();
  for (const m of mentions) {
    const g = groups.get(m.nest_id);
    if (g) g.rows.push(m);
    else groups.set(m.nest_id, { nest_id: m.nest_id, nest_name: m.nest_name, rows: [m] });
  }
  return [...groups.values()];
}

/** "#ops" for a channel mention ("ops" when the channel is private, PO-1639),
 *  the document's title otherwise. */
export function mentionPlace(m: Pick<MentionItem, "channel" | "title" | "channel_private"> & { kind?: MentionItem["kind"] }): string {
  if (m.kind === "conversation") return "a direct message";
  return m.channel ? channelLabel({ name: m.channel, private: m.channel_private }) : m.title;
}

interface MentionPage {
  mentions?: MentionItem[];
  mentions_pagination?: WorkPagination;
}

/** A background re-read of My Work. Mentions page on their own cursor, so a
 *  reader past the first mentions page keeps the rows they are on. */
export function mergeLiveWork<P extends MentionPage, N extends MentionPage>(prev: P, next: N): N {
  if (!prev.mentions_pagination?.offset) return next;
  return { ...next, mentions: prev.mentions, mentions_pagination: prev.mentions_pagination };
}

/** The offset to fall back to when the page on screen emptied but earlier
 *  pages still have rows, or null to stay. */
export function emptyPageStepBack(work: { items: unknown[]; pagination?: WorkPagination }): number | null {
  const p = work.pagination;
  if (!p || p.offset === 0 || work.items.length > 0) return null;
  return Math.max(0, p.offset - p.limit);
}

/**
 * The bulk review's result line (po-1798). `reasons` are the server's refusals
 * ("Title: reason"); `skipped` are selected rows that left the list before the
 * batch ran (decided elsewhere), which the batch never sent.
 */
export function bulkReviewToast(i: { verb: string; succeeded: number; reasons: string[]; skipped: string[] }): {
  level: "success" | "warning";
  title: string;
  description?: string;
} {
  const n = (k: number) => `${k} document${k === 1 ? "" : "s"}`;
  if (i.reasons.length === 0 && i.skipped.length === 0) return { level: "success", title: `${n(i.succeeded)} ${i.verb}` };
  const parts = [`${i.succeeded} ${i.verb}`];
  if (i.reasons.length) parts.push(`${i.reasons.length} could not be`);
  if (i.skipped.length) parts.push(`${i.skipped.length} skipped`);
  const skippedWhy = i.skipped.map((t) => `${t}: already decided, no longer waiting for review.`);
  return { level: "warning", title: parts.join(", "), description: [...i.reasons, ...skippedWhy].join(" ") };
}
