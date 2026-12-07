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
 *   - a message was posted in a DM or group conversation they are in.
 *
 * Only people with a stream open are looked at, so the work an event causes
 * is bounded by who is online. One process: on a scaled deployment an event
 * reaches the streams on the instance that wrote it; the reconnect path
 * re-reads everything, and production runs one instance.
 */
import type { Context } from "hono";
import { getDb } from "../db/client.js";
import { connectedPeople, emitChatEvent, personTopic } from "../chat/events.js";
import { serveEventStream } from "../shared/event-stream.js";

export type WorkChange = "work" | "chat";

export function announceWork(userId: string, what: WorkChange): void {
  emitChatEvent(personTopic(userId), { type: what === "work" ? "work.changed" : "chat.changed" });
}

/** The same, for a person known by email (an inbox row). Never throws. */
export async function announceWorkTo(email: string, what: WorkChange): Promise<void> {
  try {
    const online = connectedPeople();
    if (online.length === 0) return;
    const row = (await getDb().get("SELECT id FROM users WHERE LOWER(email) = LOWER(?)", [email])) as { id: string } | undefined;
    if (row && online.includes(row.id)) announceWork(row.id, what);
  } catch (err) {
    console.error("[work-events] announce failed", err);
  }
}

/**
 * A review in this nest changed (submitted, approved, rejected, withdrawn):
 * the connected people who can approve there, and the submitter. Never throws.
 */
export async function announceReviewChange(nestId: string, requestedBy: string | null | undefined): Promise<void> {
  try {
    const online = connectedPeople();
    if (online.length === 0) return;
    // Imported here: my-work reads the review queue, which calls this.
    const { canApproveInNest } = await import("./my-work.js");
    const rows = (await getDb().all(
      `SELECT id, LOWER(email) AS email FROM users WHERE id IN (${online.map(() => "?").join(",")})`,
      online,
    )) as Array<{ id: string; email: string }>;
    const submitter = (requestedBy ?? "").toLowerCase();
    for (const r of rows) {
      if (r.email === submitter || (await canApproveInNest(nestId, r.email))) announceWork(r.id, "work");
    }
  } catch (err) {
    console.error("[work-events] review announce failed", nestId, err);
  }
}

/** A message in a DM or group conversation: its other members. Never throws. */
export async function announceConversationMessage(nestId: string, nodeId: string, authorEmail: string): Promise<void> {
  try {
    const { containerReadVerdict, isConversationId } = await import("../chat/containers.js");
    if (!isConversationId(nodeId)) return;
    const online = connectedPeople();
    if (online.length === 0) return;
    const author = (await getDb().get("SELECT id FROM users WHERE LOWER(email) = LOWER(?)", [authorEmail])) as { id: string } | undefined;
    for (const userId of online) {
      if (userId === author?.id) continue;
      if ((await containerReadVerdict(nestId, nodeId, userId).catch(() => false)) === true) announceWork(userId, "chat");
    }
  } catch (err) {
    console.error("[work-events] conversation announce failed", nestId, err);
  }
}

/** GET /me/events: the caller's own stream. */
export function serveWorkEvents(c: Context): Promise<Response> {
  const userId = c.get("userId") as string;
  return serveEventStream(c, { topic: personTopic(userId), userId, hello: {} });
}
