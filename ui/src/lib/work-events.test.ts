import { describe, it, expect } from "vitest";
import { coalesce, keysFor } from "./work-events";
import { keys, reads } from "./queries";

describe("PO-1681 what a /me/events signal re-reads", () => {
  it("work.changed re-reads My Work (every count on it) and the alert feed", () => {
    expect(keysFor("work.changed")).toEqual([keys.myWorkAll(), keys.alertFeedAll()]);
  });
  it("chat.changed re-reads the chat unread counts and the alert feed", () => {
    expect(keysFor("chat.changed")).toEqual([keys.chatUnread(), keys.alertFeedAll()]);
  });
  it("EX-9 a reconnect re-reads everything, since events may have been missed", () => {
    expect(keysFor("reconnect")).toEqual([keys.myWorkAll(), keys.chatUnread(), keys.alertFeedAll()]);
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
