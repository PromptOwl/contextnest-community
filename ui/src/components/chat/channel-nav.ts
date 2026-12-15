/**
 * Where a link inside a message goes: the nest the channel is in, and how to
 * open one of its documents in the app. Provided once by the page so a
 * message deep in a thread does not need it handed down as props.
 */
import { createContext, useContext } from "react";

export interface ChannelNav {
  nestId: string;
  openNode: (nodeId: string) => void;
  /** Cold start (PO-1549): put a question in the open channel's composer, unsent. */
  ask?: (text: string) => void;
  /** Cold start (PO-1549, EX-9): compose the first message again. */
  retryOpener?: (messageId: string) => Promise<void>;
  /** Decide the nest agent's suggestion card (PO-1551). Throws with the server's reason. */
  decideCard?: (messageId: string, decision: "approve" | "edit" | "dismiss" | "approve_always" | "undo", content?: string, confirm?: boolean) => Promise<void>;
}

const Ctx = createContext<ChannelNav | null>(null);

export const ChannelNavProvider = Ctx.Provider;

/** Null outside the Channels page: links then load their address. */
export function useChannelNav(): ChannelNav | null {
  return useContext(Ctx);
}
