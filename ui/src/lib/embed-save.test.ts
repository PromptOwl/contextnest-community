/** Autosave of a link open in place (PR 806 review B4): no text is lost or saved twice. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { embedSaver } from "./embed-save";

function setup(save: (t: string) => Promise<void>) {
  const onSaved = vi.fn();
  const onError = vi.fn();
  const saver = embedSaver({ save, onSaved, onError });
  saver.loaded("start");
  return { saver, onSaved, onError };
}

describe("embedSaver", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("saves the latest text once, after the delay", async () => {
    const save = vi.fn(async () => {});
    const { saver, onSaved } = setup(save);
    saver.typed("start a");
    saver.typed("start ab");
    await vi.advanceTimersByTimeAsync(800);
    expect(save.mock.calls).toEqual([["start ab"]]);
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(saver.pending()).toBe(false);
  });

  it("typing and deleting it again inside the delay saves nothing", async () => {
    const save = vi.fn(async () => {});
    const { saver } = setup(save);
    saver.typed("start oops");
    saver.typed("start");
    await vi.advanceTimersByTimeAsync(2000);
    expect(save).not.toHaveBeenCalled();
    expect(saver.pending()).toBe(false);
  });

  it("text typed during a slow save waits for it, then is saved", async () => {
    let release = () => {};
    const save = vi.fn(() => new Promise<void>((r) => (release = r)));
    const { saver } = setup(save);
    saver.typed("one");
    await vi.advanceTimersByTimeAsync(800);
    saver.typed("two");
    await vi.advanceTimersByTimeAsync(800);
    expect(save.mock.calls).toEqual([["one"]]);
    expect(saver.pending()).toBe(true);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(save.mock.calls).toEqual([["one"], ["two"]]);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(saver.pending()).toBe(false);
  });

  it("text that failed to save stays pending, is tried again on close, and is handed back", async () => {
    const save = vi.fn(async () => {
      throw new Error("changed");
    });
    const { saver, onError } = setup(save);
    saver.typed("mine");
    await vi.advanceTimersByTimeAsync(800);
    expect(saver.pending()).toBe(true);
    await saver.flush();
    expect(save).toHaveBeenCalledTimes(2);
    expect(onError).toHaveBeenLastCalledWith(expect.any(Error), "mine");
  });
});
