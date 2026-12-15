/**
 * What a nest view page gets from App: which nest it is in and how to move
 * on from it. Pages read it with useNestPage() instead of taking props, so
 * App renders every registry page the same way (see nest-pages.ts).
 */
import { createContext, useContext } from "react";

export interface NestPageContext {
  nestId: string;
  nestName: string;
  isOwner: boolean;
  isAnonOwned: boolean;
  isArchived?: boolean;
  /** Open a document of this nest. */
  openDocument: (nodeId: string) => void;
  /** Open a document with one of its comment threads focused (a mention). */
  openDocumentThread?: (nodeId: string, threadId: string) => void;
  /** Back to the nest page, optionally pre-scoped to tags, or on one of its
   *  tabs (Documents, Stream, Setup and a Setup section; PO-1627). */
  openNest: (opts?: { tags?: string[]; tab?: string; section?: string }) => void;
  /** Leave the nest entirely (the pages' back arrow). */
  leaveNest: () => void;
  /** Show one folder in the nest's Documents view. */
  openFolder: (folder: string) => void;
  /** Structure: the folder whose rule to open (?folder=). */
  folder?: string;
  /** Board: the card to bring into view and mark (a task opened from Home). */
  focusCard?: string;
  /** Channels: the selected channel, the expanded thread and the message
   *  highlighted in it (?channel=&thread=&message=). */
  channel?: string;
  thread?: string;
  message?: string;
  /** Channels: select a channel and/or open a thread; App writes the URL.
   *  `replace` keeps it off the Back stack (choosing the landing channel). */
  setChannelLocation?: (
    loc: { channel: string | null; thread?: string | null },
    opts?: { replace?: boolean },
  ) => void;
}

const Ctx = createContext<NestPageContext | null>(null);

export const NestPageProvider = Ctx.Provider;

export function useNestPage(): NestPageContext {
  const v = useContext(Ctx);
  if (!v) throw new Error("useNestPage: no NestPageProvider above this page");
  return v;
}
