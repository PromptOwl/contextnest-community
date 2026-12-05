/**
 * Which side of its box the @ list opens on (PO-1632). Below when the list
 * fits under the box; otherwise the side with more room, so a composer at the
 * bottom of the window (a channel's message box) opens it upward instead of
 * off screen. Pure, so the rule is unit-tested; MentionTextarea measures.
 */

/** The list's tallest size (Tailwind max-h-48). */
export const MENTION_LIST_MAX_PX = 192;
/** The gap between the box and the list (mt-1 / mb-1). */
export const MENTION_LIST_GAP_PX = 4;

export type MentionListSide = "below" | "above";

export function mentionListSide(
  box: { top: number; bottom: number },
  viewportHeight: number,
  listHeight: number = MENTION_LIST_MAX_PX,
): MentionListSide {
  const below = viewportHeight - box.bottom;
  if (below >= listHeight + MENTION_LIST_GAP_PX) return "below";
  return box.top > below ? "above" : "below";
}
