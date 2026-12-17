/**
 * Hootie's answer in a channel thread, written while it is being made
 * (PO-1661).
 *
 * Before: the whole turn ran, then ONE message was posted, and nothing told
 * an open chat screen about it (no live event), so the reply appeared at the
 * screen's next slow poll: about 60 s on 2026-12-06.
 *
 * Now the reply is one message from the start:
 *
 *   open()     posts it at once, marked `streaming`, body "Looking in the
 *              nest…", and emits the live `message.new` pointer;
 *   text()     appends what the model writes; the stored body follows at
 *              most every FLUSH_MS, settled (partial-markdown.ts) and inert
 *              (inert.ts) like the final answer, each write a
 *              `message.changed { change: "stream" }` pointer;
 *   status()   a tool is about to run: what the round wrote so far was the
 *              model thinking aloud, so it is dropped (as Home drops it);
 *   settle()   the final body and marks (citations, trail), `streaming` off;
 *   remove()   the asker lost the nest mid-turn: the message is deleted, so
 *              nothing retrieved for them stays in the thread.
 *
 * Events stay pointers (chat/events.ts): the text only ever travels through
 * the thread read, under each reader's own access. The working line is fixed
 * copy, never a tool's status text, which can name a document the asker can
 * read and another channel member can't.
 */
import { getDb } from "../db/client.js";
import { nowMsExpr } from "../db/sql.js";
import { serializeClient, type ClientMetadata } from "../shared/client-metadata.js";
import { emitChatEvent } from "../chat/events.js";
import { createThread, addComment, syncAnnotationsNode } from "../annotations/service.js";
import { justWritten } from "../mentions/mention-index.js";
import { inertAnswer } from "../hootie/inert.js";
import { settlePartialMarkdown, WORKING_LINE } from "../hootie/partial-markdown.js";

/** The most often the stored body follows the stream. */
const FLUSH_MS = 250;

export interface ThreadAnswerPlace {
  nestId: string;
  nodeId: string;
  threadId: string | null;
  /** Who the message is authored as: `hootie`, or the nest agent's login. */
  author: string;
  /** The stored attribution (model_answer, for, nest_agent, …). */
  client: Record<string, unknown>;
  /** The asker, for the annotations projection. */
  askedBy: string;
  /** The author's display name, for the live event. */
  authorName: string;
}

/** An error the working message already answered ("I couldn't answer: …"). */
export function markAnswered<T>(err: T): T {
  if (err && typeof err === "object") (err as { answered?: boolean }).answered = true;
  return err;
}
export function wasAnswered(err: unknown): boolean {
  return !!(err && typeof err === "object" && (err as { answered?: boolean }).answered);
}

/** A settled answer's new time: now, so since-readers get it, unless it opens a
 *  thread that has replies already (it stays first). For UPDATE annotation_comments. */
export function settledAtExpr(db: ReturnType<typeof getDb>): string {
  const t = "annotation_comments";
  return `CASE WHEN NOT EXISTS (SELECT 1 FROM ${t} o WHERE o.thread_id = ${t}.thread_id AND o.created_at < ${t}.created_at)
    AND EXISTS (SELECT 1 FROM ${t} o WHERE o.thread_id = ${t}.thread_id AND o.id <> ${t}.id) THEN ${t}.created_at ELSE ${nowMsExpr(db)} END`;
}

export class ThreadAnswer {
  private text_ = "";
  private timer: ReturnType<typeof setTimeout> | null = null;
  private writing: Promise<void> = Promise.resolve();
  private closed = false;
  /** The answer's first words reached the stored body. */
  started = false;

  private constructor(
    private readonly place: ThreadAnswerPlace,
    readonly threadId: string,
    readonly messageId: string,
  ) {}

  /** Post the working message and tell open screens about it. */
  static async open(place: ThreadAnswerPlace): Promise<ThreadAnswer> {
    const client = { ...place.client, streaming: true } as unknown as ClientMetadata;
    const thread = place.threadId
      ? await addComment(place.nestId, place.nodeId, place.threadId, place.author, WORKING_LINE, client)
      : await createThread(place.nestId, place.nodeId, { body: WORKING_LINE, anchor: null }, place.author, client);
    const messageId = justWritten(thread, place.author) ?? thread.comments[thread.comments.length - 1]?.id ?? "";
    const answer = new ThreadAnswer(place, thread.id, messageId);
    emitChatEvent(place.nestId, {
      type: "message.new",
      conversation: place.nodeId,
      thread_id: thread.id,
      message_id: messageId,
      reply: !!place.threadId,
      author: place.author.toLowerCase(),
      author_name: place.authorName,
      agent: typeof place.client.agent === "string" ? place.client.agent : null,
    });
    return answer;
  }

  /** The model wrote more of the answer. */
  text(delta: string): void {
    if (this.closed || !delta) return;
    this.text_ += delta;
    if (!this.timer) {
      this.timer = setTimeout(() => {
        this.timer = null;
        this.flush();
      }, FLUSH_MS);
      (this.timer as { unref?: () => void }).unref?.();
    }
  }

  /** A tool is about to run: the round's text so far was not the answer. */
  status(): void {
    if (this.closed) return;
    const had = this.text_.trim().length > 0;
    this.text_ = "";
    if (had) this.flush();
  }

  /** The final answer: body and marks, no longer streaming. */
  async settle(body: string, extra: Record<string, unknown> = {}): Promise<{ thread_id: string; message_id: string }> {
    this.stop();
    await this.writing;
    const client = { ...this.place.client, ...extra } as unknown as ClientMetadata;
    // Settled now: its time moves to now, so a since-reader (context_channel_read
    // since, which skips streaming messages) gets the answer (red team, rollup 8).
    await this.write(body, client, undefined, true);
    await syncAnnotationsNode(this.place.nestId, this.place.nodeId, this.place.askedBy).catch(() => {});
    return { thread_id: this.threadId, message_id: this.messageId };
  }

  /** Take the working message out of the thread (the asker lost access). */
  async remove(): Promise<void> {
    this.stop();
    await this.writing;
    await getDb().run("DELETE FROM annotation_comments WHERE id = ? AND thread_id = ?", [this.messageId, this.threadId]);
    // A post (no thread before it) leaves an empty thread behind: drop it too.
    if (!this.place.threadId) await getDb().run("DELETE FROM annotation_threads WHERE id = ?", [this.threadId]);
    this.changed(undefined);
  }

  private stop(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private flush(): void {
    if (this.closed) return;
    const settled = settlePartialMarkdown(this.text_);
    const body = settled.trim() ? inertAnswer(settled) : WORKING_LINE;
    if (settled.trim()) this.started = true;
    const client = { ...this.place.client, streaming: true } as unknown as ClientMetadata;
    // One write at a time, in order; a failed interim write is only a missed frame.
    this.writing = this.writing.then(() => this.write(body, client, "stream")).catch(() => {});
  }

  private async write(body: string, client: ClientMetadata, change: "stream" | undefined, settled = false): Promise<void> {
    const db = getDb();
    await db.run(
      `UPDATE annotation_comments SET body = ?, client_json = ?${settled ? `, created_at = ${settledAtExpr(db)}` : ""} WHERE id = ? AND thread_id = ?`,
      [body, serializeClient(client), this.messageId, this.threadId],
    );
    this.changed(change);
  }

  private changed(change: "stream" | undefined): void {
    emitChatEvent(this.place.nestId, {
      type: "message.changed",
      conversation: this.place.nodeId,
      thread_id: this.threadId,
      message_id: this.messageId,
      ...(change ? { change } : {}),
    });
  }
}
