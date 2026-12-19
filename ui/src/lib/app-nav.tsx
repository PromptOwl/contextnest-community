/**
 * App-level navigation for pages. App owns the view state; pages call these
 * instead of taking one callback prop each, so App never needs to know a
 * page's props — which is what lets a page register itself from its folder.
 */
import { createContext, useContext } from "react";

export interface AppNav {
  openNest: (
    nestId: string,
    name: string,
    isOwner: boolean,
    isAnonOwned: boolean,
    isArchived?: boolean,
    /** Open on this tab (a NEST_TABS slug) instead of Documents. */
    tab?: string,
  ) => void;
  /** Open a document straight from a queue row — `thread` focuses that
   *  comment thread (the ?thread= deep link); `read` opens the read view
   *  even for an editor (a source Hootie cited, PO-1649). */
  openReview: (
    nestId: string,
    nestName: string,
    nodeId: string,
    opts?: { thread?: string; read?: boolean },
  ) => void;
  /** Open a change waiting for review in My Work, in the side-by-side pane
   *  that opens on its changes. This is the one place a review is decided,
   *  whichever list the change was reached from. */
  openReviewPane: (nestId: string, nestName: string, nodeId: string) => void;
  /** A change My Work should open beside its list on arrival (from a link to
   *  a nest's old Review tab, or See changes on a document). */
  initialReview?: { nestId: string; nodeId: string } | null;
  /** My Work names the change it opened, so the URL and Back follow it
   *  (PO-1825). `replace`: no Back stop (a change the page opened by itself). */
  selectReview?: (rev: { nestId: string; nodeId: string } | null, opts?: { replace?: boolean }) => void;
  /** A nest's chat, in-app, at a channel or conversation, with a thread
   *  expanded and one message in it highlighted when given (a mention). */
  openChannel: (nestId: string, nestName: string, channel?: string | null, thread?: string | null, message?: string | null) => void;
  /** Keys are minted and rotated on their own page, never inline. */
  manageKeys: () => void;
  /** Open a nest with its New dialog showing (the top bar's New document). */
  openNewDocument?: (nestId: string, nestName: string, isOwner: boolean) => void;
  /** Open another app page by id ("nests" = All nests, "my-work"), on one of
   *  its own sections when given (My Work's "tasks"). */
  openPage?: (id: string, opts?: { section?: string }) => void;
  /** The section the page was opened on (openPage's `section`), if any. */
  initialSection?: string | null;
  /** Open a nest on one of its own tabs (?tab=), e.g. the Stream (PO-1628). */
  openNestTab?: (nestId: string, nestName: string, tab: string) => void;
  /** Open a board task's card on that nest's Board (PO-1628 EX-31). */
  openTask?: (nestId: string, nestName: string, nodeId: string) => void;
  /** Return to the page this one was opened from (the header bell), if any. */
  goBack?: () => void;
}

const AppNavContext = createContext<AppNav | null>(null);

export const AppNavProvider = AppNavContext.Provider;

export function useAppNav(): AppNav {
  const nav = useContext(AppNavContext);
  if (!nav) throw new Error("useAppNav: no AppNavProvider above this page");
  return nav;
}
