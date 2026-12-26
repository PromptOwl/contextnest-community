/**
 * New messages, read out by a screen reader (PO-1540): who and what, once,
 * and only what others wrote after the conversation was opened.
 */
import { useEffect, useRef, useState } from "react";
import type { ChannelMessage } from "./api";
import { authorOf, isOwnMessage } from "./channels";

/** What is said for one message; null for one that is not read out. */
export function messageAnnouncement(message: ChannelMessage, me: string | null): string | null {
  if (message.deleted || message.streaming || !message.body || isOwnMessage(message, me)) return null;
  return `${authorOf(message).name}: ${message.body}`;
}

/** The newest announcements among the messages on screen, for a live region.
 *  Nothing is new until the conversation was read once since it opened. */
export function useAnnouncements(messages: ChannelMessage[], me: string | null, read: boolean): Array<{ id: string; text: string }> {
  const known = useRef<{ ids: Set<string>; since: string } | null>(null);
  const [lines, setLines] = useState<Array<{ id: string; text: string }>>([]);
  useEffect(() => {
    if (!read) return;
    // One still being written stays unknown, so it is read when it is done.
    const done = messages.filter((m) => !m.streaming);
    if (!known.current) {
      const writing = messages.filter((m) => m.streaming).map((m) => m.created_at).sort()[0];
      const newest = done.map((m) => m.created_at).sort().pop();
      // What loads later and is older (Load older, a whole thread) is not news.
      known.current = { ids: new Set(done.map((m) => m.id)), since: writing ?? newest ?? "" };
      return;
    }
    const { ids, since } = known.current;
    const news = done
      .filter((m) => !ids.has(m.id) && m.created_at >= since && ids.add(m.id))
      .sort((a, b) => a.created_at.localeCompare(b.created_at))
      .flatMap((m) => {
        const text = messageAnnouncement(m, me);
        return text ? [{ id: m.id, text }] : [];
      });
    if (news.length) setLines((l) => [...l, ...news].slice(-20));
  }, [messages, me, read]);
  return lines;
}
