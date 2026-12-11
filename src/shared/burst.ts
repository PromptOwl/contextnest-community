/**
 * One run per burst. `oncePerBurst(key, fn)` runs `fn` at once, then at most
 * once more per `ms` while calls keep coming, the last one after the last
 * call: a hundred calls in a second cost two runs, and nothing that happened
 * during the burst is left unannounced. The server-side twin of `coalesce`
 * in ui/src/lib/work-events.ts.
 *
 * The run at the end of a burst replays the FIRST call's `fn`: every caller
 * must pass a `fn` that depends only on its `key`, never on per-call data.
 */
export const BURST_MS = 500;

const cooling = new Map<string, { again: boolean }>();

export function oncePerBurst(key: string, fn: () => void, ms: number = BURST_MS): void {
  const c = cooling.get(key);
  if (c) {
    c.again = true;
    return;
  }
  const state = { again: false };
  cooling.set(key, state);
  const timer = setTimeout(() => {
    cooling.delete(key);
    if (state.again) oncePerBurst(key, fn, ms);
  }, ms);
  timer.unref?.();
  fn();
}

/** Tests only. */
export function _resetBursts(): void {
  cooling.clear();
}
