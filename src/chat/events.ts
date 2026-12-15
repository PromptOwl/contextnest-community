/**
 * The in-process chat event bus (team chat harness C2, PO-1197).
 *
 * Every write path that changes what a chat screen shows calls
 * `emitChatEvent(nestId, event)` — one line in post-message.ts and
 * channel-service.ts, and the chat routes for presence, typing, membership.
 * Anything a later slice adds to a message (a reaction, an edit, a pin)
 * emits the GENERIC `message.changed { conversation, thread_id, message_id,
 * change? }`, so a client re-reads that message; nothing here depends on
 * those features existing.
 *
 * Subscribers are the SSE streams served by shared/event-stream.ts: a nest's
 * chat (`GET /nests/:id/chat/events`) and a person's own (`GET /me/events`).
 * Each event gets an id from its topic's own counter (a nest, or one person's
 * stream) and is kept in a short per-topic ring buffer. Ids count one topic
 * only: a server-wide counter told every subscriber how busy everyone else
 * was (PO-1727). A client that reconnects with `Last-Event-ID` gets
 * what it missed while the buffer still holds it, and a `reset` event when it
 * doesn't (then it re-reads with `?since=`). One process only: on a
 * horizontally scaled deployment a client sees the events of the instance it
 * is connected to, which is why the UI contract says to poll as a fallback.
 *
 * Events carry POINTERS (ids, who), never message text: the read carries the
 * text, under the reader's own access rules.
 */
import { tryConsume } from "../shared/rate-limit.js";

export type ChatEventType =
  | "hello"
  | "message.new"
  | "message.changed"
  | "read.marked"
  | "typing"
  | "presence"
  | "channel.created"
  | "channel.archived"
  | "conversation.created"
  | "membership.changed"
  | "reset";

export interface ChatEvent {
  type: ChatEventType | (string & {});
  /** The container the event is about (a channel node id or a conversation
   *  id), when it is about one: used to deliver it to its members only. */
  conversation?: string;
  [key: string]: unknown;
}

export interface StoredChatEvent {
  id: number;
  nestId: string;
  at: number;
  event: ChatEvent;
  /** Delivered to this user id only (their own read mark). */
  only?: string;
}

export interface ChatSubscriber {
  userId: string;
  /** The subscriber's email, lower case, when the topic needs it (a person's
   *  own stream: work-events.ts matches inbox rows by email). */
  email?: string;
  deliver: (ev: StoredChatEvent) => void;
  /** Ends this subscriber's stream: the newest stream wins at the cap. */
  end?: () => void;
}

/** Events kept per nest for Last-Event-ID resume. */
export const RING_SIZE = 500;
/** Open streams one person may hold per nest; a new one past this ends the oldest. */
export const MAX_STREAMS_PER_USER = 5;
/** New stream connections one person may open per minute (per nest). */
export const STREAM_CONNECT_BUDGET = { max: 60, windowMs: 60_000 };
const DEFAULT_HEARTBEAT_MS = 20_000;

/** The last id given out per topic. One small entry per nest or person that
 *  ever had an event; never pruned, so ids stay monotonic for the process. */
const seqs = new Map<string, number>();
const rings = new Map<string, StoredChatEvent[]>();
const subscribers = new Map<string, Set<ChatSubscriber>>();
let heartbeatOverride: number | null = null;

/** Events that mean nothing after the moment: delivered live, never
 *  buffered, so a typing storm can't push real events out of the resume
 *  buffer (security review, resource exhaustion). */
const EPHEMERAL = new Set<string>(["typing", "presence"]);

/** Called with every event emitted on a nest's topic (never a person's). */
const nestListeners = new Set<(ev: StoredChatEvent) => void>();

/** Hear every nest chat event, in process. Used by me/work-events.ts to turn
 *  "this container changed" into "these people's chat counts changed". */
export function onNestChatEvent(listener: (ev: StoredChatEvent) => void): void {
  nestListeners.add(listener);
}

export function emitChatEvent(nestId: string, event: ChatEvent, opts: { only?: string } = {}): StoredChatEvent {
  const id = latestEventId(nestId) + 1;
  seqs.set(nestId, id);
  const stored: StoredChatEvent = { id, nestId, at: Date.now(), event, ...(opts.only ? { only: opts.only } : {}) };
  if (!nestId.startsWith(PERSON_TOPIC)) {
    for (const hear of nestListeners) {
      try {
        hear(stored);
      } catch {
        /* a listener never fails the write that emitted */
      }
    }
  }
  // A person's topic keeps no buffer: its events are bare "re-read" signals,
  // and every open of that stream re-reads anyway (ui/src/lib/work-events.ts).
  // A streamed answer's interim write (`change: "stream"`, PO-1661) is
  // superseded by the final `message.changed`: live only, like typing.
  if (!EPHEMERAL.has(String(event.type)) && event.change !== "stream" && !nestId.startsWith(PERSON_TOPIC)) {
    let ring = rings.get(nestId);
    if (!ring) rings.set(nestId, (ring = []));
    ring.push(stored);
    if (ring.length > RING_SIZE) ring.splice(0, ring.length - RING_SIZE);
  }
  const subs = subscribers.get(nestId);
  if (subs) {
    for (const s of subs) {
      if (stored.only && stored.only !== s.userId) continue;
      try {
        s.deliver(stored);
      } catch {
        /* a dead stream drops itself on its next write */
      }
    }
  }
  return stored;
}

/**
 * A person's own topic on this bus (PO-1681): `GET /me/events` subscribes to
 * it, and anything that changes what waits on that person emits to it. Nest
 * ids are UUIDs, so this key can never collide with a nest's.
 */
const PERSON_TOPIC = "~person:";
export function personTopic(userId: string): string {
  return `${PERSON_TOPIC}${userId}`;
}

/** Everyone with a personal stream open right now (on this instance), with
 *  the email their newest stream opened with. Read from the live subscribers,
 *  so nothing outlives the streams. */
export function connectedPeople(): Array<{ id: string; email: string }> {
  const out: Array<{ id: string; email: string }> = [];
  for (const [topic, subs] of subscribers) {
    if (!topic.startsWith(PERSON_TOPIC)) continue;
    let email: string | undefined;
    for (const s of subs) email = s.email ?? email;
    if (email) out.push({ id: topic.slice(PERSON_TOPIC.length), email });
  }
  return out;
}

export function subscribeChat(nestId: string, sub: ChatSubscriber): () => void {
  let subs = subscribers.get(nestId);
  if (!subs) subscribers.set(nestId, (subs = new Set()));
  subs.add(sub);
  return () => {
    const set = subscribers.get(nestId);
    if (!set) return;
    set.delete(sub);
    if (set.size === 0) subscribers.delete(nestId);
  };
}

/**
 * What a reconnecting client missed: the buffered events after `lastId`,
 * or `tooOld` when `lastId` predates what the buffer still holds (the client
 * must re-read). A `lastId` that is not a number resumes nothing.
 */
export function replaySince(nestId: string, lastId: string | undefined): { events: StoredChatEvent[]; tooOld: boolean } {
  const n = Number(lastId);
  if (!lastId || !Number.isFinite(n) || n < 0) return { events: [], tooOld: false };
  const ring = rings.get(nestId) ?? [];
  // Ahead of this topic: ids live in memory, so the process restarted since
  // the client's last event. Whatever it missed is gone: re-read.
  if (n > latestEventId(nestId)) return { events: [], tooOld: true };
  if (n === latestEventId(nestId)) return { events: [], tooOld: false };
  // Complete only if nothing buffered for this topic was dropped after `n`:
  // the buffer must still reach back to `n` (ephemeral events are never in
  // it, so "the next id" is not the test).
  if (ring.length === 0) return { events: [], tooOld: false };
  if (ring.length >= RING_SIZE && ring[0].id > n) return { events: [], tooOld: true };
  return { events: ring.filter((e) => e.id > n), tooOld: false };
}

/** The newest event id of one topic (0: none yet). */
export function latestEventId(topic: string): number {
  return seqs.get(topic) ?? 0;
}

export function heartbeatMs(): number {
  return heartbeatOverride ?? DEFAULT_HEARTBEAT_MS;
}

/** Tests only. */
export function _setHeartbeatMs(ms: number | null): void {
  heartbeatOverride = ms;
}

/** Open streams on a nest (optionally one person's). Tests and the connection cap. */
export function _subscriberCount(nestId: string, userId?: string): number {
  const subs = subscribers.get(nestId);
  if (!subs) return 0;
  if (!userId) return subs.size;
  let n = 0;
  for (const s of subs) if (s.userId === userId) n++;
  return n;
}

/**
 * May this person open one more stream on this topic right now? Only the
 * connect budget refuses; the cap is applied by `endOldestStreams` once the
 * new stream is admitted.
 */
export function mayOpenStream(nestId: string, userId: string): "ok" | "too_fast" {
  return tryConsume(`chat-stream:${nestId}:${userId}`, STREAM_CONNECT_BUDGET) ? "ok" : "too_fast";
}

/**
 * The newest stream wins (PO-1680): past the per-person cap, end the oldest
 * of this person's streams on the topic, never `keep` (the one just
 * admitted). Called only after the new stream passed every check, so a
 * refused open costs nobody a working stream. Behind a proxy that hides
 * hang-ups (Cloud Run) a stream the browser closed stays here until the
 * request timeout; refusing new streams then locked people out for minutes.
 */
export function endOldestStreams(nestId: string, userId: string, keep: ChatSubscriber): void {
  const subs = subscribers.get(nestId);
  if (!subs) return;
  // A Set iterates in insertion order: oldest first.
  const older = [...subs].filter((s) => s.userId === userId && s !== keep);
  while (older.length >= MAX_STREAMS_PER_USER) {
    const oldest = older.shift()!;
    subs.delete(oldest);
    oldest.end?.();
  }
}
