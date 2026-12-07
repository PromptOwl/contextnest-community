/**
 * Live My Work and chat counts (PO-1681): one `GET /me/events` stream per
 * browser, not per tab. The tab holding a Web Lock opens it and passes each
 * signal to the other tabs on a BroadcastChannel; when that tab closes,
 * another takes the lock and the stream. Every tab re-reads the count
 * queries (lib/work-events.ts). Without Web Locks each tab opens its own.
 */
import { useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import * as api from "../lib/api";
import { runEventStream } from "../lib/event-stream";
import { coalesce, keysFor } from "../lib/work-events";

/** At most one re-read per signal per this long, per tab. */
const COALESCE_MS = 1_000;

export function useWorkEvents(me: string | null | undefined): void {
  const qc = useQueryClient();
  useEffect(() => {
    if (!me) return;
    const name = `cn-work-events:${me.toLowerCase()}`;
    const apply = coalesce((signal) => {
      for (const queryKey of keysFor(signal)) void qc.invalidateQueries({ queryKey });
    }, COALESCE_MS);
    const channel = typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(name) : null;
    if (channel) channel.onmessage = (e) => typeof e.data === "string" && apply(e.data);
    const signal = (s: string) => {
      apply(s);
      channel?.postMessage(s);
    };

    let stop = () => {};
    const lead = () => {
      let opens = 0;
      stop = runEventStream(api.meEventsUrl(), {
        // The first open finds the counts just read; a later one may have missed events.
        onOpen: () => {
          if (opens++ > 0) signal("reconnect");
        },
        onFrame: (f) => signal(f.event),
      });
    };

    const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
    if (!locks) {
      lead();
      return () => {
        stop();
        channel?.close();
      };
    }
    const abort = new AbortController();
    let release: (() => void) | null = null;
    locks
      .request(name, { signal: abort.signal }, () =>
        new Promise<void>((resolve) => {
          release = resolve;
          lead();
        }),
      )
      .catch(() => undefined);
    return () => {
      abort.abort();
      stop();
      release?.();
      channel?.close();
    };
  }, [me, qc]);
}
