import { describe, it, expect } from "vitest";
import { FALLBACK_MS, coalesce, keysFor, startWorkSignals, type WorkSignalDeps } from "./work-events";
import { keys, reads } from "./queries";

describe("PO-1681 what a /me/events signal re-reads", () => {
  it("work.changed re-reads My Work (every count on it) and the alert feed", () => {
    expect(keysFor("work.changed")).toEqual([keys.myWorkAll(), keys.alertFeedAll()]);
  });
  it("chat.changed re-reads the chat unread counts and the alert feed", () => {
    expect(keysFor("chat.changed")).toEqual([keys.chatUnread(), keys.alertFeedAll()]);
  });
  it("EX-9 a resync re-reads everything, since events may have been missed", () => {
    expect(keysFor("resync")).toEqual([keys.myWorkAll(), keys.chatUnread(), keys.alertFeedAll()]);
  });
  it("hello and unknown events re-read nothing", () => {
    expect(keysFor("hello")).toEqual([]);
    expect(keysFor("something.else")).toEqual([]);
  });
  it("the badge read sits under the keys a signal re-reads", () => {
    const badgeKey = reads.myWork({ limit: 1 }).queryKey;
    expect(badgeKey.slice(0, keys.myWorkAll().length)).toEqual([...keys.myWorkAll()]);
    expect(keys.alertFeed("p@x").slice(0, keys.alertFeedAll().length)).toEqual([...keys.alertFeedAll()]);
  });
  it("the push replaces the poll: the My Work read has no timer", () => {
    const o = reads.myWork({ limit: 1 }) as { refetchInterval?: unknown };
    expect(o.refetchInterval).toBeUndefined();
  });
});

describe("coalesce", () => {
  it("runs at once, then once more at the end of a burst, per signal", () => {
    const calls: string[] = [];
    const pending: Array<() => void> = [];
    const run = coalesce((s) => calls.push(s), 1000, { set: (f) => pending.push(f) });
    run("work.changed");
    run("work.changed");
    run("work.changed");
    run("chat.changed");
    expect(calls).toEqual(["work.changed", "chat.changed"]);
    pending.shift()!(); // work cool-down ends: one trailing re-read
    expect(calls).toEqual(["work.changed", "chat.changed", "work.changed"]);
    pending.shift()!(); // chat cool-down ends: nothing more came
    pending.shift()!(); // the trailing work cool-down ends
    expect(calls.length).toBe(3);
    run("work.changed");
    expect(calls.length).toBe(4);
  });
});

/** A fake browser: one lock, one broadcast channel, one clock, per-tab streams. */
function browser() {
  const tabs: Array<{ applied: string[]; opened: number; stopped: number; open: () => void; frame: (e: string) => void; tick: () => void; show: (v: boolean) => void; stop: () => void }> = [];
  const waiting: Array<() => void> = [];
  let held = false;
  const receivers = new Set<(s: string) => void>();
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
    const t = { applied: [] as string[], opened: 0, stopped: 0, open: () => {}, frame: (_e: string) => {}, tick: () => {}, show: (_v: boolean) => {}, stop: () => {} };
    let visible = true;
    let onVisible = () => {};
    const receive = (s: string) => t.applied.push(s);
    receivers.add(receive);
    t.stop = startWorkSignals({
      me: "priya@fernhill.test",
      apply: receive,
      openStream: (h) => {
        t.opened++;
        t.open = () => h.onOpen();
        t.frame = (e) => h.onFrame(e);
        return () => void t.stopped++;
      },
      locks,
      broadcast: (s) => receivers.forEach((r) => r !== receive && r(s)),
      every: (fn, ms) => {
        expect(ms).toBe(FALLBACK_MS);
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
  it("FIX-3 every stream open is a full re-read, the first one included, in every tab", async () => {
    const b = browser();
    const lead = b.tab();
    const follower = b.tab();
    expect([lead.opened, follower.opened]).toEqual([1, 0]);
    lead.open();
    expect(lead.applied).toEqual(["resync"]);
    expect(follower.applied).toEqual(["resync"]);
    lead.frame("chat.changed");
    lead.open(); // the stream dropped and came back
    expect(lead.applied).toEqual(["resync", "chat.changed", "resync"]);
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
    expect(follower.applied).toEqual(["resync"]);
  });

  it("FIX-4 without Web Locks a tab opens no stream and re-reads on the shared timer", () => {
    const t = browser().tab({ locks: undefined });
    expect(t.opened).toBe(0);
    t.tick();
    t.tick();
    expect(t.applied).toEqual(["resync", "resync"]);
  });

  it("FIX-4 with nobody signed in (AUTH_MODE=open) there is no stream, only the timer", () => {
    const t = browser().tab({ me: null });
    expect(t.opened).toBe(0);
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
    expect(lead.applied).toEqual(["resync", "work.changed", "resync"]);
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
