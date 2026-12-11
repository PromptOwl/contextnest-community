/**
 * How the nest's Stream reads on (PO-1629, red team 2026-12-07). The Stream
 * holds two lists, what is pending and what changed, and each pages on its
 * own place: `pending_offset` over `pending_total`, and the server's
 * `activity_next_offset` over the changes. One "Show more" reads the next
 * page of whichever still has more; a list read to its end is asked for no
 * more (limit 0). React-free so it unit-tests in node.
 */
import type { NestStreamCursor, NestStreamPage } from "./api";

export const FIRST_STREAM_CURSOR: NestStreamCursor = { offset: 0, pendingOffset: 0 };

/** Where the page after `last` starts, or undefined when both lists are read. */
export function nextStreamCursor(last: NestStreamPage, sent: NestStreamCursor): NestStreamCursor | undefined {
  const pendingRead = sent.pendingOffset === null ? null : sent.pendingOffset + last.pending.length;
  const next: NestStreamCursor = {
    offset: sent.offset === null ? null : last.activity_next_offset,
    pendingOffset: pendingRead !== null && pendingRead < last.pending_total ? pendingRead : null,
  };
  return next.offset === null && next.pendingOffset === null ? undefined : next;
}

function unique<T extends { id: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.filter((i) => !seen.has(i.id) && seen.add(i.id));
}

/** The pages read so far as one: the lists joined in order (an item a later
 *  page repeats, because the list moved between reads, shows once); the
 *  count and the decided items are the first page's. */
export function mergeStreamPages(pages: NestStreamPage[]): Pick<NestStreamPage, "needs_decision" | "pending" | "decided" | "activity"> {
  return {
    needs_decision: pages[0]?.needs_decision ?? 0,
    pending: unique(pages.flatMap((p) => p.pending)),
    decided: pages[0]?.decided ?? [],
    activity: unique(pages.flatMap((p) => p.activity)),
  };
}
