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
 * whatever the stream's state, and on every stream open.
 */
import { keys } from "./queries";

export type WorkSignal = "work.changed" | "chat.changed" | "resync";

/** The one slow re-read every visible tab does, stream or no stream. */
export const FALLBACK_MS = 90_000;

/** The queries one signal re-reads. `resync` (a stream opened, or the slow
 *  timer: events may have been missed) re-reads them all. A chat change also
 *  re-reads which nests show Chat: it is the same query. */
export function keysFor(signal: string): ReadonlyArray<readonly unknown[]> {
  switch (signal) {
    case "work.changed":
      return [keys.myWorkAll(), keys.alertFeedAll()];
    case "chat.changed":
      return [keys.chatUnread(), keys.alertFeedAll()];
    case "resync":
      return [keys.myWorkAll(), keys.chatUnread(), keys.alertFeedAll()];
    default:
      return [];
  }
}

export interface WorkSignalDeps {
  /** The signed-in person; null when nobody is (AUTH_MODE=open): no stream. */
  me: string | null;
  /** Re-read what this signal names, in this tab. */
  apply: (signal: string) => void;
  /** Open the `/me/events` stream; returns its stop function. */
  openStream: (h: { onOpen: () => void; onFrame: (event: string) => void }) => () => void;
  /** Web Locks, where the browser has them (not on plain HTTP or old Safari). */
  locks?: { request: (name: string, opts: { signal: AbortSignal }, run: () => Promise<void>) => Promise<unknown> };
  /** Pass a signal to this person's other tabs. */
  broadcast: (signal: string) => void;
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
 * - Every stream open is a `resync`, the first included: whatever happened
 *   while no stream was up is re-read.
 * - No Web Locks, or nobody signed in: no stream. One stream per tab would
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
    }, FALLBACK_MS),
    d.onVisible(resync),
  ];
  if (d.me && d.locks) {
    const signal = (s: string) => {
      d.apply(s);
      d.broadcast(s);
    };
    const abort = new AbortController();
    let release = () => {};
    let stopStream = () => {};
    void d.locks
      .request(`cn-work-events:${d.me.toLowerCase()}`, { signal: abort.signal }, () =>
        new Promise<void>((resolve) => {
          release = resolve;
          stopStream = d.openStream({ onOpen: () => signal("resync"), onFrame: signal });
        }),
      )
      .catch(() => undefined);
    stops.push(() => {
      abort.abort();
      stopStream();
      release();
    });
  }
  return () => stops.forEach((stop) => stop());
}

/**
 * Run `fn(signal)` at once, then at most once per `ms` per signal: a burst of
 * events (ten messages in a DM) costs one re-read now and one at the end.
 */
export function coalesce(
  fn: (signal: string) => void,
  ms: number,
  timers: { set: (f: () => void, ms: number) => unknown } = { set: (f, t) => setTimeout(f, t) },
): (signal: string) => void {
  const cooling = new Map<string, { again: boolean }>();
  const fire = (signal: string) => {
    fn(signal);
    const state = { again: false };
    cooling.set(signal, state);
    timers.set(() => {
      cooling.delete(signal);
      if (state.again) fire(signal);
    }, ms);
  };
  return (signal) => {
    const c = cooling.get(signal);
    if (c) c.again = true;
    else fire(signal);
  };
}
