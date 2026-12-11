/**
 * How the nest's Stream reads on (red team 2026-12-07): two lists, what is
 * pending and what changed, each with its own place. A list read to its end
 * is not asked for again.
 */
import { describe, it, expect } from "vitest";
import { mergeStreamPages, nextStreamCursor } from "./nest-stream-pages";
import type { NestStreamPage } from "./api";

const page = (over: Partial<NestStreamPage>): NestStreamPage => ({
  filter: "everything",
  needs_decision: 0,
  pending: [],
  pending_total: 0,
  pending_offset: 0,
  decided: [],
  activity: [],
  activity_next_offset: null,
  ...over,
});
const items = (n: number, prefix: string) => Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}` }) as any);

describe("nextStreamCursor", () => {
  it("Given both lists are read to their end, then there is no next page", () => {
    expect(nextStreamCursor(page({ pending: items(2, "p"), pending_total: 2 }), { offset: 0, pendingOffset: 0 })).toBeUndefined();
  });
  it("Given 60 pending and 50 read, then the next page starts at 50 and asks for no more changes", () => {
    expect(nextStreamCursor(page({ pending: items(50, "p"), pending_total: 60 }), { offset: 0, pendingOffset: 0 })).toEqual({ offset: null, pendingOffset: 50 });
  });
  it("Given more changes follow, then the next page starts where the server said", () => {
    expect(nextStreamCursor(page({ activity: items(30, "a"), activity_next_offset: 41 }), { offset: 0, pendingOffset: 0 })).toEqual({ offset: 41, pendingOffset: null });
  });
  it("Given a list was already at its end, then it stays unasked", () => {
    expect(nextStreamCursor(page({ pending_total: 60, activity_next_offset: 90 }), { offset: 60, pendingOffset: null })).toEqual({ offset: 90, pendingOffset: null });
  });
});

describe("mergeStreamPages", () => {
  it("joins the lists in order; the count and the decided come from the first page", () => {
    const merged = mergeStreamPages([
      page({ needs_decision: 60, pending: items(50, "p"), pending_total: 60, decided: items(1, "d"), activity: items(30, "a"), activity_next_offset: 30 }),
      page({ needs_decision: 60, pending: items(10, "q"), pending_total: 60, pending_offset: 50, decided: items(1, "d"), activity: items(5, "b") }),
    ]);
    expect(merged.needs_decision).toBe(60);
    expect(merged.pending).toHaveLength(60);
    expect(merged.activity).toHaveLength(35);
    expect(merged.decided).toHaveLength(1);
  });
  it("drops an item a later page repeats (the list moved between reads)", () => {
    const merged = mergeStreamPages([page({ activity: items(3, "a") }), page({ activity: [...items(1, "a"), ...items(1, "z")] })]);
    expect(merged.activity.map((a) => a.id)).toEqual(["a0", "a1", "a2", "z0"]);
  });
});
