/**
 * Live My Work, chat counts and chat screens (PO-1681): wires
 * lib/work-events.ts (which says when a tab re-reads its counts, and why) to
 * the browser: the `GET /me/events` stream, Web Locks, a BroadcastChannel to
 * this person's other tabs, a timer, the query cache, and `liveChat` (what
 * the chat screens listen to: one stream per browser, never one per tab).
 */
import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import * as api from "../lib/api";
import { runEventStream } from "../lib/event-stream";
import { COALESCE_MS, coalesce, filtersForAll, isLiveChatMessage, liveChat, startWorkSignals, type LiveChatMessage } from "../lib/work-events";

/**
 * `active`: the app is showing counts (signed in, or AUTH_MODE=open).
 * `me`: the signed-in person, null when nobody is.
 */
export function useWorkEvents(active: boolean, me: string | null | undefined): void {
  const qc = useQueryClient();
  useEffect(() => {
    if (!active) return;
    // One re-read per burst; a re-read cancels the one it replaces, and the
    // reads pass the abort on to the server (PO-2078), so a tab never has two
    // of the same read in flight.
    const apply = coalesce((signals) => {
      for (const filter of filtersForAll(signals)) void qc.invalidateQueries(filter);
    }, COALESCE_MS);
    const channel = me && typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(`cn-work-events:${me.toLowerCase()}`) : null;
    const chatHearers = new Set<(m: LiveChatMessage) => void>();
    if (channel) {
      channel.onmessage = (e) => {
        if (typeof e.data === "string") return apply(e.data);
        if (!isLiveChatMessage(e.data)) return;
        liveChat.receive(e.data);
        for (const h of chatHearers) h(e.data);
      };
    }
    const stop = startWorkSignals({
      me: me ?? null,
      apply,
      openStream: (h) => runEventStream(api.meEventsUrl(), { onOpen: h.onOpen, onClose: h.onClose, onFrame: (f) => h.onFrame(f.event, f.data) }),
      locks: typeof navigator !== "undefined" ? navigator.locks : undefined,
      broadcast: (m) => channel?.postMessage(m),
      chat: (m) => liveChat.receive(m),
      onChatMessage: (fn) => {
        chatHearers.add(fn);
        return () => void chatHearers.delete(fn);
      },
      every: (fn, ms) => {
        const t = setInterval(fn, ms);
        return () => clearInterval(t);
      },
      visible: () => document.visibilityState === "visible",
      onVisible: (fn) => {
        const on = () => document.visibilityState === "visible" && fn();
        document.addEventListener("visibilitychange", on);
        return () => document.removeEventListener("visibilitychange", on);
      },
    });
    return () => {
      stop();
      channel?.close();
    };
  }, [active, me, qc]);
}
