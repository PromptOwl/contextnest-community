/**
 * Live My Work and chat counts (PO-1681): wires lib/work-events.ts (which
 * says when a tab re-reads its counts, and why) to the browser: the
 * `GET /me/events` stream, Web Locks, a BroadcastChannel to this person's
 * other tabs, a timer, and the query cache.
 */
import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import * as api from "../lib/api";
import { runEventStream } from "../lib/event-stream";
import { coalesce, keysFor, startWorkSignals } from "../lib/work-events";

/** At most one re-read per signal per this long, per tab. */
const COALESCE_MS = 1_000;

/**
 * `active`: the app is showing counts (signed in, or AUTH_MODE=open).
 * `me`: the signed-in person, null when nobody is.
 */
export function useWorkEvents(active: boolean, me: string | null | undefined): void {
  const qc = useQueryClient();
  useEffect(() => {
    if (!active) return;
    const apply = coalesce((signal) => {
      for (const queryKey of keysFor(signal)) void qc.invalidateQueries({ queryKey });
    }, COALESCE_MS);
    const channel = me && typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(`cn-work-events:${me.toLowerCase()}`) : null;
    if (channel) channel.onmessage = (e) => typeof e.data === "string" && apply(e.data);
    const stop = startWorkSignals({
      me: me ?? null,
      apply,
      openStream: (h) => runEventStream(api.meEventsUrl(), { onOpen: h.onOpen, onFrame: (f) => h.onFrame(f.event) }),
      locks: typeof navigator !== "undefined" ? navigator.locks : undefined,
      broadcast: (s) => channel?.postMessage(s),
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
