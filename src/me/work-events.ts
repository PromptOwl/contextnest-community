/**
 * Live My Work and chat counts (PO-1681): one per-person event stream,
 * `GET /me/events`, on the same in-process bus and the same SSE helper as the
 * chat stream. Events are pointers with no ids, titles or nests:
 *
 *   work.changed   re-read My Work (and the browser-alert feed)
 *   chat.changed   re-read the chat unread counts
 *
 * Sent to exactly the people whose counts changed:
 *   - an inbox notice was written for them (mentions, replies, assignments,
 *     review verdicts, escalations, invites: every insertNotification);
 *   - a review in a nest where they can approve was submitted, decided or
 *     withdrawn, or it was their own submission;
 *   - anything the chat bus says changed a container they can read (a
 *     message in a channel, DM or group, a membership, a channel created or
 *     archived), their own read mark, chat switched on or off in a nest they
 *     are on, and being added to or removed from a nest.
 *
 * Every signal goes through `announceWork`: it drops the person's cached
 * chat counts when chat changed, and sends one signal per burst per person.
 *
 * Only people with a stream open are looked at, so the work an event causes
 * is bounded by who is online.
 *
 * ONE PROCESS. The bus is in memory: with more than one instance (the Helm
 * chart allows replicaCount > 1 on Postgres) a signal reaches only the
 * streams on the instance that made the change, and the cached chat counts
 * are dropped only there. Push is therefore a speed-up, never the guarantee:
 * every client re-reads all its counts on every stream open and on a slow
 * timer whatever the stream's state (ui/src/lib/work-events.ts), and the
 * cached chat counts expire on their own after 30 s.
 */
import type { Context } from "hono";
import { getDb } from "../db/client.js";
import { connectedPeople, emitChatEvent, onNestChatEvent, personTopic, type StoredChatEvent } from "../chat/events.js";
import { invalidateChatUnread } from "../chat/unread-cache.js";
import { oncePerBurst } from "../shared/burst.js";
import { serveEventStream } from "../shared/event-stream.js";

export type WorkChange = "work" | "chat";

/**
 * Tell this person their counts changed. The one way a signal is sent: the
 * cached chat counts go first (so the re-read the signal causes counts
 * afresh), and a burst of changes is one signal now and one at its end.
 */
export function announceWork(userId: string, what: WorkChange): void {
  if (what === "chat") invalidateChatUnread(userId);
  oncePerBurst(`${what}:${userId}`, () => {
    emitChatEvent(personTopic(userId), { type: what === "work" ? "work.changed" : "chat.changed" });
  });
}

/**
 * The email of each person who opened a stream on this instance, set at
 * every open (a changed email is picked up at the next one). Bounded by the
 * people who have connected since boot. With it a signal never needs a
 * users lookup: an inbox write used to query every connected person, in one
 * unbounded `IN (...)`, on every notice.
 */
const emailOf = new Map<string, string>();

/** Everyone with a stream open on this instance. No query. */
function connected(): Array<{ id: string; email: string }> {
  const out: Array<{ id: string; email: string }> = [];
  for (const id of connectedPeople()) {
    const email = emailOf.get(id);
    if (email) out.push({ id, email });
  }
  return out;
}

/** The same, for a person known by email (an inbox row). Never throws. */
export async function announceWorkTo(email: string, what: WorkChange): Promise<void> {
  try {
    const who = email.toLowerCase();
    for (const p of connected()) if (p.email === who) announceWork(p.id, what);
  } catch (err) {
    console.error("[work-events] announce failed", err);
  }
}

/**
 * A review in this nest changed (submitted, approved, rejected, withdrawn):
 * the submitter, and the connected people who can approve there. Call it
 * after the change is written. The approver check runs once per burst per
 * nest, so a bulk approve of fifty costs two passes, not fifty. Never throws.
 */
export async function announceReviewChange(nestId: string, requestedBy: string | null | undefined): Promise<void> {
  if (requestedBy) await announceWorkTo(requestedBy, "work");
  oncePerBurst(`review:${nestId}`, () => void announceApprovers(nestId));
}

async function announceApprovers(nestId: string): Promise<void> {
  try {
    const people = connected();
    if (people.length === 0) return;
    // Imported here: my-work reads the review queue, which calls this.
    const { canApproveInNest } = await import("./my-work.js");
    for (const p of people) if (await canApproveInNest(nestId, p.email)) announceWork(p.id, "work");
  } catch (err) {
    console.error("[work-events] review announce failed", nestId, err);
  }
}

/**
 * Chat changed in this nest: the connected people on the nest who can read
 * the container (everyone on the nest when there is none: chat switched on
 * or off), and `alsoEmail` (someone just removed, who can no longer read
 * it). `exceptEmail` is the author of a message, whose own counts did not
 * move. Never throws.
 */
export async function announceChatChange(
  nestId: string,
  opts: { container?: string | null; exceptEmail?: string | null; alsoEmail?: string | null } = {},
): Promise<void> {
  try {
    const people = connected();
    if (people.length === 0) return;
    const { isNestMember } = await import("../channels/channel-service.js");
    const { canReadContainer } = await import("../chat/preferences.js");
    const except = (opts.exceptEmail ?? "").toLowerCase();
    const also = (opts.alsoEmail ?? "").toLowerCase();
    for (const p of people) {
      if (p.email === except) continue;
      const told =
        p.email === also ||
        ((await isNestMember(nestId, p.id).catch(() => false)) &&
          (!opts.container || (await canReadContainer(nestId, opts.container, p.id, p.email).catch(() => false))));
      if (told) announceWork(p.id, "chat");
    }
  } catch (err) {
    console.error("[work-events] chat announce failed", nestId, err);
  }
}

/** The chat bus events that move somebody's unread counts or chat list. */
const MOVES_COUNTS = new Set(["message.new", "membership.changed", "channel.created", "channel.archived", "conversation.created"]);

/**
 * Every write path that changes a chat screen already emits on the nest's
 * bus (chat/events.ts). This is the one place that turns those into
 * `chat.changed` for the people whose counts moved, so a new chat write path
 * needs no second call.
 */
function onChatEvent(ev: StoredChatEvent): void {
  const type = String(ev.event.type);
  if (type === "read.marked" && ev.only) return announceWork(ev.only, "chat");
  if (!MOVES_COUNTS.has(type)) return;
  const container = typeof ev.event.conversation === "string" ? ev.event.conversation : null;
  const author = type === "message.new" && typeof ev.event.author === "string" ? ev.event.author : null;
  const member = type === "membership.changed" && typeof ev.event.member === "string" ? ev.event.member : null;
  // One access pass per burst per container and author.
  oncePerBurst(`chat:${ev.nestId}:${container ?? ""}:${author ?? ""}:${member ?? ""}`, () => {
    void announceChatChange(ev.nestId, { container, exceptEmail: author, alsoEmail: member });
  });
}
onNestChatEvent(onChatEvent);

/** GET /me/events: the caller's own stream. */
export async function serveWorkEvents(c: Context): Promise<Response> {
  const userId = c.get("userId") as string;
  const me = (await getDb().get("SELECT LOWER(email) AS email FROM users WHERE id = ?", [userId])) as { email?: string } | undefined;
  if (me?.email) emailOf.set(userId, me.email);
  return serveEventStream(c, { topic: personTopic(userId), userId, hello: {} });
}
