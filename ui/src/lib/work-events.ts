/**
 * What a My Work event changes in the browser (PO-1681). `GET /me/events`
 * says `work.changed` or `chat.changed`; every count that shows what waits on
 * me (the header ribbon, the rail badge, the chat counts, the browser-alert
 * feed) is a query on one of these keys, so re-reading the keys is the one
 * path they all listen to. Nothing polls them on a timer.
 */
import { keys } from "./queries";

export type WorkSignal = "work.changed" | "chat.changed" | "reconnect";

/** The queries one signal re-reads. `reconnect` (the stream came back after a
 *  drop, so events may have been missed) re-reads them all. */
export function keysFor(signal: string): ReadonlyArray<readonly unknown[]> {
  switch (signal) {
    case "work.changed":
      return [keys.myWorkAll(), keys.alertFeedAll()];
    case "chat.changed":
      return [keys.chatUnread(), keys.alertFeedAll()];
    case "reconnect":
      return [keys.myWorkAll(), keys.chatUnread(), keys.alertFeedAll()];
    default:
      return [];
  }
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
