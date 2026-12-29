/**
 * What a My Work event changes in the browser (PO-1681). `GET /me/events`
 * says `work.changed` or `chat.changed`; every count that shows what waits on
 * me (the header ribbon, the rail badge, the chat counts, the browser-alert
 * feed) is a query on one of these keys, so re-reading the keys is the one
 * path they all listen to.
 *
 * The stream makes the counts fast; it is never what makes them right. The
 * server's bus is in memory, so with more than one instance a healthy stream
 * can miss a change, and some tabs have no stream at all (nobody signed in
 * under AUTH_MODE=open; a browser without Web Locks). So the rule is one:
 * every visible tab re-reads all its counts (`resync`) every FALLBACK_MS,
 * whatever the stream's state, and on every stream open (a tab's first open
 * leaves out what it has just loaded).
 */
import type { QueryClient } from "@tanstack/react-query";
import { keys } from "./queries";

/** `opened`: this tab's first stream open, a resync that skips what just loaded. */
export type WorkSignal = "work.changed" | "chat.changed" | "resync" | "opened";

/** On `opened`, a count read this recently is not read again (po-1998). A change
 *  in the gap before the stream was up shows at the next FALLBACK_MS re-read. */
export const FRESH_MS = 10_000;

/** The one slow re-read every visible tab does, stream or no stream. */
export const FALLBACK_MS = 90_000;

/** A tab with no stream (no Web Locks on plain-HTTP LAN hosts, or nobody signed
 *  in) keeps the 30 s poll it had before the stream existed. */
export const NO_STREAM_MS = 30_000;

/** A query filter for `invalidateQueries`: a key prefix, or a test on the key. */
export type WorkFilter = { queryKey: readonly unknown[] } | { predicate: (q: { queryKey: readonly unknown[] }) => boolean };

/**
 * The review reads of every nest: the nest Stream (its Needs your decision
 * list and badge) and the review queue (the pane in My Work and the nest).
 * Signals carry no nest id, so the test is on the key's shape; only the
 * queries a screen is showing are re-read.
 */
export function isNestReviewKey(key: readonly unknown[]): boolean {
  const nest = keys.nest("");
  return key[0] === nest[0] && key[1] === nest[1] && (key[3] === "stream" || key[3] === "review-queue");
}

/**
 * The queries one signal re-reads (#767 walk-through W-1 to W-3: one live
 * source, so Home, My Work, the nest Stream, the review pane and the
 * author's Sent back and Drafts agree within a few seconds). `resync` (a stream
 * opened, or the slow timer: events may have been missed) re-reads them all.
 * A chat change also re-reads which nests show Chat: it is the same query.
 */
export function filtersFor(signal: string): WorkFilter[] {
  const work: WorkFilter[] = [
    { queryKey: keys.myWorkAll() },
    { queryKey: keys.myDraftsAll() },
    { predicate: (q) => isNestReviewKey(q.queryKey) },
  ];
  switch (signal) {
    case "work.changed":
      return [...work, { queryKey: keys.alertFeedAll() }];
    case "chat.changed":
      return [{ queryKey: keys.chatUnread() }, { queryKey: keys.alertFeedAll() }];
    case "resync":
      return [...work, { queryKey: keys.chatUnread() }, { queryKey: keys.alertFeedAll() }];
    default:
      return [];
  }
}

/** A live chat event of one nest, as `/me/events` carries it (`chat.event`). */
export interface LiveChatFrame {
  nest_id: string;
  event: { type: string; [key: string]: unknown };
}

/**
 * What the browser's chat screens hear, in every tab (#767 walk-through W-4).
 * The chat screens used to open one stream per tab; with `/me/events` that
 * was six long-held connections at five chat tabs, Chrome's per-host limit
 * on HTTP/1.1, and every tab froze. Now the one `/me/events` stream carries
 * chat too, and the tab that holds it passes it on:
 *   - `event`: a chat event (`frame`).
 *   - `live`: whether that stream is up, and since when (`since`): a new
 *     `since` means events may have been missed, so chat screens re-read.
 *   - `ask`: a tab that just opened asks the stream's tab for `live`.
 */
export type LiveChatMessage =
  | { kind: "event"; frame: LiveChatFrame }
  | { kind: "live"; up: boolean; since: number | null }
  | { kind: "ask" };

export function isLiveChatMessage(m: unknown): m is LiveChatMessage {
  return !!m && typeof m === "object" && ["event", "live", "ask"].includes((m as { kind?: unknown }).kind as string);
}

export interface WorkSignalDeps {
  /** The signed-in person; null when nobody is (AUTH_MODE=open): no stream. */
  me: string | null;
  /** Re-read what this signal names, in this tab. */
  apply: (signal: string) => void;
  /** Open the `/me/events` stream; returns its stop function. */
  openStream: (h: { onOpen: () => void; onClose: () => void; onFrame: (event: string, data: string) => void }) => () => void;
  /** Web Locks, where the browser has them (not on plain HTTP or old Safari). */
  locks?: { request: (name: string, opts: { signal: AbortSignal }, run: () => Promise<void>) => Promise<unknown> };
  /** Pass a signal or a chat message to this person's other tabs. */
  broadcast: (message: string | LiveChatMessage) => void;
  /** Hand a chat message to this tab's chat screens. */
  chat?: (message: LiveChatMessage) => void;
  /** Hear this person's other tabs' chat messages; returns the unsubscribe. */
  onChatMessage?: (fn: (message: LiveChatMessage) => void) => () => void;
  /** The clock, for `since`. */
  now?: () => number;
  every: (fn: () => void, ms: number) => () => void;
  visible: () => boolean;
  /** Call `fn` when the tab is shown again; returns the unsubscribe. */
  onVisible: (fn: () => void) => () => void;
}

/**
 * Keep this tab's counts current. Returns the stop function.
 *
 * - One stream per browser: the tab holding the Web Lock opens it and passes
 *   every signal to the other tabs. When that tab closes, the next one takes
 *   the lock and opens its own.
 * - Every stream open is a `resync`: whatever happened while no stream was up
 *   is re-read. A tab's own first open is `opened`: the page has just loaded
 *   its counts, so only the older ones are.
 * - No Web Locks, or nobody signed in: no stream, and the timer runs at
 *   NO_STREAM_MS. One stream per tab would
 *   have each tab's stream end another's at the server's five-stream cap,
 *   in a loop. Such a tab has the timer only.
 * - The timer runs in every tab, whatever the stream's state (see the top
 *   of this file). A hidden tab skips it and re-reads when it is shown.
 */
export function startWorkSignals(d: WorkSignalDeps): () => void {
  const resync = () => d.apply("resync");
  const stops = [
    d.every(() => {
      if (d.visible()) resync();
    }, d.me && d.locks ? FALLBACK_MS : NO_STREAM_MS),
    d.onVisible(resync),
  ];
  if (d.me && d.locks) {
    const signal = (s: string) => {
      d.apply(s);
      d.broadcast(s);
    };
    const chatOut = (m: LiveChatMessage) => {
      d.chat?.(m);
      d.broadcast(m);
    };
    // Set only in the tab that holds the stream, while it is up.
    let since: number | null = null;
    let leading = false;
    let openedBefore = false;
    const abort = new AbortController();
    let release = () => {};
    let stopStream = () => {};
    void d.locks
      .request(`cn-work-events:${d.me.toLowerCase()}`, { signal: abort.signal }, () =>
        new Promise<void>((resolve) => {
          leading = true;
          release = resolve;
          stopStream = d.openStream({
            onOpen: () => {
              since = (d.now ?? Date.now)();
              d.apply(openedBefore ? "resync" : "opened");
              d.broadcast("resync");
              openedBefore = true;
              chatOut({ kind: "live", up: true, since });
            },
            onClose: () => {
              since = null;
              chatOut({ kind: "live", up: false, since: null });
            },
            onFrame: (event, data) => {
              if (event !== "chat.event") return signal(event);
              try {
                chatOut({ kind: "event", frame: JSON.parse(data) as LiveChatFrame });
              } catch {
                /* not a frame */
              }
            },
          });
        }),
      )
      .catch(() => undefined);
    if (d.onChatMessage) {
      stops.push(
        d.onChatMessage((m) => {
          if (m.kind === "ask" && leading && since !== null) d.broadcast({ kind: "live", up: true, since });
        }),
      );
    }
    d.broadcast({ kind: "ask" });
    stops.push(() => {
      abort.abort();
      stopStream();
      release();
      if (leading) d.broadcast({ kind: "live", up: false, since: null });
      leading = false;
    });
  }
  return () => stops.forEach((stop) => stop());
}

/** A tab gathers signals this long, then re-reads once (PO-2078): 2 s of
 *  changes, up to 1 s of server bursts (src/shared/burst.ts, twice), and slack. */
export const COALESCE_MS = 3_500;

/**
 * Gather every signal for `ms` after the first, then run `fn` once with all
 * of them (PO-2078 EX-2): a burst of changes (ten edits in two seconds, a
 * resync on top) costs one re-read per tab, not one now and one at the end.
 * When `fn` returns a promise, later signals wait for it, so steady changes
 * never cancel a slow read before it can answer. `cancel` drops what waits.
 */
export function coalesce(
  fn: (signals: string[]) => unknown,
  ms: number,
  timers: { set: (f: () => void, ms: number) => unknown } = { set: (f, t) => setTimeout(f, t) },
): ((signal: string) => void) & { cancel: () => void } {
  const pending = new Set<string>();
  let busy = false; // a timer is set, or a re-read is running
  let cancelled = false;
  const arm = () => {
    if (busy || cancelled || !pending.size) return;
    busy = true;
    timers.set(() => {
      if (cancelled) return;
      const signals = [...pending];
      pending.clear();
      const done = () => {
        busy = false;
        arm();
      };
      const running = fn(signals);
      if (running instanceof Promise) running.then(done, done);
      else done();
    }, ms);
  };
  const run = (signal: string) => {
    pending.add(signal);
    arm();
  };
  return Object.assign(run, { cancel: () => void (cancelled = true) });
}

/** The queries some signals re-read, each once (one key family is one re-read). */
export function filtersForAll(signals: string[]): WorkFilter[] {
  const seen = new Set<unknown>();
  const out: WorkFilter[] = [];
  for (const f of signals.flatMap(filtersFor)) {
    // The review predicate is one function per call: one of them is enough.
    const id = "queryKey" in f ? f.queryKey.join("\u0000") : "predicate";
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(f);
  }
  return out;
}

/** Re-read what these signals name. For `opened`, only the counts that are not
 *  loading now and were not read in the last FRESH_MS. Only a real change cancels
 *  a running read (it may predate the change); a resync joins it (PO-2078). */
export function reread(qc: Pick<QueryClient, "invalidateQueries">, signals: string[], now = Date.now()): Promise<unknown> {
  const cancelRefetch = signals.some((s) => s.endsWith(".changed"));
  const all = filtersForAll(signals).map((filter) => qc.invalidateQueries(filter, { cancelRefetch }));
  if (signals.includes("opened")) {
    for (const f of filtersForAll(["resync"])) {
      all.push(
        qc.invalidateQueries({
          ...f,
          predicate: (q) =>
            q.state.fetchStatus !== "fetching" && now - q.state.dataUpdatedAt > FRESH_MS && (!("predicate" in f) || f.predicate(q)),
        }),
      );
    }
  }
  return Promise.all(all);
}

export interface LiveChatListener {
  /** A chat event for some nest (check `frame.nest_id`). */
  onEvent: (frame: LiveChatFrame) => void;
  /** The stream (re)opened: events may have been missed, re-read. */
  onReset: () => void;
  /** Whether the stream is up changed (a chat screen polls slower while it is). */
  onLive?: (up: boolean) => void;
}

/** One tab's live chat: fed by the stream's tab (lib above), read by the chat screens. */
export function createLiveChat() {
  const listeners = new Set<LiveChatListener>();
  let up = false;
  let since: number | null = null;
  return {
    isUp: () => up,
    receive(m: LiveChatMessage) {
      if (m.kind === "event") {
        for (const l of listeners) l.onEvent(m.frame);
        return;
      }
      if (m.kind !== "live") return;
      if (m.up !== up) {
        up = m.up;
        for (const l of listeners) l.onLive?.(up);
      }
      if (m.up && m.since !== since) {
        since = m.since;
        for (const l of listeners) l.onReset();
      }
    },
    listen(l: LiveChatListener): () => void {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
  };
}

export const liveChat = createLiveChat();
