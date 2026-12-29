import { describe, it, expect, vi } from "vitest";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { COALESCE_MS, FALLBACK_MS, FRESH_MS, NO_STREAM_MS, reread as rereadQueries, coalesce, createLiveChat, filtersFor, filtersForAll, isNestReviewKey, startWorkSignals, type LiveChatMessage, type WorkFilter, type WorkSignalDeps } from "./work-events";
import { keys, reads } from "./queries";

/** Which of these keys a signal re-reads. */
function reread(signal: string, ...queryKeys: Array<readonly unknown[]>): Array<readonly unknown[]> {
  const hits = (f: WorkFilter, k: readonly unknown[]) =>
    "predicate" in f ? f.predicate({ queryKey: k }) : f.queryKey.every((part, i) => k[i] === part);
  return queryKeys.filter((k) => filtersFor(signal).some((f) => hits(f, k)));
}

describe("PO-1681 what a /me/events signal re-reads", () => {
  const nest = "n-1";
  const all = [
    keys.myWork(1),
    keys.homeRail(),
    keys.alertFeed("p@x"),
    keys.chatUnread(),
    keys.myDrafts(100),
    keys.reviewQueue(nest, "pending", "nodes/a"),
    keys.reviewQueue(nest, "pending"),
    keys.nestDecisionCount(nest),
    keys.nestStreamPage(nest, "needs_decision"),
    keys.node(nest, "nodes/a"),
    keys.nodes(nest),
  ];
  it("#767 W-1 W-2 W-3 work.changed re-reads My Work, Home, the alert feed, My Drafts (Sent back), and every nest's Stream and review queue", () => {
    expect(reread("work.changed", ...all)).toEqual([
      keys.myWork(1),
      keys.homeRail(),
      keys.alertFeed("p@x"),
      keys.myDrafts(100),
      keys.reviewQueue(nest, "pending", "nodes/a"),
      keys.reviewQueue(nest, "pending"),
      keys.nestDecisionCount(nest),
      keys.nestStreamPage(nest, "needs_decision"),
    ]);
  });
  it("chat.changed re-reads the chat unread counts and the alert feed", () => {
    expect(reread("chat.changed", ...all)).toEqual([keys.alertFeed("p@x"), keys.chatUnread()]);
  });
  it("EX-9 a resync re-reads everything a signal can, since events may have been missed", () => {
    expect(reread("resync", ...all)).toEqual(all.filter((k) => k[3] !== "nodes"));
  });
  it("hello and unknown events re-read nothing", () => {
    expect(filtersFor("hello")).toEqual([]);
    expect(filtersFor("something.else")).toEqual([]);
  });
  it("a nest's review reads are told apart by the key's shape, not its nest", () => {
    expect(isNestReviewKey(keys.reviewQueue("x", "pending"))).toBe(true);
    expect(isNestReviewKey(keys.nestStream("x"))).toBe(true);
    expect(isNestReviewKey(keys.node("x", "nodes/stream"))).toBe(false);
    expect(isNestReviewKey(keys.settings("x"))).toBe(false);
  });
  it("the push replaces the poll: My Work, Home, the review queue and the Stream badge have no timer", () => {
    for (const o of [reads.myWork({ limit: 1 }), reads.myWorkCount(), reads.homeRail(), reads.reviewQueue("x"), reads.nestDecisionCount("x")] as Array<{ refetchInterval?: unknown }>) {
      expect(o.refetchInterval).toBeUndefined();
    }
  });
});

describe("PO-2078 EX-2: a burst of changes is one re-read per tab", () => {
  /** A fake clock: timers run when the test moves time on. */
  function clock() {
    let now = 0;
    const timers: Array<{ at: number; f: () => void }> = [];
    return {
      set: (f: () => void, ms: number) => void timers.push({ at: now + ms, f }),
      advance(ms: number) {
        now += ms;
        for (const t of timers.filter((t) => t.at <= now)) {
          timers.splice(timers.indexOf(t), 1);
          t.f();
        }
      },
    };
  }

  it("EX-2 ten nest changes within 2 s cause at most one My Work re-read", () => {
    const t = clock();
    const flushes: string[][] = [];
    const run = coalesce((signals) => flushes.push(signals), COALESCE_MS, t);
    for (let i = 0; i < 10; i++) {
      run("work.changed");
      t.advance(199);
    }
    t.advance(COALESCE_MS);
    expect(flushes).toEqual([["work.changed"]]);
    // My Work's key family is re-read once, however many signals came.
    const myWork = flushes.flatMap((s) => filtersForAll(s)).filter((f) => "queryKey" in f && f.queryKey.join() === keys.myWorkAll().join());
    expect(myWork).toHaveLength(1);
  });

  it("EX-2 the last signal of a 2 s burst, up to 1 s late from the server, rides the same re-read", () => {
    const t = clock();
    const flushes: string[][] = [];
    const run = coalesce((signals) => flushes.push(signals), COALESCE_MS, t);
    // The server groups signals twice, 500 ms each (src/shared/burst.ts).
    for (let at = 0; at <= 3_000; at += 500) {
      run("work.changed");
      if (at < 3_000) t.advance(500);
    }
    t.advance(COALESCE_MS * 2);
    expect(flushes).toEqual([["work.changed"]]);
  });

  it("EX-2 a resync in the same burst rides the same re-read", () => {
    const t = clock();
    const flushes: string[][] = [];
    const run = coalesce((signals) => flushes.push(signals), COALESCE_MS, t);
    run("work.changed");
    run("resync");
    run("chat.changed");
    t.advance(COALESCE_MS);
    expect(flushes).toEqual([["work.changed", "resync", "chat.changed"]]);
    const keysOf = filtersForAll(flushes[0]).map((f) => ("queryKey" in f ? f.queryKey.join() : "predicate"));
    expect(new Set(keysOf).size).toBe(keysOf.length);
  });

  it("EX-2 a change after the re-read gets its own, later one", () => {
    const t = clock();
    const flushes: string[][] = [];
    const run = coalesce((signals) => flushes.push(signals), COALESCE_MS, t);
    run("work.changed");
    t.advance(COALESCE_MS);
    run("work.changed");
    expect(flushes).toHaveLength(1);
    t.advance(COALESCE_MS);
    expect(flushes).toHaveLength(2);
  });

  it("EX-2 changes during a slow re-read wait for it, then get one of their own", async () => {
    const t = clock();
    const flushes: string[][] = [];
    let finish = () => {};
    const run = coalesce((signals) => {
      flushes.push(signals);
      return new Promise<void>((r) => (finish = r));
    }, COALESCE_MS, t);
    run("work.changed");
    t.advance(COALESCE_MS);
    for (let i = 0; i < 5; i++) {
      run("work.changed");
      t.advance(COALESCE_MS);
    }
    expect(flushes).toHaveLength(1);
    finish();
    await new Promise((r) => setTimeout(r, 0));
    t.advance(COALESCE_MS);
    expect(flushes).toHaveLength(2);
  });

  it("EX-2 after cancel (sign-out) nothing re-reads", () => {
    const t = clock();
    const flushes: string[][] = [];
    const run = coalesce((signals) => flushes.push(signals), COALESCE_MS, t);
    run("work.changed");
    run.cancel();
    t.advance(COALESCE_MS);
    run("work.changed");
    t.advance(COALESCE_MS);
    expect(flushes).toEqual([]);
  });

  it("EX-2 never two in flight: a re-read aborts the read it replaces (the count passes the query's signal)", async () => {
    const seen: Array<AbortSignal | null | undefined> = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      seen.push(init?.signal);
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    try {
      const ctl = new AbortController();
      const o = reads.myWorkCount();
      await (o.queryFn as (ctx: { signal: AbortSignal }) => Promise<unknown>)({ signal: ctl.signal });
      expect(seen[0]).toBe(ctl.signal);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("EX-1 the count reads the day at each fetch, so a tab open past midnight counts the new day's overdue tasks", async () => {
    const urls: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: unknown) => {
      urls.push(String(url));
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    vi.useFakeTimers();
    try {
      const o = reads.myWorkCount();
      const run = () => (o.queryFn as (ctx: { signal: AbortSignal }) => Promise<unknown>)({ signal: new AbortController().signal });
      vi.setSystemTime(new Date(2026, 11, 23, 23, 59));
      await run();
      vi.setSystemTime(new Date(2026, 11, 24, 0, 1));
      await run();
      expect(urls[0]).toContain("today=2026-12-23");
      expect(urls[1]).toContain("today=2026-12-24");
    } finally {
      vi.useRealTimers();
      globalThis.fetch = realFetch;
    }
  });

  it("EX-1 the badge, the ribbon and the preview share the count read, under My Work's key family", () => {
    const k = reads.myWorkCount().queryKey;
    expect(keys.myWorkAll().every((part, i) => k[i] === part)).toBe(true);
  });
});

describe("PO-2078 EX-2: a slow badge read when the tab is shown again", () => {
  /** A shown badge whose re-read (the tab-focus one) is still running. */
  const slowRead = () => {
    const qc = new QueryClient();
    qc.setQueryData(keys.myWorkCount(), {}, { updatedAt: 1 });
    const reads: AbortSignal[] = [];
    const finish: Array<() => void> = [];
    const stop = new QueryObserver(qc, {
      queryKey: keys.myWorkCount(),
      queryFn: ({ signal }) => (reads.push(signal), new Promise<object>((r) => finish.push(() => r({})))),
    }).subscribe(() => {});
    return { qc, reads, end: () => (finish.forEach((f) => f()), stop()) };
  };

  it("EX-2 a resync joins the running read: one read, not cancelled", async () => {
    const { qc, reads, end } = slowRead();
    const done = rereadQueries(qc, ["resync"]);
    expect(reads.map((s) => s.aborted)).toEqual([false]);
    end();
    await done;
  });
  it("EX-2 a real change replaces the running read, which may predate it", async () => {
    const { qc, reads, end } = slowRead();
    const done = rereadQueries(qc, ["resync", "work.changed"]);
    expect(reads.map((s) => s.aborted)).toEqual([true, false]);
    end();
    await done;
  });
});

describe("po-1998: the first stream open does not load again what just loaded", () => {
  const NOW = 1_000_000_000;
  const setup = () => {
    const qc = new QueryClient();
    qc.setQueryData(keys.myWorkCount(), {}, { updatedAt: NOW - 2_000 });
    qc.setQueryData(keys.myDrafts(1), {}, { updatedAt: NOW - FRESH_MS - 1 });
    qc.setQueryData(keys.reviewQueue("n-1", "pending"), {}, { updatedAt: NOW - 2_000 });
    qc.setQueryData(keys.nestDecisionCount("n-1"), {}, { updatedAt: NOW - FRESH_MS - 1 });
    qc.setQueryData(keys.settings("n-1"), {}, { updatedAt: 1 });
    const stale = () =>
      [keys.myWorkCount(), keys.myDrafts(1), keys.reviewQueue("n-1", "pending"), keys.nestDecisionCount("n-1"), keys.settings("n-1")].map(
        (k) => qc.getQueryState(k)!.isInvalidated,
      );
    return { qc, stale };
  };

  it("opened re-reads only the counts older than FRESH_MS", async () => {
    const { qc, stale } = setup();
    await rereadQueries(qc, ["opened"], NOW);
    expect(stale()).toEqual([false, true, false, true, false]);
  });
  it("resync re-reads every count, fresh or not", async () => {
    const { qc, stale } = setup();
    await rereadQueries(qc, ["resync"], NOW);
    expect(stale()).toEqual([true, true, true, true, false]);
  });
  it("a real change in the same burst still re-reads what it names, however fresh", async () => {
    const { qc, stale } = setup();
    await rereadQueries(qc, ["opened", "work.changed"], NOW);
    expect(stale()).toEqual([true, true, true, true, false]);
  });
  it("opened leaves a first load that is still running alone", async () => {
    const qc = new QueryClient();
    let calls = 0;
    let finish = (_v: unknown) => {};
    const load = qc.fetchQuery({ queryKey: keys.chatUnread(), queryFn: () => (calls++, new Promise((r) => (finish = r))) });
    await rereadQueries(qc, ["opened"], NOW);
    expect(qc.getQueryState(keys.chatUnread())!.isInvalidated).toBe(false);
    finish({});
    await load;
    expect(calls).toBe(1);
  });
});

/** A fake browser: one lock, one broadcast channel, one clock, per-tab streams. */
function browser() {
  const tabs: Array<{ applied: string[]; chat: LiveChatMessage[]; opened: number; stopped: number; open: () => void; close: () => void; frame: (e: string, data?: string) => void; tick: () => void; show: (v: boolean) => void; stop: () => void }> = [];
  const waiting: Array<() => void> = [];
  let held = false;
  const receivers = new Set<(s: string | LiveChatMessage) => void>();
  const locks = {
    request: (_name: string, opts: { signal: AbortSignal }, run: () => Promise<void>) =>
      new Promise<void>((resolve) => {
        const start = () => {
          if (opts.signal.aborted) return resolve();
          held = true;
          void run().then(() => {
            held = false;
            resolve();
            waiting.shift()?.();
          });
        };
        if (held) waiting.push(start);
        else start();
      }),
  };
  const tab = (over: Partial<WorkSignalDeps> = {}) => {
    const t = { applied: [] as string[], chat: [] as LiveChatMessage[], opened: 0, stopped: 0, every: 0, open: () => {}, close: () => {}, frame: (_e: string, _d?: string) => {}, tick: () => {}, show: (_v: boolean) => {}, stop: () => {} };
    let visible = true;
    let onVisible = () => {};
    const hearers = new Set<(m: LiveChatMessage) => void>();
    const receive = (s: string | LiveChatMessage) => {
      if (typeof s === "string") return void t.applied.push(s);
      t.chat.push(s);
      hearers.forEach((h) => h(s));
    };
    receivers.add(receive);
    t.stop = startWorkSignals({
      me: "priya@fernhill.test",
      apply: (s) => void t.applied.push(s),
      chat: (m) => void t.chat.push(m),
      onChatMessage: (fn) => {
        hearers.add(fn);
        return () => void hearers.delete(fn);
      },
      now: () => 1000 + t.opened,
      openStream: (h) => {
        t.opened++;
        t.open = () => h.onOpen();
        t.close = () => h.onClose();
        t.frame = (e, d = "{}") => h.onFrame(e, d);
        return () => void t.stopped++;
      },
      locks,
      broadcast: (s) => receivers.forEach((r) => r !== receive && r(s)),
      every: (fn, ms) => {
        t.every = ms;
        t.tick = fn;
        return () => void (t.tick = () => {});
      },
      visible: () => visible,
      onVisible: (fn) => {
        onVisible = fn;
        return () => {};
      },
      ...over,
    });
    t.show = (v) => {
      visible = v;
      if (v) onVisible();
    };
    tabs.push(t);
    return t;
  };
  return { tab };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("PO-1681 red-team: when a tab re-reads its counts", () => {
  it("FIX-3 every stream open is a re-read in every tab; a tab's own first one (po-1998) is `opened`, which skips what just loaded", async () => {
    const b = browser();
    const lead = b.tab();
    const follower = b.tab();
    expect([lead.opened, follower.opened]).toEqual([1, 0]);
    lead.open();
    expect(lead.applied).toEqual(["opened"]);
    expect(follower.applied).toEqual(["resync"]);
    lead.frame("chat.changed");
    lead.open(); // the stream dropped and came back
    expect(lead.applied).toEqual(["opened", "chat.changed", "resync"]);
    expect(follower.applied).toEqual(["resync", "chat.changed", "resync"]);
  });

  it("FIX-3 a follower that takes over as leader opens the stream and re-reads", async () => {
    const b = browser();
    const lead = b.tab();
    const follower = b.tab();
    lead.open();
    follower.applied.length = 0;
    lead.stop(); // the leading tab closes
    await settle();
    expect(lead.stopped).toBe(1);
    expect(follower.opened).toBe(1);
    follower.open();
    expect(follower.applied).toEqual(["opened"]);
  });

  it("FIX-4 without Web Locks a tab opens no stream and re-reads on the shared timer", () => {
    const t = browser().tab({ locks: undefined });
    expect(t.opened).toBe(0);
    expect(t.every).toBe(NO_STREAM_MS); // plain-HTTP LAN host: no slower than before the stream
    expect(browser().tab().every).toBe(FALLBACK_MS);
    t.tick();
    t.tick();
    expect(t.applied).toEqual(["resync", "resync"]);
  });

  it("FIX-4 with nobody signed in (AUTH_MODE=open) there is no stream, only the timer", () => {
    const t = browser().tab({ me: null });
    expect(t.opened).toBe(0);
    expect(t.every).toBe(NO_STREAM_MS);
    t.tick();
    expect(t.applied).toEqual(["resync"]);
  });

  it("FIX-5 a healthy stream does not stop the timer: another instance may have written the change", () => {
    const b = browser();
    const lead = b.tab();
    const follower = b.tab();
    lead.open();
    lead.frame("work.changed");
    lead.tick();
    follower.tick();
    expect(lead.applied).toEqual(["opened", "work.changed", "resync"]);
    expect(follower.applied).toEqual(["resync", "work.changed", "resync"]);
  });

  it("FIX-4 a hidden tab skips the timer and re-reads once when it is shown again", () => {
    const t = browser().tab({ locks: undefined });
    t.show(false);
    t.tick();
    expect(t.applied).toEqual([]);
    t.show(true);
    expect(t.applied).toEqual(["resync"]);
  });

  it("FIX-4 the timer is one slow rate, between 60 and 120 s", () => {
    expect(FALLBACK_MS).toBeGreaterThanOrEqual(60_000);
    expect(FALLBACK_MS).toBeLessThanOrEqual(120_000);
  });

  it("stopping ends the stream, the timer and the wait for the lock", async () => {
    const b = browser();
    const lead = b.tab();
    const follower = b.tab();
    follower.stop();
    lead.stop();
    await settle();
    expect(follower.opened).toBe(0);
    lead.tick();
    expect(lead.applied).toEqual([]);
  });
});

describe("#767 W-4 one live stream per browser: chat rides /me/events", () => {
  const frame = { nest_id: "n-1", event: { type: "message.new", conversation: "nodes/channels/general", author: "dana@x" } };

  it("five chat tabs hold one stream, and a chat event in it reaches every tab", async () => {
    const b = browser();
    const tabs = [b.tab(), b.tab(), b.tab(), b.tab(), b.tab()];
    tabs[0].open();
    tabs[0].frame("chat.event", JSON.stringify(frame));
    expect(tabs.reduce((n, t) => n + t.opened, 0)).toBe(1);
    for (const t of tabs) expect(t.chat).toContainEqual({ kind: "event", frame });
    // A chat event is not a count signal: nothing is re-read for it.
    expect(tabs.map((t) => t.applied)).toEqual([["opened"], ["resync"], ["resync"], ["resync"], ["resync"]]);
  });

  it("the stream's tab says when it is up and since when; a tab that opens later asks", async () => {
    const b = browser();
    const lead = b.tab();
    lead.open();
    expect(lead.chat).toContainEqual({ kind: "live", up: true, since: 1001 });
    const late = b.tab();
    expect(late.chat).toContainEqual({ kind: "live", up: true, since: 1001 });
    lead.close();
    expect(late.chat[late.chat.length - 1]).toEqual({ kind: "live", up: false, since: null });
  });

  it("a tab's chat screens re-read on each new stream, not on a repeated answer", () => {
    const live = createLiveChat();
    const seen: string[] = [];
    live.listen({ onEvent: (f) => seen.push(f.event.type), onReset: () => seen.push("reset"), onLive: (up) => seen.push(up ? "up" : "down") });
    live.receive({ kind: "live", up: true, since: 1 });
    live.receive({ kind: "live", up: true, since: 1 });
    live.receive({ kind: "event", frame });
    live.receive({ kind: "live", up: false, since: null });
    live.receive({ kind: "live", up: true, since: 2 });
    expect(seen).toEqual(["up", "reset", "message.new", "down", "up", "reset"]);
    expect(live.isUp()).toBe(true);
  });
});
