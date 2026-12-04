/**
 * Browser alerts (PO-1542, One chat 11, phase A): a system notification when
 * someone mentions me, sends me a direct message, or an approval waits on me,
 * while a ContextNest tab is open (on screen or not).
 *
 * The rules live here as plain code so they test without a browser; the hook
 * (`useBrowserAlerts`) wires them to `Notification`, localStorage and the app's
 * navigation. Nothing here asks the browser for permission on its own: only
 * `turnOnAlerts`, called from a Turn on click, does (EX-1).
 *
 * The data is what the app already reads: the open mentions and the unread
 * inbox rows from `/me/work`, and the unread counts from `/me/chat/unread`.
 * The server already drops what the person can no longer open (EX-8) and
 * leaves muted people out of the inbox; the mute is applied here as well for
 * mentions and direct messages, which the server lists even when muted.
 *
 * An alert names the sender and the place, never the message text.
 */
import type { ChatPreferences, ConversationView, MentionItem, WatcherNotification } from "./api";
import { keyOfConversationId, levelFor } from "./chat-live";

// ─── Permission and the setting ──────────────────────────────────────────

export type AlertPermission = "unsupported" | "insecure" | "default" | "granted" | "denied";

export function alertPermission(env: { hasNotification: boolean; isSecureContext: boolean; permission?: NotificationPermission }): AlertPermission {
  if (!env.hasNotification) return "unsupported";
  // Browsers only allow notifications on https or localhost (EX-9).
  if (!env.isSecureContext) return "insecure";
  return env.permission ?? "default";
}

/** The line the setting shows, and whether Turn on is offered. */
export function alertSettingCopy(p: AlertPermission, on: boolean): { text: string; canTurnOn: boolean } {
  switch (p) {
    case "unsupported":
      return { text: "This browser cannot show alerts.", canTurnOn: false };
    case "insecure":
      return { text: "Browser alerts need https. Ask your admin to serve ContextNest over https.", canTurnOn: false };
    case "denied":
      return {
        text: "Your browser blocks alerts from this site. To allow them, open the site settings next to the address bar, allow notifications, then reload the page.",
        canTurnOn: false,
      };
    case "granted":
      return on
        ? { text: "On. You get an alert when someone mentions you, sends you a direct message, or an approval waits on you.", canTurnOn: false }
        : { text: "Off. Turn on to get an alert when someone mentions you or sends you a direct message.", canTurnOn: true };
    default:
      return { text: "Get an alert when someone mentions you or sends you a direct message, even when this tab is in the background.", canTurnOn: true };
  }
}

/** Where small per-person flags are kept (localStorage in the browser). */
export interface AlertStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
}

export function memoryStore(): AlertStore {
  const m = new Map<string, string>();
  return { get: (k) => m.get(k) ?? null, set: (k, v) => void m.set(k, v) };
}

const onKey = (me: string) => `cn.alerts.on:${me.toLowerCase()}`;
const seenKey = "cn.alerts.seen";

export function isAlertsOn(store: AlertStore, me: string | null | undefined): boolean {
  return !!me && store.get(onKey(me)) === "1";
}

export function setAlertsOn(store: AlertStore, me: string, on: boolean): void {
  store.set(onKey(me), on ? "1" : "0");
}

/**
 * The Turn on click. Asks the browser only when it has not answered yet; a
 * denied or insecure page is never asked (EX-7, EX-9). Returns the answer.
 */
export async function turnOnAlerts(params: {
  permission: NotificationPermission;
  isSecureContext: boolean;
  requestPermission: () => Promise<NotificationPermission>;
  store: AlertStore;
  me: string;
}): Promise<NotificationPermission> {
  if (!params.isSecureContext || params.permission === "denied") return "denied";
  const answer = params.permission === "granted" ? "granted" : await params.requestPermission();
  if (answer === "granted") setAlertsOn(params.store, params.me, true);
  return answer;
}

export function tabTitleWithCount(title: string, count: number): string {
  return count > 0 ? `(${count > 99 ? "99+" : count}) ${title}` : title;
}

// ─── What alerts ─────────────────────────────────────────────────────────

/** Where clicking an alert goes. `channel` is a channel name or `~<uuid>` for a conversation. */
export type AlertTarget =
  | { kind: "channel"; nestId: string; nestName: string; channel: string; thread: string | null }
  | { kind: "document"; nestId: string; nestName: string; nodeId: string; thread: string | null }
  /** A change waiting on my review: opens in My Work's review pane. */
  | { kind: "review"; nestId: string; nestName: string; nodeId: string }
  | { kind: "nest"; nestId: string; nestName: string };

export interface Alert {
  /** One event, one key: the dedupe across tabs and the browser's tag. */
  key: string;
  title: string;
  body: string;
  target: AlertTarget;
  /** The chat container or document, for the mute and the "looking at it" check. */
  nodeId: string | null;
}

export interface ConversationUnread {
  nestId: string;
  nestName: string;
  /** The conversation's node id, `nodes/conversations/<uuid>`. */
  id: string;
  unread: number;
}

export interface AlertFeed {
  mentions: MentionItem[];
  notifications: WatcherNotification[];
  conversations: ConversationUnread[];
}

/** Inbox kinds that alert: a mention outside chat, a reply, a post someone
 *  chose "every message" for, and approvals that wait on me. */
const ALERT_KINDS = new Set([
  "mention",
  "comment_reply",
  "comment",
  "review_requested",
  "review_escalated",
  "deletion_requested",
  "access_requested",
  "assigned",
]);

const REVIEW_KINDS = new Set(["review_requested", "review_escalated"]);

const isChatNode = (id: string | null | undefined) => !!id && /^nodes\/(channels|conversations)\//.test(id);
const isConversationNode = (id: string | null | undefined) => !!id && /^nodes\/conversations\//.test(id);
const channelName = (id: string) => id.replace(/^nodes\/channels\//, "");

function clip(s: string, n = 120): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

export function mentionAlert(m: MentionItem): Alert {
  const who = m.agent ?? m.author_name ?? m.author_label ?? m.author;
  const title = m.for_agent ? `${who} mentioned @${m.for_agent}` : `${who} mentioned you`;
  const conv = m.kind === "conversation" ? keyOfConversationId(m.node_id) : null;
  if (conv) {
    return {
      key: `mention:${m.thread_id}:${m.comment_id}`,
      title,
      body: `${m.nest_name}, direct message`,
      target: { kind: "channel", nestId: m.nest_id, nestName: m.nest_name, channel: conv, thread: m.thread_id },
      nodeId: m.node_id,
    };
  }
  if (m.kind === "channel" && m.channel) {
    return {
      key: `mention:${m.thread_id}:${m.comment_id}`,
      title,
      body: `${m.nest_name}, #${m.channel}`,
      target: { kind: "channel", nestId: m.nest_id, nestName: m.nest_name, channel: m.channel, thread: m.thread_id },
      nodeId: m.node_id,
    };
  }
  return {
    key: `mention:${m.thread_id}:${m.comment_id}`,
    title,
    body: `${m.nest_name}, ${m.title}`,
    target: { kind: "document", nestId: m.nest_id, nestName: m.nest_name, nodeId: m.node_id, thread: m.thread_id },
    nodeId: m.node_id,
  };
}

/** An inbox row → an alert, or null when it does not alert. A chat mention
 *  row is left to the Mentions section, and a post in a conversation to the
 *  direct-message path, so one event never alerts twice. */
export function inboxAlert(n: WatcherNotification): Alert | null {
  if (!ALERT_KINDS.has(n.kind)) return null;
  if (n.kind === "mention" && isChatNode(n.node_id)) return null;
  if (n.kind === "comment" && isConversationNode(n.node_id)) return null;
  const node = n.node_id ?? null;
  const target: AlertTarget =
    node && isChatNode(node)
      ? { kind: "channel", nestId: n.nest_id, nestName: n.nest_name, channel: keyOfConversationId(node) ?? channelName(node), thread: null }
      : node && REVIEW_KINDS.has(n.kind)
        ? { kind: "review", nestId: n.nest_id, nestName: n.nest_name, nodeId: node }
        : node
        ? { kind: "document", nestId: n.nest_id, nestName: n.nest_name, nodeId: node, thread: null }
        : { kind: "nest", nestId: n.nest_id, nestName: n.nest_name };
  return { key: `inbox:${n.id}`, title: clip(n.message), body: n.nest_name, target, nodeId: node };
}

/** A direct or group message → an alert, from the conversation list read
 *  after its unread count went up. Null when the conversation is gone from
 *  the list (no access any more, EX-8). */
export function conversationAlert(list: ConversationView[], c: ConversationUnread): Alert | null {
  const conv = list.find((x) => x.id === c.id);
  if (!conv) return null;
  const key = keyOfConversationId(conv.id);
  if (!key) return null;
  const dm = conv.kind === "dm";
  return {
    key: `conversation:${conv.id}:${conv.last_post_at ?? conv.post_count}`,
    title: dm ? `${conv.title} sent you a message` : `New message in ${conv.title}`,
    body: `${c.nestName}, ${dm ? "direct message" : "group message"}`,
    target: { kind: "channel", nestId: c.nestId, nestName: c.nestName, channel: key, thread: null },
    nodeId: conv.id,
  };
}

// ─── The center: one per tab ─────────────────────────────────────────────

const SEEN_MAX = 500;

export interface AlertCenterDeps {
  /** Shared by every tab of this browser (localStorage), so one event alerts once (EX-4). */
  store: AlertStore;
  show: (a: { title: string; body: string; tag: string; onClick: () => void }) => void;
  open: (t: AlertTarget) => void;
  focusWindow: () => void;
  isOn: () => boolean;
  /** The tab is on screen and has focus. */
  isFocused: () => boolean;
  /** The open page is this alert's conversation or document. */
  isViewing: (t: AlertTarget) => boolean;
  prefs: Pick<ChatPreferences, "default" | "nests"> | undefined;
}

export class AlertCenter {
  private started = false;
  private lastUnread = new Map<string, number>();
  /** Alerts shown since the tab last had focus: the count in the tab title. */
  unseen = 0;

  constructor(private deps: AlertCenterDeps) {}

  setPrefs(prefs: AlertCenterDeps["prefs"]) {
    this.deps.prefs = prefs;
  }

  /**
   * Take a fresh read. The first read after the tab opens only records what
   * is already there. Returns the conversations whose unread count went up:
   * the caller reads that nest's conversation list and hands each one to
   * `conversationAlert` then `showAlert`.
   */
  process(feed: AlertFeed): { conversationsToRead: ConversationUnread[] } {
    const first = !this.started;
    this.started = true;
    const alerts: Alert[] = [...feed.mentions.map(mentionAlert), ...feed.notifications.map(inboxAlert).filter((a): a is Alert => !!a)];
    const grown: ConversationUnread[] = [];
    for (const c of feed.conversations) {
      const before = this.lastUnread.get(c.id);
      this.lastUnread.set(c.id, c.unread);
      if (!first && c.unread > (before ?? 0) && !this.muted(c.nestId, c.id)) grown.push(c);
    }
    if (first) {
      for (const a of alerts) this.claim(a.key);
      return { conversationsToRead: [] };
    }
    for (const a of alerts) this.showAlert(a);
    return { conversationsToRead: this.deps.isOn() ? grown : [] };
  }

  /** Show one alert unless it was shown in any tab, is muted, or is on screen. */
  showAlert(a: Alert): void {
    // Claimed even when nothing shows, so turning alerts on later, or
    // leaving the conversation, never replays it (EX-11).
    if (!this.claim(a.key)) return;
    if (!this.deps.isOn()) return;
    if (a.nodeId && this.muted(a.target.nestId, a.nodeId)) return;
    if (this.deps.isFocused() && this.deps.isViewing(a.target)) return;
    this.unseen++;
    this.deps.show({
      title: a.title,
      body: a.body,
      tag: a.key,
      onClick: () => {
        this.seen();
        this.deps.focusWindow();
        this.deps.open(a.target);
      },
    });
  }

  /** The tab got focus: the title count goes. */
  seen(): void {
    this.unseen = 0;
  }

  private muted(nestId: string, nodeId: string): boolean {
    if (!isChatNode(nodeId)) return false;
    return levelFor(this.deps.prefs, nestId, nodeId) === "none";
  }

  /** True the first time any tab sees this key. */
  private claim(key: string): boolean {
    let seen: string[] = [];
    try {
      seen = JSON.parse(this.deps.store.get(seenKey) ?? "[]");
      if (!Array.isArray(seen)) seen = [];
    } catch {
      seen = [];
    }
    if (seen.includes(key)) return false;
    seen.push(key);
    this.deps.store.set(seenKey, JSON.stringify(seen.slice(-SEEN_MAX)));
    return true;
  }
}
