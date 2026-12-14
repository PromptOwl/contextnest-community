/**
 * The one way the browser reads a server event stream (the chat stream and
 * the My Work stream, PO-1681). Read with `fetch`, not EventSource, so the
 * `: ping` comments feed a silence watchdog and the session cookie rides
 * along. Reconnects with backoff 5 s → 60 s, resumes with Last-Event-ID, and
 * stops for good on 403/404 (not a member, or switched off).
 */
import { STREAM_SILENCE_MS, parseSse, type SseFrame } from "./chat-live";

export interface StreamHandlers {
  /** Each complete frame, comments excluded. */
  onFrame: (frame: SseFrame) => void;
  /** The stream is up (called again after every reconnect). */
  onOpen?: () => void;
  /** The stream dropped (a reconnect is scheduled unless stopped). */
  onClose?: () => void;
}

export interface StreamDeps {
  fetch?: typeof fetch;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (t: unknown) => void;
}

export const BACKOFF_START_MS = 5_000;
export const BACKOFF_MAX_MS = 60_000;

/** Open the stream at `url` and keep it open. Returns the stop function. */
export function runEventStream(url: string, h: StreamHandlers, deps: StreamDeps = {}): () => void {
  const doFetch = deps.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const later = deps.setTimeout ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const cancel = deps.clearTimeout ?? ((t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>));
  let stopped = false;
  let controller: AbortController | null = null;
  let backoff = BACKOFF_START_MS;
  let lastId: string | null = null;
  let retry: unknown = null;
  let watchdog: unknown = null;

  const alive = () => {
    if (watchdog) cancel(watchdog);
    watchdog = later(() => controller?.abort(), STREAM_SILENCE_MS);
  };
  const reconnect = () => {
    if (stopped) return;
    retry = later(open, backoff);
    backoff = Math.min(BACKOFF_MAX_MS, backoff * 2);
  };
  const open = async () => {
    if (stopped) return;
    controller = new AbortController();
    let opened = false;
    try {
      const res = await doFetch(url, {
        headers: { Accept: "text/event-stream", ...(lastId ? { "Last-Event-ID": lastId } : {}) },
        credentials: "include",
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        if (res.status === 404 || res.status === 403) return;
        reconnect();
        return;
      }
      opened = true;
      h.onOpen?.();
      alive();
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        // Reset the backoff only once data flows, so open-then-close still slows down.
        backoff = BACKOFF_START_MS;
        alive();
        buffer += decoder.decode(value, { stream: true });
        const parsed = parseSse(buffer);
        buffer = parsed.rest;
        for (const f of parsed.frames) {
          if (f.id) lastId = f.id;
          h.onFrame(f);
        }
      }
    } catch {
      /* aborted or dropped: reopen below */
    }
    // This stream is over; its watchdog must not abort the next open.
    if (watchdog) cancel(watchdog);
    watchdog = null;
    if (opened) h.onClose?.();
    if (!stopped) reconnect();
  };
  void open();
  return () => {
    stopped = true;
    controller?.abort();
    if (retry) cancel(retry);
    if (watchdog) cancel(watchdog);
  };
}
