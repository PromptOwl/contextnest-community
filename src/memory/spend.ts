/**
 * Memory's model spend against the nest's monthly cap (S1, S2).
 *
 * Every judge call reserves its upper-bound estimate before it is made, under
 * a per-nest lock, against what is recorded this month plus what every other
 * run or preview of the nest holds right now. So two rules, a Run now beside
 * a scheduled tick, or two previews never both pass on the same headroom, and
 * a note that needs four turns is checked before each of them, not once.
 *
 * In-process: the scheduler and every request run in this server's process.
 */
import { capState } from "./service.js";

const held = new Map<string, number>();
const locks = new Map<string, Promise<unknown>>();

/** Runs `fn` alone for this nest (a chain of promises, one at a time). */
async function alone<T>(nestId: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(nestId) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.catch(() => undefined);
  locks.set(nestId, tail);
  try {
    return await next;
  } finally {
    if (locks.get(nestId) === tail) locks.delete(nestId);
  }
}

/** A note's next turn would pass the cap. `cost`/`calls`: what its earlier turns already spent (recorded, never dropped). */
export class CapReached extends Error {
  constructor(
    readonly cost = 0,
    readonly calls = 0,
  ) {
    super("cap reached");
  }
}

/** One run's or one preview's spend: reserve before each call, settle after, close once its cost is recorded. */
export class SpendSession {
  private holding = 0;
  private closed = false;
  constructor(
    readonly nestId: string,
    private readonly now: string,
  ) {}

  /** Holds `estimate` if recorded + held by everyone + estimate stays within the cap. */
  async reserve(estimate: number): Promise<boolean> {
    return alone(this.nestId, async () => {
      const cap = await capState(this.nestId, this.now);
      const others = held.get(this.nestId) ?? 0;
      if (cap.spent + others + estimate > cap.cap) return false;
      held.set(this.nestId, others + estimate);
      this.holding += estimate;
      return true;
    });
  }

  /** Would `estimate` fit right now? Holds nothing (the check before a note's first call). */
  async fits(estimate: number): Promise<boolean> {
    return alone(this.nestId, async () => {
      const cap = await capState(this.nestId, this.now);
      return cap.spent + (held.get(this.nestId) ?? 0) + estimate <= cap.cap;
    });
  }

  /** A call came back: hold what it really cost instead of its estimate. */
  settle(estimate: number, actual: number): void {
    const delta = actual - estimate;
    this.holding += delta;
    held.set(this.nestId, Math.max(0, (held.get(this.nestId) ?? 0) + delta));
  }

  /** The run's cost is recorded (or nothing was spent): stop holding it. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    const left = Math.max(0, (held.get(this.nestId) ?? 0) - this.holding);
    if (left > 0) held.set(this.nestId, left);
    else held.delete(this.nestId);
    this.holding = 0;
  }
}
