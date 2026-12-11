/**
 * Where the harness's channel list goes at a given width (PO-1200, AC-C3-07,
 * AC-C3-10), and where its launcher sits beside Hootie's. Threads open in
 * place under their post at every width (PO-1790). Pure, so the page reads
 * one answer and the rules are tested on numbers.
 */

/** At or above this the channel list is a column; below, a sheet. */
export const SIDEBAR_INLINE_MIN = 768;

export interface PaneLayout {
  sidebar: "inline" | "sheet";
}

export function paneLayout(width: number): PaneLayout {
  return { sidebar: width >= SIDEBAR_INLINE_MIN ? "inline" : "sheet" };
}

/** Home: at or above this the rail of tasks and decisions sits beside the
 *  conversation; below, it opens from a button (Tailwind's lg). */
export const HOME_RAIL_BESIDE_MIN = 1024;
/** Home: at or above this the places list is a column too (Tailwind's xl).
 *  Below, the rail has that room and the list opens from a button. */
export const HOME_PLACES_INLINE_MIN = 1280;

export interface ChatHomeLayout {
  /** The list of places to talk in (Hootie, channels, direct messages). */
  places: "inline" | "sheet";
  /** Home's rail; Chat has none. */
  rail: "beside" | "sheet" | "none";
}

/** Where the cross-nest chat puts its places list and, on Home, the rail
 *  (PO-1628). Chat's list follows the channel list's rule (`paneLayout`). */
export function chatHomeLayout(width: number, home: boolean): ChatHomeLayout {
  if (!home) return { places: paneLayout(width).sidebar, rail: "none" };
  return {
    places: width >= HOME_PLACES_INLINE_MIN ? "inline" : "sheet",
    rail: width >= HOME_RAIL_BESIDE_MIN ? "beside" : "sheet",
  };
}

/** The launcher shows on a nest page when the switch is on, the caller is a
 *  person added to the nest, and the page is not the chat itself. */
export function launcherShown(input: { streamOn: boolean; member: boolean | null | undefined; onChatPage: boolean }): boolean {
  return input.streamOn && input.member === true && !input.onChatPage;
}

/**
 * The "jump to latest" pill: shown while the list is scrolled away from its
 * end, with a count when messages arrived meanwhile. `distance` is how far
 * the bottom edge of the viewport is from the end of the list.
 */
export function jumpPill(distance: number, arrived: number): { shown: boolean; label: string } {
  const shown = distance > 80;
  if (!shown) return { shown: false, label: "" };
  if (arrived <= 0) return { shown: true, label: "Jump to latest" };
  return { shown: true, label: arrived === 1 ? "1 new message" : `${arrived} new messages` };
}
