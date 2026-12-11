/**
 * The harness sidebar's rules (PO-1200, AC-C3-02) and the context rail's
 * (AC-C3-05), as plain functions: how channels order and filter, which of my
 * mentions belong to this nest, and which nodes a thread touches.
 */
import type { ChannelSummary, MentionItem } from "./api";

/** Newest activity first; an empty channel after the rest; ties by name. */
export function orderByActivity<C extends Pick<ChannelSummary, "name" | "last_activity_at">>(channels: readonly C[]): C[] {
  return [...channels].sort((a, b) => {
    const ta = a.last_activity_at ?? "";
    const tb = b.last_activity_at ?? "";
    if (ta !== tb) return ta > tb ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

/** The channels whose name or purpose contains every word typed. */
export function filterChannels<C extends Pick<ChannelSummary, "name" | "purpose">>(channels: readonly C[], query: string): C[] {
  const words = query.toLowerCase().replace(/^#+/, "").split(/\s+/).filter(Boolean);
  if (!words.length) return [...channels];
  return channels.filter((c) => {
    const hay = `${c.name} ${c.purpose ?? ""}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** My open mentions in this nest, newest first (the server's order). */
export function mentionsForNest(mentions: readonly MentionItem[] | undefined, nestId: string): MentionItem[] {
  return (mentions ?? []).filter((m) => m.nest_id === nestId);
}

/** Unread across the channels not on screen, for the phone's top bar. */
export function unreadElsewhere(channels: readonly Pick<ChannelSummary, "name" | "unread">[], selected: string | null): number {
  return channels.reduce((n, c) => (c.name === selected ? n : n + Math.max(0, c.unread)), 0);
}

/** The chat's address: the page, its channel, and the open thread. */
export function chatHref(nestId: string, channel: string | null, thread?: string | null, message?: string | null): string {
  const base = `/nest/${encodeURIComponent(nestId)}/chat`;
  const q = new URLSearchParams();
  if (channel) q.set("channel", channel);
  if (channel && thread) q.set("thread", thread);
  if (channel && thread && message) q.set("message", message);
  const s = q.toString();
  return s ? `${base}?${s}` : base;
}
