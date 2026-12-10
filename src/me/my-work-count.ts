/**
 * The My Work count, defined once (PO-1679).
 *
 * The count is what waits on the caller. `/me/work` sends it as three totals
 * and the badge adds them up (ui/src/lib/my-work-groups.ts waitingOnMeCount):
 *
 * | What                                             | Counts as                    |
 * |--------------------------------------------------|------------------------------|
 * | A review or request the caller can decide        | 1, in waiting_on_me_total    |
 * | An open @mention waiting on the caller's answer  | 1, in waiting_on_me_total    |
 * | An open task assigned to the caller              | 1, in assigned_open_total    |
 * | A finished task, or one handed to someone else   | 0                            |
 * | An "assigned you" notice                         | 0: the task is the count     |
 * | A notice about a request the caller can decide   | 0: the request is the count  |
 * | Any other unread notice, however many            | 1 each, in notifications_unread_total |
 *
 * So one thing never counts twice, and nothing counts once it stops waiting on
 * the caller. Every case is a row in test/me-work-count-cases.test.ts.
 */

/** The kind of request a notice is about, while that request is still open. */
export type OpenRequest = "review" | "deletion" | "access";

export interface CountedNotice {
  nest_id: string;
  kind: string;
  open_request?: OpenRequest | null;
}

export function myWorkTotals(input: {
  /** Reviews and requests the caller can decide: all of them, not one page. */
  decidable: number;
  /** Open mentions waiting on the caller's answer: all of them. */
  openMentions: number;
  /** Open tasks assigned to the caller. */
  openTasks: number;
  /** Every unread notice the caller can still open, not one page of them. */
  notices: CountedNotice[];
  /** Whether the caller is one who decides that kind of request in that nest. */
  decides: (request: OpenRequest, nestId: string) => boolean;
}) {
  const countedElsewhere = (n: CountedNotice) =>
    n.kind === "assigned" || (!!n.open_request && input.decides(n.open_request, n.nest_id));
  return {
    waiting_on_me_total: input.decidable + input.openMentions,
    assigned_open_total: input.openTasks,
    notifications_unread_total: input.notices.filter((n) => !countedElsewhere(n)).length,
  };
}
