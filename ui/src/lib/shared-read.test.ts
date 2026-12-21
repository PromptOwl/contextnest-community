import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sharedRead } from "./shared-read";

/** Tabs of one browser: one lock queue and one storage, as the real ones. */
function browser() {
  let tail: Promise<unknown> = Promise.resolve();
  const map = new Map<string, string>();
  let clock = 0;
  return {
    advance: (ms: number) => (clock += ms),
    env: {
      locks: { request: <R>(_n: string, fn: () => Promise<R>) => { const run = tail.then(fn); tail = run.catch(() => {}); return run; } },
      store: { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) },
      now: () => clock,
    },
  };
}

describe("PO-1806: tabs share the unread-count read", () => {
  it("EX-1: four tabs hearing one signal make one request, and all get the count", async () => {
    const b = browser();
    let calls = 0;
    const read = async () => ({ total: ++calls });
    const out = await Promise.all([1, 2, 3, 4].map(() => sharedRead("chat-unread", read, 1_500, b.env)));
    expect(calls).toBe(1);
    expect(out).toEqual([{ total: 1 }, { total: 1 }, { total: 1 }, { total: 1 }]);
  });

  it("EX-2: the next signal after the window reads again, so one tab stays current", async () => {
    const b = browser();
    let calls = 0;
    const read = async () => ++calls;
    expect(await sharedRead("k", read, 1_500, b.env)).toBe(1);
    b.advance(1_600);
    expect(await sharedRead("k", read, 1_500, b.env)).toBe(2);
  });

  it("an entry from the future (clock moved back) is a miss, not fresh for ever", async () => {
    const b = browser();
    let calls = 0;
    const read = async () => ++calls;
    b.advance(10_000);
    expect(await sharedRead("k", read, 1_500, b.env)).toBe(1);
    b.advance(-5_000);
    expect(await sharedRead("k", read, 1_500, b.env)).toBe(2);
  });

  it("a failed read stores nothing, so the next tab asks the server", async () => {
    const b = browser();
    await expect(sharedRead("k", async () => { throw new Error("429"); }, 1_500, b.env)).rejects.toThrow("429");
    expect(await sharedRead("k", async () => 7, 1_500, b.env)).toBe(7);
  });

  it("without Web Locks it just reads", async () => {
    expect(await sharedRead("k", async () => 3, 1_500, { now: () => 0 })).toBe(3);
  });

  it("the chat unread read goes through it", () => {
    const src = readFileSync(join(__dirname, "queries.ts"), "utf8");
    expect(src).toContain('sharedRead("chat-unread", () => api.getChatUnread())');
  });
});
