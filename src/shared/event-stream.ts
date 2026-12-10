/**
 * Serve one subscriber of the in-process event bus (chat/events.ts) as a
 * Server-Sent Events stream. The one place that knows how a stream is
 * admitted, resumed, written, kept alive and ended, so every stream behaves
 * the same behind a proxy.
 *
 * - Admission: a person's newest stream wins. At the per-topic cap the
 *   oldest of their streams is ended rather than the new one refused
 *   (PO-1680): behind Cloud Run a stream the browser closed stays open on
 *   the server until the request timeout, and refusing new streams then
 *   locked people out of live updates for minutes.
 * - Resume: `Last-Event-ID` (header or `?last_event_id=`) replays what the
 *   topic's ring buffer still holds; too old → a `reset` event.
 * - Liveness: a `: ping` comment every heartbeat, which also re-checks the
 *   credential that opened the stream (the session, or the API key: a
 *   deleted key ends its streams, PO-1729) and the caller's own
 *   `stillAllowed` rule; failing either ends the stream. The credential is
 *   checked before every event too, so nothing is written after it is gone.
 * - Proxies: `X-Accel-Buffering: no` and `Cache-Control: no-cache,
 *   no-transform`, so nginx-style proxies pass each event through at once.
 */
import type { Context } from "hono";
import { streamSSE } from "hono/streaming";
import { credentialGuard } from "../auth/sessions.js";
import { endOldestStreams, heartbeatMs, latestEventId, mayOpenStream, replaySince, subscribeChat, type ChatSubscriber, type StoredChatEvent } from "../chat/events.js";

export interface EventStreamOptions {
  /** The bus topic: a nest id for chat. */
  topic: string;
  userId: string;
  /** Kept on the subscriber for topics that match people by email. */
  email?: string;
  /** Extra fields for the `hello` event (it always carries `resume`). */
  hello: Record<string, unknown>;
  /** May this subscriber be sent this event? Default: yes. */
  canSee?: (ev: StoredChatEvent) => Promise<boolean>;
  /** Re-asked every heartbeat; false ends the stream. Default: yes. */
  stillAllowed?: () => Promise<boolean>;
}

export async function serveEventStream(c: Context, opts: EventStreamOptions): Promise<Response> {
  const { topic, userId } = opts;
  if (mayOpenStream(topic, userId) !== "ok") {
    return c.json({ error: "Too many stream connections in a short time." }, 429, { "Retry-After": "5" });
  }
  const lastEventId = c.req.header("Last-Event-ID") ?? c.req.query("last_event_id") ?? undefined;
  const canSee = opts.canSee ?? (async () => true);
  const stillAllowed = opts.stillAllowed ?? (async () => true);

  // Replay and subscribe in one synchronous step, before any await: an event
  // emitted while the stream is being opened is then either in the replay
  // or in the queue, never between the two. `hello` carries the id at this
  // same moment.
  const cancel = new AbortController();
  const hangUp = () => cancel.abort();
  // One writer drains the queue, so a burst can't interleave frames.
  const queue: StoredChatEvent[] = [];
  let wake: (() => void) | null = null;
  const replay = replaySince(topic, lastEventId);
  const helloId = latestEventId(topic);
  const subscriber: ChatSubscriber = {
    userId,
    email: opts.email,
    deliver: (ev) => {
      queue.push(ev);
      wake?.();
    },
    end: hangUp,
  };
  const unsubscribe = subscribeChat(topic, subscriber);
  // A buffered event meant for one person is replayed to that person only.
  const missed = replay.events.filter((ev) => !ev.only || ev.only === userId);
  let credentialAlive: () => Promise<boolean>;
  try {
    // The stream lives as long as the session or the API key that opened it.
    credentialAlive = await credentialGuard(c, userId);
  } catch (err) {
    unsubscribe();
    throw err;
  }
  // Gone before it was admitted: it ends nobody's stream.
  if (c.req.raw.signal.aborted) {
    unsubscribe();
    return c.body(null, 499 as never);
  }
  // Admitted: only now may the newest stream end this person's oldest.
  endOldestStreams(topic, userId, subscriber);

  const res = streamSSE(c, async (stream) => {
    stream.onAbort(hangUp);
    c.req.raw.signal.addEventListener("abort", hangUp, { once: true });
    if (c.req.raw.signal.aborted) hangUp();
    if (cancel.signal.aborted) {
      unsubscribe();
      return;
    }

    const write = async (ev: StoredChatEvent) => {
      if (!(await canSee(ev))) return;
      if (!(await credentialAlive())) return hangUp();
      await stream.writeSSE({ id: String(ev.id), event: String(ev.event.type), data: JSON.stringify(ev.event) });
    };
    const heartbeat = setInterval(() => {
      void (async () => {
        if (!(await credentialAlive()) || !(await stillAllowed())) return hangUp();
        await stream.write(": ping\n\n");
      })().catch(hangUp);
    }, heartbeatMs());
    try {
      await stream.writeSSE({ id: String(helloId), event: "hello", data: JSON.stringify({ ...opts.hello, resume: !replay.tooOld }) });
      if (replay.tooOld) await stream.writeSSE({ event: "reset", data: JSON.stringify({ reason: "Last-Event-ID is older than the buffer; re-read with ?since=." }) });
      for (const ev of missed) await write(ev);
      while (!cancel.signal.aborted) {
        if (queue.length === 0) {
          await new Promise<void>((resolve) => {
            wake = resolve;
            cancel.signal.addEventListener("abort", () => resolve(), { once: true });
          });
          wake = null;
          continue;
        }
        await write(queue.shift()!);
      }
    } catch {
      /* the client went away */
    } finally {
      clearInterval(heartbeat);
      unsubscribe();
      c.req.raw.signal.removeEventListener("abort", hangUp);
    }
  });
  // streamSSE sets "no-cache"; widen it so no proxy buffers or rewrites events.
  // Set on the context too: Hono copies the context's headers onto the
  // response it finally sends.
  for (const [k, v] of [["Cache-Control", "no-cache, no-transform"], ["X-Accel-Buffering", "no"]] as const) {
    res.headers.set(k, v);
    c.header(k, v);
  }
  return res;
}
