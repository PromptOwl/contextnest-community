import { describe, it, expect } from "vitest";
import { runEventStream, BACKOFF_START_MS } from "./event-stream";

function sseResponse(chunks: string[], status = 200) {
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      for (const s of chunks) c.enqueue(new TextEncoder().encode(s));
      c.close();
    },
  });
  return new Response(status === 200 ? body : null, { status });
}

function harness(responses: Response[]) {
  const calls: Array<{ url: string; lastId: string | null }> = [];
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const deps = {
    fetch: (async (url: string, init: RequestInit) => {
      calls.push({ url, lastId: (init.headers as Record<string, string>)["Last-Event-ID"] ?? null });
      const r = responses.shift();
      if (!r) return new Promise<Response>(() => {});
      return r;
    }) as unknown as typeof fetch,
    setTimeout: (fn: () => void, ms: number) => {
      const t = { fn, ms };
      timers.push(t);
      return t;
    },
    clearTimeout: (t: unknown) => {
      const i = timers.indexOf(t as { fn: () => void; ms: number });
      if (i >= 0) timers.splice(i, 1);
    },
  };
  return { calls, timers, deps };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("runEventStream (the one browser stream reader)", () => {
  it("hands over frames, then reconnects after a drop with Last-Event-ID and the start backoff", async () => {
    const h = harness([sseResponse(["id: 7\nevent: hello\ndata: {}\n\n", ": ping\n\nid: 8\nevent: work.changed\ndata: {\"type\":\"work.changed\"}\n\n"])]);
    const frames: string[] = [];
    let opens = 0;
    let closes = 0;
    const stop = runEventStream("/me/events", { onFrame: (f) => frames.push(f.event), onOpen: () => opens++, onClose: () => closes++ }, h.deps);
    for (let i = 0; i < 5; i++) await flush();
    expect(frames).toEqual(["hello", "work.changed"]);
    expect([opens, closes]).toEqual([1, 1]);
    const retry = h.timers.find((t) => t.ms === BACKOFF_START_MS)!;
    expect(retry).toBeTruthy();
    retry.fn();
    await flush();
    expect(h.calls[1].lastId).toBe("8");
    stop();
  });

  it("stops for good on 404 (not allowed or switched off)", async () => {
    const h = harness([sseResponse([], 404)]);
    runEventStream("/me/events", { onFrame: () => {} }, h.deps);
    for (let i = 0; i < 3; i++) await flush();
    expect(h.timers.length).toBe(0);
    expect(h.calls.length).toBe(1);
  });

  it("backs off 5 s, 10 s, 20 s on repeated failures", async () => {
    const h = harness([sseResponse([], 500), sseResponse([], 500), sseResponse([], 500)]);
    runEventStream("/me/events", { onFrame: () => {} }, h.deps);
    const seen: number[] = [];
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) await flush();
      const t = h.timers.shift()!;
      seen.push(t.ms);
      t.fn();
    }
    expect(seen).toEqual([5_000, 10_000, 20_000]);
  });
});
