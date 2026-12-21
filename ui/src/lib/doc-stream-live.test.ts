import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { QueryClient, QueryObserver } from "@tanstack/react-query";

// CN-LIVE-005: the Stream's live review read must re-read on every signal.
describe("the Stream's live review query re-reads on a signal", () => {
  const run = async (seeded: boolean) => {
    const qc = new QueryClient();
    let calls = 0;
    let release: (() => void) | null = null;
    const obs = new QueryObserver(qc, {
      queryKey: ["live"],
      staleTime: Infinity,
      queryFn: () =>
        new Promise<number>((resolve) => {
          const n = ++calls;
          release = () => resolve(n);
          if (n > 1) resolve(n);
        }),
      ...(seeded ? { initialData: 0 } : {}),
    });
    const stop = obs.subscribe(() => {});
    // The change lands while a first fetch (if any) is still in flight.
    const done = qc.invalidateQueries({ queryKey: ["live"] });
    (release as (() => void) | null)?.();
    await done;
    stop();
    return { calls, data: qc.getQueryData<number>(["live"]) };
  };

  it("without data, a signal during the first fetch joins it and is lost (the bug)", async () => {
    expect((await run(false)).calls).toBe(1);
  });

  it("seeded with a page, a signal always fetches afresh", async () => {
    const r = await run(true);
    expect(r.calls).toBe(1);
    expect(r.data).toBe(1);
  });

  it("DocStream seeds its live review query", () => {
    const src = readFileSync(join(__dirname, "../components/DocStream.tsx"), "utf8");
    expect(src).toMatch(/staleTime: Infinity,[\s\S]{0,400}initialData: EMPTY_STREAM_PAGE/);
  });
});
