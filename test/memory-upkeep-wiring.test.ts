/**
 * Rollup C review F3.1 / F2: the 60-second upkeep check (distill/schedules.ts
 * startDistillScheduler) calls Memory's scheduler on every tick, with the
 * distill on or off, and never starts a second Memory check while one runs.
 * Deleting the call, or the in-flight guard, fails these.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestApp, setupTestEnv } from "./helpers";

const memory = vi.hoisted(() => ({ calls: 0, release: null as null | (() => void), hold: false }));
vi.mock("../src/memory/scheduler.js", () => ({
  tickMemoryScheduler: async () => {
    memory.calls++;
    if (memory.hold) await new Promise<void>((r) => (memory.release = r));
    return [];
  },
}));

let env: ReturnType<typeof setupTestEnv>;
const setDistill = (on: boolean) => (process.env.DISTILL_ENABLED = on ? "true" : "false");

beforeAll(async () => {
  env = setupTestEnv();
  await createTestApp("key");
});
afterAll(() => {
  delete process.env.DISTILL_ENABLED;
  env.cleanup();
});
afterEach(async () => {
  const { stopDistillScheduler } = await import("../src/distill/schedules.js");
  stopDistillScheduler();
  vi.useRealTimers();
  memory.calls = 0;
  memory.hold = false;
  memory.release?.();
  memory.release = null;
});

describe("the 60-second upkeep check runs Memory", () => {
  for (const distill of [true, false]) {
    it(`with the distill ${distill ? "on" : "off"}: each 60 s tick calls Memory's scheduler once`, async () => {
      setDistill(distill);
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
      const { startDistillScheduler } = await import("../src/distill/schedules.js");
      startDistillScheduler();
      expect(memory.calls).toBe(0);
      await vi.advanceTimersByTimeAsync(60_000);
      await vi.waitFor(() => expect(memory.calls).toBe(1));
      await vi.advanceTimersByTimeAsync(60_000);
      await vi.waitFor(() => expect(memory.calls).toBe(2));
    });
  }

  it("a Memory check still running when the next tick comes: that tick skips Memory, the one after runs it", async () => {
    setDistill(false);
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    memory.hold = true;
    const { startDistillScheduler } = await import("../src/distill/schedules.js");
    startDistillScheduler();
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(memory.release).not.toBeNull());
    // Tick 2 comes while tick 1's check is still judging.
    await vi.advanceTimersByTimeAsync(60_000);
    await new Promise((r) => setTimeout(r, 20));
    expect(memory.calls).toBe(1);
    memory.hold = false;
    memory.release!();
    memory.release = null;
    await new Promise((r) => setTimeout(r, 20));
    await vi.advanceTimersByTimeAsync(60_000);
    await vi.waitFor(() => expect(memory.calls).toBe(2));
  });

  it("memoryUpkeepTick: a second call while one is in flight returns false without calling the scheduler", async () => {
    memory.hold = true;
    const { memoryUpkeepTick } = await import("../src/distill/schedules.js");
    const first = memoryUpkeepTick();
    await vi.waitFor(() => expect(memory.release).not.toBeNull());
    expect(await memoryUpkeepTick()).toBe(false);
    expect(memory.calls).toBe(1);
    memory.release!();
    expect(await first).toBe(true);
    memory.hold = false;
    expect(await memoryUpkeepTick()).toBe(true);
    expect(memory.calls).toBe(2);
  });
});
