/**
 * Live My Work and chat counts (PO-1681): one per-person event stream,
 * `GET /me/events`, on the same in-process bus and the same SSE helper as the
 * chat stream. The two count signals carry no ids, titles or nests:
 *
 *   work.changed   re-read My Work (and the browser-alert feed)
 *   chat.changed   re-read the chat unread counts
 *   chat.event     a live chat event of a nest: `{ nest_id, event }`, the
 *                  same pointer the nest's chat stream carries (who, which
 *                  container; never message text), sent to the people that
 *                  stream would send it to. The browser's chat screens listen
 *                  here, so a browser holds ONE long-lived connection however
 *                  many chat tabs it has: one stream per chat tab plus this
 *                  one reached Chrome's six connections per host on HTTP/1.1
 *                  and froze every tab (#767 walk-through W-4).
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
  if (what === "chat") {
    invalidateChatUnread(userId);
    // Their nest or channel access changed: ask again before the next chat event.
    forgetHearing(userId);
  }
  oncePerBurst(`${what}:${userId}`, () => {
    emitChatEvent(personTopic(userId), { type: what === "work" ? "work.changed" : "chat.changed" });
  });
}

/** The same, for a person known by email (an inbox row). Never throws. */
export async function announceWorkTo(email: string, what: WorkChange): Promise<void> {
  try {
    const who = email.toLowerCase();
    // connectedPeople() carries each person's email on their live stream (set
    // when it opens): no users lookup per notice, nothing outlives the streams.
    for (const p of connectedPeople()) if (p.email === who) announceWork(p.id, what);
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
    const people = connectedPeople();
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
    const people = connectedPeople();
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

/** How long one "may this person hear this nest's chat / container" answer is kept. */
const HEAR_CACHE_MS = 5_000;
/** Answers by person, so one person's can be dropped at once. */
const hearCache = new Map<string, Map<string, { ok: boolean; exp: number }>>();
/** Bumped when a person's answers are dropped: an ask already in flight then stores nothing. */
const hearEpoch = new Map<string, number>();

async function cached(who: string, key: string, ask: () => Promise<boolean>): Promise<boolean> {
  const now = Date.now();
  const hit = hearCache.get(who)?.get(key);
  if (hit && hit.exp > now) return hit.ok;
  const epoch = hearEpoch.get(who) ?? 0;
  const ok = await ask().catch(() => false);
  if ((hearEpoch.get(who) ?? 0) !== epoch) return ok;
  if (hearCache.size > 5_000) hearCache.clear();
  let mine = hearCache.get(who);
  if (!mine) hearCache.set(who, (mine = new Map()));
  mine.set(key, { ok, exp: now + HEAR_CACHE_MS });
  return ok;
}

/**
 * May this person hear this nest chat event? The nest chat stream's own
 * rules (chat/routes.ts GET /events): on the nest (chat on is asked once per
 * event, by the caller), and for an
 * event about a container, able to read it. A membership change re-asks, and
 * so does a chat announce for the person (added to or removed from the nest).
 */
async function mayHearChat(ev: StoredChatEvent, userId: string): Promise<boolean> {
  if (ev.only && ev.only !== userId) return false;
  const { isNestMember } = await import("../channels/channel-service.js");
  const { containerReadVerdict } = await import("../chat/containers.js");
  if (!(await cached(userId, `member:${ev.nestId}`, () => isNestMember(ev.nestId, userId)))) return false;
  const container = typeof ev.event.conversation === "string" ? ev.event.conversation : null;
  if (!container) return true;
  const key = `container:${ev.nestId}:${container}`;
  if (ev.event.type === "membership.changed") hearCache.get(userId)?.delete(key);
  return cached(userId, key, async () => (await containerReadVerdict(ev.nestId, container, userId)) !== false);
}

/** In order per nest: a message and the typing line after it arrive in the order they were emitted. */
const forwarding = new Map<string, Promise<void>>();

/**
 * Every nest chat event, to the connected people who may hear it, as
 * `chat.event` on their own stream. Never throws, never delays the write.
 */
function forwardChatEvent(ev: StoredChatEvent): void {
  const people = connectedPeople();
  if (people.length === 0) return;
  const run = async () => {
    // Chat switched off stops the forwarding at once: asked per event, not cached.
    const { nestChatEnabled } = await import("../chat/settings.js");
    if (!(await nestChatEnabled(ev.nestId).catch(() => false))) return;
    for (const p of people) {
      try {
        if (await mayHearChat(ev, p.id)) emitChatEvent(personTopic(p.id), { type: "chat.event", nest_id: ev.nestId, event: ev.event });
      } catch (err) {
        console.error("[work-events] chat forward failed", ev.nestId, err);
      }
    }
  };
  const next = (forwarding.get(ev.nestId) ?? Promise.resolve()).then(run);
  forwarding.set(ev.nestId, next);
  void next.finally(() => {
    if (forwarding.get(ev.nestId) === next) forwarding.delete(ev.nestId);
  });
}
onNestChatEvent(forwardChatEvent);

/** Drop one person's cached "may hear" answers (a chat announce for them). */
function forgetHearing(userId: string): void {
  hearCache.delete(userId);
  hearEpoch.set(userId, (hearEpoch.get(userId) ?? 0) + 1);
}

/** Tests only. */
export function _forgetChatHearing(): void {
  hearCache.clear();
}

/** GET /me/events: the caller's own stream. */
export async function serveWorkEvents(c: Context): Promise<Response> {
  const userId = c.get("userId") as string;
  const me = (await getDb().get("SELECT LOWER(email) AS email FROM users WHERE id = ?", [userId])) as { email?: string } | undefined;
  return serveEventStream(c, { topic: personTopic(userId), userId, email: me?.email, hello: {} });
}
