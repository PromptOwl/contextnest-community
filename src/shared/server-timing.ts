import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Where a request's time went, for the Server-Timing response header (po-1998).
 * Durations only: never a name, an id or a query. The phases overlap, since
 * sign-in and access both read the database.
 */
type Phase = "auth" | "access" | "db";
interface Span {
  running: number;
  since: number;
  ms: number;
}

const scope = new AsyncLocalStorage<{ started: number; spans: Map<Phase, Span> }>();

export function runWithServerTiming<T>(fn: () => Promise<T>): Promise<T> {
  return scope.run({ started: performance.now(), spans: new Map() }, fn);
}

const noop = () => {};

/** Start timing `phase`; call the result to stop. Parallel work counts once. */
export function startPhase(phase: Phase): () => void {
  const store = scope.getStore();
  if (!store) return noop;
  let span = store.spans.get(phase);
  if (!span) store.spans.set(phase, (span = { running: 0, since: 0, ms: 0 }));
  const s = span;
  if (s.running++ === 0) s.since = performance.now();
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    if (--s.running === 0) s.ms += performance.now() - s.since;
  };
}

/** The header value for the current request, or null outside one. */
export function serverTimingHeader(): string | null {
  const store = scope.getStore();
  if (!store) return null;
  const entries: Array<[string, number]> = [...store.spans].map(([name, s]) => [name, s.ms]);
  entries.push(["total", performance.now() - store.started]);
  return entries.map(([name, ms]) => `${name};dur=${ms.toFixed(1)}`).join(", ");
}
