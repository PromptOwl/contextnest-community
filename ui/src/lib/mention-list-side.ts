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

type Span = { top: number; bottom: number };

/** `view` is the visible area the list must fit in (see visibleArea). */
export function mentionListSide(
  box: Span,
  view: Span,
  listHeight: number = MENTION_LIST_MAX_PX,
): MentionListSide {
  const below = view.bottom - box.bottom;
  if (below >= listHeight + MENTION_LIST_GAP_PX) return "below";
  return box.top - view.top > below ? "above" : "below";
}

/**
 * The window, cut down to every scrolling or clipping parent of `el`: a list
 * that leaves a thread panel's box is hidden even when the window has room.
 */
export function visibleArea(el: Element | null, win: Window = window): Span {
  const view = { top: 0, bottom: win.innerHeight };
  for (let p = el?.parentElement; p; p = p.parentElement) {
    if (!/auto|scroll|hidden|clip/.test(win.getComputedStyle(p).overflowY)) continue;
    const r = p.getBoundingClientRect();
    view.top = Math.max(view.top, r.top);
    view.bottom = Math.min(view.bottom, r.bottom);
  }
  return view;
}
