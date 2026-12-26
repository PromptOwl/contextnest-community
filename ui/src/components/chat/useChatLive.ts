/**
 * Browser plumbing for live chat (PO-1200): the chat events the browser's one `/me/events` stream carries (liveChat),
 * presence heartbeats, typing. Polling stays the source of truth; the rules live in lib/chat-live.ts.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as api from "../../lib/api";
import { liveChat } from "../../lib/work-events";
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
 * Hear the nest's live chat events and hand each to `onEffects`. Returns
 * whether the stream is up (the poll slows down while it is).
 *
 * There is no stream per chat tab: the browser's one `/me/events` stream
 * carries chat (`liveChat`, useWorkEvents). Five chat tabs used to hold five
 * streams beside it, Chrome's six connections per host on HTTP/1.1, and
 * every tab of the app froze (#767 walk-through W-4).
 */
export function useChatEvents(nestId: string | null, enabled: boolean, onEffects: (effects: ChatEffect[], event: ChatEvent) => void, ctx: { me: string | null; openKey: string | null }) {
  const [connected, setConnected] = useState(() => liveChat.isUp());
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
    const hand = (event: ChatEvent) => handler.current(chatEffects(event, ctxRef.current), event);
    setConnected(liveChat.isUp());
    return liveChat.listen({
      onEvent: (f) => {
        if (f.nest_id !== nestId) return;
        hand({ event: f.event.type, data: f.event } as ChatEvent);
      },
      // Missed while the stream was down, or while this tab was hidden.
      onReset: () => hand({ event: "reset", data: { reason: "reopened" } }),
      // Gone: ask the server at once, so the page knows whether it is there.
      onLive: (up) => {
        setConnected(up);
        if (!up) hand({ event: "reset", data: { reason: "dropped" } });
      },
    });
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
