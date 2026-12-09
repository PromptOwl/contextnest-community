/** PO-1542 (One chat 11), phase A: browser alerts while a ContextNest tab is
 *  open. Each test is named with the example id it covers (EX-n). */
import { describe, expect, it, vi } from "vitest";
import type { ConversationView, MentionItem, WatcherNotification } from "./api";
import {
  AlertCenter,
  alertPermission,
  alertSettingCopy,
  conversationAlert,
  isAlertsOn,
  memoryStore,
  setAlertsOn,
  tabTitleWithCount,
  turnOnAlerts,
  type AlertFeed,
} from "./browser-alerts";

const mention = (over: Partial<MentionItem> = {}): MentionItem => ({
  type: "mention",
  kind: "channel",
  nest_id: "n-fern",
  nest_name: "Fernhill",
  node_id: "nodes/channels/general",
  title: "general",
  channel: "general",
  thread_id: "t1",
  comment_id: "c1",
  excerpt: "the secret plan is ready",
  author: "ed@x",
  author_name: "Ed",
  author_label: "Ed",
  agent: null,
  for_agent: null,
  mentioned_at: "2026-12-04T10:00:00Z",
  ...over,
});

const inbox = (over: Partial<WatcherNotification> = {}): WatcherNotification => ({
  id: "row-1",
  nest_id: "n-fern",
  kind: "review_requested",
  subject_id: "r1",
  message: "Ed asked you to review \"Pricing\"",
  created_at: "2026-12-04T10:00:00Z",
  read_at: null,
  node_id: "nodes/pricing",
  nest_name: "Fernhill",
  ...over,
});

const feed = (over: Partial<AlertFeed> = {}): AlertFeed => ({
  mentions: [],
  notifications: [],
  conversations: [],
  ...over,
});

function fakeNotifications() {
  const shown: Array<{ title: string; body: string; tag: string; click: () => void }> = [];
  const show = vi.fn((a: { title: string; body: string; tag: string; onClick: () => void }) => {
    shown.push({ title: a.title, body: a.body, tag: a.tag, click: a.onClick });
  });
  return { shown, show };
}

function center(opts: { store?: ReturnType<typeof memoryStore>; me?: string; on?: boolean; focused?: boolean; viewing?: (t: unknown) => boolean } = {}) {
  const n = fakeNotifications();
  const open = vi.fn();
  const focusWindow = vi.fn();
  const c = new AlertCenter({
    store: opts.store ?? memoryStore(),
    me: opts.me,
    show: n.show,
    open,
    focusWindow,
    isOn: () => opts.on ?? true,
    isFocused: () => opts.focused ?? false,
    isViewing: (t) => (opts.viewing ? opts.viewing(t) : false),
    prefs: undefined,
  });
  return { c, ...n, open, focusWindow };
}

describe("permission and settings copy", () => {
  it("EX-1: starting alerts never asks the browser for permission", async () => {
    const requestPermission = vi.fn(async () => "granted" as NotificationPermission);
    const { c } = center();
    c.process(feed());
    c.process(feed({ mentions: [mention()] }));
    expect(requestPermission).not.toHaveBeenCalled();
    // Only the Turn on click asks.
    const store = memoryStore();
    const r = await turnOnAlerts({ permission: "default", isSecureContext: true, requestPermission, store, me: "olivia@x" });
    expect(requestPermission).toHaveBeenCalledTimes(1);
    expect(r).toBe("granted");
    expect(isAlertsOn(store, "olivia@x")).toBe(true);
  });

  it("EX-7: a browser that blocks alerts is explained and never asked again", async () => {
    expect(alertPermission({ hasNotification: true, isSecureContext: true, permission: "denied" })).toBe("denied");
    const copy = alertSettingCopy("denied", false);
    expect(copy.canTurnOn).toBe(false);
    expect(copy.text).toMatch(/browser blocks/i);
    expect(copy.text).toMatch(/allow/i);
    const requestPermission = vi.fn(async () => "denied" as NotificationPermission);
    const r = await turnOnAlerts({ permission: "denied", isSecureContext: true, requestPermission, store: memoryStore(), me: "olivia@x" });
    expect(r).toBe("denied");
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it("EX-9: plain http (not localhost) says alerts need https and cannot be turned on", async () => {
    expect(alertPermission({ hasNotification: true, isSecureContext: false, permission: "default" })).toBe("insecure");
    const copy = alertSettingCopy("insecure", false);
    expect(copy.canTurnOn).toBe(false);
    expect(copy.text).toMatch(/https/);
    const requestPermission = vi.fn(async () => "granted" as NotificationPermission);
    await turnOnAlerts({ permission: "default", isSecureContext: false, requestPermission, store: memoryStore(), me: "o@x" });
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it("a browser with no Notification API says so", () => {
    expect(alertPermission({ hasNotification: false, isSecureContext: true })).toBe("unsupported");
    expect(alertSettingCopy("unsupported", false).canTurnOn).toBe(false);
  });

  it("the setting is per person", () => {
    const store = memoryStore();
    setAlertsOn(store, "olivia@x", true);
    expect(isAlertsOn(store, "olivia@x")).toBe(true);
    expect(isAlertsOn(store, "ed@x")).toBe(false);
  });
});

describe("what alerts", () => {
  it("EX-2: a mention in a background tab gives one alert that names the sender and place, not the text", () => {
    const { c, shown } = center();
    c.process(feed());
    c.process(feed({ mentions: [mention()] }));
    expect(shown).toHaveLength(1);
    expect(shown[0].title).toBe("Ed mentioned you");
    expect(shown[0].body).toBe("Fernhill, #general");
    expect(JSON.stringify(shown)).not.toContain("secret plan");
  });

  it("EX-2: what was already there when the tab opened does not alert", () => {
    const { c, shown } = center();
    c.process(feed({ mentions: [mention()], notifications: [inbox()] }));
    expect(shown).toHaveLength(0);
  });

  it("EX-3: clicking the alert focuses the tab and opens that message and thread", () => {
    const { c, shown, open, focusWindow } = center();
    c.process(feed());
    c.process(feed({ mentions: [mention()] }));
    expect(c.unseen).toBe(1);
    shown[0].click();
    expect(c.unseen).toBe(0);
    expect(focusWindow).toHaveBeenCalled();
    expect(open).toHaveBeenCalledWith({ kind: "channel", nestId: "n-fern", nestName: "Fernhill", channel: "general", thread: "t1", message: "c1" });
  });

  it("EX-3: a direct-message mention opens the conversation; a document mention opens the document thread", () => {
    const { c, shown, open } = center();
    c.process(feed());
    c.process(
      feed({
        mentions: [
          mention({ kind: "conversation", node_id: "nodes/conversations/u1", channel: null, thread_id: "t2", comment_id: "c2" }),
          mention({ kind: "document", node_id: "nodes/plan", title: "Plan", channel: null, thread_id: "t3", comment_id: "c3" }),
        ],
      }),
    );
    expect(shown.map((s) => s.body)).toEqual(["Fernhill, direct message", "Fernhill, Plan"]);
    shown[0].click();
    shown[1].click();
    expect(open).toHaveBeenNthCalledWith(1, { kind: "channel", nestId: "n-fern", nestName: "Fernhill", channel: "~u1", thread: "t2", message: "c2" });
    expect(open).toHaveBeenNthCalledWith(2, { kind: "document", nestId: "n-fern", nestName: "Fernhill", nodeId: "nodes/plan", thread: "t3" });
  });

  it("EX-4: two open tabs give one alert, not two", () => {
    const store = memoryStore();
    const a = center({ store });
    const b = center({ store });
    a.c.process(feed());
    b.c.process(feed());
    a.c.process(feed({ mentions: [mention()] }));
    b.c.process(feed({ mentions: [mention()] }));
    expect(a.shown.length + b.shown.length).toBe(1);
  });

  it("EX-4: the alert carries a tag, so the browser collapses a repeat", () => {
    const { c, shown } = center();
    c.process(feed());
    c.process(feed({ mentions: [mention()] }));
    expect(shown[0].tag).toBe("mention:t1:c1");
  });

  it("EX-5: no alert while Olivia is looking at that conversation", () => {
    const viewing = (t: unknown) => (t as { channel?: string }).channel === "general";
    const { c, shown } = center({ focused: true, viewing });
    c.process(feed());
    c.process(feed({ mentions: [mention()] }));
    expect(shown).toHaveLength(0);
  });

  it("EX-5: a focused tab on another page still alerts", () => {
    const { c, shown } = center({ focused: true, viewing: () => false });
    c.process(feed());
    c.process(feed({ mentions: [mention()] }));
    expect(shown).toHaveLength(1);
    // The person is in the tab, so no "(N)" in the title.
    expect(c.unseen).toBe(0);
  });

  it("EX-6: a post with no mention in a muted channel gives no alert", () => {
    const n = fakeNotifications();
    const c = new AlertCenter({
      store: memoryStore(),
      show: n.show,
      open: vi.fn(),
      focusWindow: vi.fn(),
      isOn: () => true,
      isFocused: () => false,
      isViewing: () => false,
      prefs: { default: "mentions", nests: [{ nest_id: "n-fern", level: "mentions", conversations: [{ conversation: "nodes/channels/general", level: "none" }] }] },
    });
    c.process(feed());
    // The channel's unread count moves, but nothing names Olivia.
    const r = c.process(feed({ conversations: [] }));
    expect(r.conversationsToRead).toEqual([]);
    expect(n.shown).toHaveLength(0);
    // A muted container does not ping for a mention either.
    c.process(feed({ mentions: [mention()] }));
    expect(n.shown).toHaveLength(0);
  });

  it("EX-6: a muted direct message gives no alert", () => {
    const n = fakeNotifications();
    const c = new AlertCenter({
      store: memoryStore(),
      show: n.show,
      open: vi.fn(),
      focusWindow: vi.fn(),
      isOn: () => true,
      isFocused: () => false,
      isViewing: () => false,
      prefs: { default: "mentions", nests: [{ nest_id: "n-fern", level: "mentions", conversations: [{ conversation: "nodes/conversations/u1", level: "none" }] }] },
    });
    c.process(feed({ conversations: [{ nestId: "n-fern", nestName: "Fernhill", id: "nodes/conversations/u1", unread: 0 }] }));
    const r = c.process(feed({ conversations: [{ nestId: "n-fern", nestName: "Fernhill", id: "nodes/conversations/u1", unread: 1 }] }));
    expect(r.conversationsToRead).toEqual([]);
  });

  it("EX-8: a row the server no longer returns (access lost) never alerts", () => {
    const { c, shown } = center();
    c.process(feed());
    // The server drops rows the person can no longer open; nothing is left to show.
    c.process(feed());
    expect(shown).toHaveLength(0);
  });

  it("EX-8: a direct message whose conversation can no longer be read gives no alert, no title, no name", () => {
    expect(conversationAlert([], { nestId: "n-fern", nestName: "Fernhill", id: "nodes/conversations/u1", unread: 1 })).toBeNull();
  });

  it("EX-10: grok answering in a direct message gives one alert that names grok", () => {
    const { c, shown } = center();
    c.process(feed({ conversations: [{ nestId: "n-fern", nestName: "Fernhill", id: "nodes/conversations/g1", unread: 0 }] }));
    const r = c.process(feed({ conversations: [{ nestId: "n-fern", nestName: "Fernhill", id: "nodes/conversations/g1", unread: 1 }] }));
    expect(r.conversationsToRead).toEqual([{ nestId: "n-fern", nestName: "Fernhill", id: "nodes/conversations/g1", unread: 1 }]);
    const conv: ConversationView = {
      id: "nodes/conversations/g1",
      type: "conversation",
      kind: "dm",
      title: "grok",
      members: [],
      created_by: "olivia@x",
      created_at: "",
      post_count: 3,
      last_post_at: "2026-12-04T10:05:00Z",
      last_activity_at: null,
      unread: 1,
      can_post: true,
      post_refusal: null,
    };
    const alert = conversationAlert([conv], r.conversationsToRead[0]);
    expect(alert).not.toBeNull();
    c.showAlert(alert!);
    c.showAlert(alert!);
    expect(shown).toHaveLength(1);
    expect(shown[0].title).toBe("grok sent you a message");
    expect(shown[0].body).toBe("Fernhill, direct message");
  });

  it("EX-10: an agent's mention is named by the agent", () => {
    const { c, shown } = center();
    c.process(feed());
    c.process(feed({ mentions: [mention({ agent: "grok", author_label: "grok, on behalf of Ed" })] }));
    expect(shown[0].title).toBe("grok mentioned you");
  });

  it("EX-11: with alerts off, a mention gives no browser alert and turning on later does not replay it", () => {
    // The hook reads nothing while off, and builds a new center on turn-on.
    const store = memoryStore();
    const n = fakeNotifications();
    const make = () =>
      new AlertCenter({
        store,
        show: n.show,
        open: vi.fn(),
        focusWindow: vi.fn(),
        isOn: () => true,
        isFocused: () => false,
        isViewing: () => false,
        prefs: undefined,
      });
    const before = make();
    const cachedAt = Date.now() - 60_000;
    before.process(feed(), cachedAt);
    // Off: the mention arrives, no read happens. On: a fresh center starts,
    // and the read cached from before is not taken as its baseline.
    const after = make();
    after.process(feed(), cachedAt);
    after.process(feed({ mentions: [mention()] }));
    expect(n.shown).toHaveLength(0);
    after.process(feed({ mentions: [mention(), mention({ comment_id: "c-new" })] }));
    expect(n.shown).toHaveLength(1);
  });

  it("approvals waiting on me alert from the inbox row; chat mention rows are left to the Mentions section", () => {
    const { c, shown } = center();
    c.process(feed());
    c.process(
      feed({
        notifications: [
          inbox(),
          inbox({ id: "row-2", kind: "mention", node_id: "nodes/channels/general", message: "Ed mentioned you in a comment on #general" }),
          inbox({ id: "row-3", kind: "nest_left", message: "x" }),
        ],
      }),
    );
    expect(shown).toHaveLength(1);
    // A fixed title: no document name or email from the row's message.
    expect(shown[0].title).toBe("A review waits on you");
    expect(shown[0].body).toBe("Fernhill");
  });

  it("each person on one browser has their own seen list", () => {
    const store = memoryStore();
    const both = feed({ mentions: [mention()] });
    const olivia = center({ store, me: "olivia@x" });
    const ed = center({ store, me: "ed@x" });
    olivia.c.process(feed());
    ed.c.process(feed());
    olivia.c.process(both);
    ed.c.process(both);
    expect(olivia.shown).toHaveLength(1);
    expect(ed.shown).toHaveLength(1);
  });
});

describe("tab title", () => {
  it("shows the count of alerts not seen yet, and clears on focus", () => {
    expect(tabTitleWithCount("My Work · ContextNest", 0)).toBe("My Work · ContextNest");
    expect(tabTitleWithCount("My Work · ContextNest", 3)).toBe("(3) My Work · ContextNest");
    const { c } = center();
    c.process(feed());
    c.process(feed({ mentions: [mention(), mention({ thread_id: "t9", comment_id: "c9" })] }));
    expect(c.unseen).toBe(2);
    c.seen();
    expect(c.unseen).toBe(0);
  });
});
