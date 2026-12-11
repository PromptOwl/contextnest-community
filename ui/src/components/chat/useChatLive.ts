/**
 * Browser plumbing for live chat (PO-1200): one SSE stream per visible nest (lib/event-stream.ts: the shared reader, watchdog
 * and backoff), presence heartbeats, typing. Polling stays the source of truth; the rules live in lib/chat-live.ts.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as api from "../../lib/api";
import { runEventStream } from "../../lib/event-stream";
import {
  applyPresence,
  chatEffects,
  heartbeatDue,
  onlineSet,
  pruneTyping,
  typingDue,
  typingLine,
  type ChatEffect,
  type ChatEvent,
  type PresenceRow,
} from "../../lib/chat-live";
import { keys, reads } from "../../lib/queries";

function useVisible(): boolean {
  const [visible, setVisible] = useState(() => typeof document === "undefined" || document.visibilityState !== "hidden");
  useEffect(() => {
    const sync = () => setVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", sync);
    return () => document.removeEventListener("visibilitychange", sync);
  }, []);
  return visible;
}

/**
 * Open the nest's event stream and hand each event to `onEffects`. Returns
 * whether the stream is up (the poll slows down while it is).
 */
export function useChatEvents(nestId: string | null, enabled: boolean, onEffects: (effects: ChatEffect[], event: ChatEvent) => void, ctx: { me: string | null; openKey: string | null }) {
  const [connected, setConnected] = useState(false);
  const visible = useVisible();
  const handler = useRef(onEffects);
  handler.current = onEffects;
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;

  useEffect(() => {
    if (!nestId || !enabled || !visible) {
      setConnected(false);
      return;
    }
    const stop = runEventStream(api.chatEventsUrl(nestId), {
      onOpen: () => setConnected(true),
      onClose: () => setConnected(false),
      onFrame: (f) => {
        let data: unknown = null;
        try {
          data = JSON.parse(f.data);
        } catch {
          return;
        }
        const event = { event: f.event, data } as ChatEvent;
        handler.current(chatEffects(event, ctxRef.current), event);
      },
    });
    return () => {
      stop();
      setConnected(false);
    };
    // Keyed on who is signed in too: a stream opened as one person never
    // carries on for another (the page also reloads on a switch).
  }, [nestId, enabled, visible, ctx.me]);

  return connected;
}

/** Who is around: a heartbeat for me, the list for everyone, patched by events. */
export function usePresence(nestId: string | null, enabled: boolean) {
  const qc = useQueryClient();
  const visible = useVisible();
  const last = useRef<number | null>(null);
  const list = useQuery({ ...reads.presence(nestId ?? ""), enabled: !!nestId && enabled, refetchInterval: visible ? 60_000 : false });

  useEffect(() => {
    if (!nestId || !enabled) return;
    let stopped = false;
    const beat = () => {
      if (stopped || !heartbeatDue(last.current, Date.now(), document.visibilityState !== "hidden")) return;
      last.current = Date.now();
      api.heartbeatPresence(nestId).catch(() => undefined);
    };
    beat();
    const t = setInterval(beat, 30_000);
    const onVisible = () => beat();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      clearInterval(t);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [nestId, enabled]);

  const patch = useCallback(
    (e: { email: string; agent: string | null; status: string | null; active: boolean }) => {
      if (!nestId) return;
      qc.setQueryData<{ active: PresenceRow[]; expires_in: number }>(keys.presence(nestId), (d) => (d ? { ...d, active: applyPresence(d.active, e) } : d));
    },
    [qc, nestId],
  );
  const online = useMemo(() => onlineSet(list.data?.active ?? []), [list.data]);
  return { online, active: list.data?.active ?? [], patch };
}

/** The typing signal out (at most one per 3 s per container) and the line in. */
export function useTyping(nestId: string | null, containerNodeId: string | null) {
  const sent = useRef<{ key: string; at: number } | null>(null);
  const [typists, setTypists] = useState<Map<string, number>>(() => new Map());
  const onType = useCallback(() => {
    if (!nestId || !containerNodeId) return;
    const now = Date.now();
    if (sent.current?.key === containerNodeId && !typingDue(sent.current.at, now)) return;
    sent.current = { key: containerNodeId, at: now };
    api.sendTyping(nestId, containerNodeId).catch(() => undefined);
  }, [nestId, containerNodeId]);
  const heard = useCallback((key: string, who: string) => {
    setTypists((m) => {
      const next = new Map(m);
      next.set(`${key}|${who}`, Date.now());
      return next;
    });
  }, []);
  // Drop stale typists; the clear is the only timer, and it moves nothing.
  useEffect(() => {
    if (typists.size === 0) return;
    const t = setTimeout(() => setTypists((m) => new Map([...m].filter(([, at]) => Date.now() - at < 5_000))), 5_200);
    return () => clearTimeout(t);
  }, [typists]);
  const line = useCallback(
    (key: string | null) => {
      if (!key) return null;
      const names = pruneTyping(new Map([...typists].filter(([k]) => k.startsWith(`${key}|`)).map(([k, at]) => [k.slice(key.length + 1), at])), Date.now());
      return typingLine(names);
    },
    [typists],
  );
  // Clear what was shown once the container changes.
  useEffect(() => {
    setTypists(new Map());
  }, [containerNodeId]);
  return { onType, heard, line };
}
