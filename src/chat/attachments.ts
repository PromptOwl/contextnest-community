/**
 * Files on chat messages (PO-2017): the `message_attachments` rows and the
 * bytes behind them.
 *
 * Bytes live at `<nest>/.chat-files/<attachment id>.<ext>`, NOT in the nest's
 * asset store: GET /assets/:file serves any file there to every reader of the
 * nest, and a chat file belongs to the people in its conversation only. Who
 * may upload and open is decided per request in chat/routes.ts.
 *
 * Life cycle: an upload is a row with no `comment_id`, which nobody can open;
 * sending a message binds it (`bindAttachments`, inside the message's own
 * transaction); deleting the message removes the row, then the bytes. A file
 * never sent goes on the next upload in the nest, 24 h later.
 *
 * Only the database, paths and errors are imported here, so the message
 * readers and writers can use it without an import cycle.
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { v4 as uuid } from "uuid";
import type { DatabaseAdapter } from "../db/adapter.js";
import { getDb } from "../db/client.js";
import { nowMsExpr } from "../db/sql.js";
import { ValidationError } from "../shared/errors.js";
import { resolveNestPath } from "../shared/paths.js";

/** What a message carries for each of its files. */
export interface MessageAttachment {
  id: string;
  name: string;
  /** MIME type, from the file's own kind. */
  type: string;
  /** Bytes. */
  size: number;
}

export interface AttachmentRow extends MessageAttachment {
  nest_id: string;
  node_id: string;
  comment_id: string | null;
}

/** The files a message is about to take, and who is sending it. */
export interface AttachmentBinding {
  ids: string[];
  userId: string;
}

export const MAX_ATTACHMENTS = 10;
const UNSENT_TTL_MS = 24 * 60 * 60 * 1000;

/** The stored extension for each accepted type. */
const EXT_OF: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "application/pdf": "pdf",
};

export function attachmentPath(nestId: string, file: { id: string; type: string }): string {
  return join(resolveNestPath(nestId), ".chat-files", `${file.id}.${EXT_OF[file.type]}`);
}

/** The leaf name, without what could break a line, a header or the reading
 *  direction. The end is kept when it is too long: that is the extension. */
function cleanName(raw: string): string {
  const leaf = (raw.split(/[/\\]/).pop() ?? "").replace(/[\p{Cc}\p{Cs}\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu, "").trim();
  return [...leaf].slice(-200).join("") || "file";
}

/** Unlink, best effort: without its row a file can't be reached. */
async function unlinkFiles(nestId: string, files: Array<{ id: string; type: string }>): Promise<void> {
  await Promise.all(files.map((f) => rm(attachmentPath(nestId, f), { force: true }).catch(() => {})));
}

/** Files uploaded more than a day ago and never sent. */
async function sweepUnsent(nestId: string): Promise<void> {
  const db = getDb();
  const cutoff = new Date(Date.now() - UNSENT_TTL_MS).toISOString().replace("T", " ").replace("Z", "");
  const stale = (await db.all(
    "SELECT id, type FROM message_attachments WHERE nest_id = ? AND comment_id IS NULL AND created_at < ?",
    [nestId, cutoff],
  )) as Array<{ id: string; type: string }>;
  for (const f of stale) {
    // Checked again in the delete: it may have been sent since.
    const { changes } = await db.run("DELETE FROM message_attachments WHERE id = ? AND comment_id IS NULL", [f.id]);
    if (changes) await unlinkFiles(nestId, [f]);
  }
}

/** Store an accepted file, not yet on any message. */
export async function saveAttachment(
  at: { nestId: string; nodeId: string; userId: string },
  file: { bytes: Uint8Array; filename: string; type: string },
): Promise<MessageAttachment> {
  await sweepUnsent(at.nestId).catch((err) => console.warn("[chat] could not remove unsent files:", err));
  const out: MessageAttachment = { id: uuid(), name: cleanName(file.filename), type: file.type, size: file.bytes.length };
  await mkdir(join(resolveNestPath(at.nestId), ".chat-files"), { recursive: true });
  await writeFile(attachmentPath(at.nestId, out), file.bytes);
  const db = getDb();
  try {
    await db.run(
      `INSERT INTO message_attachments (id, nest_id, node_id, uploaded_by, name, type, size, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ${nowMsExpr(db)})`,
      [out.id, at.nestId, at.nodeId, at.userId, out.name, out.type, out.size],
    );
  } catch (err) {
    await unlinkFiles(at.nestId, [out]);
    throw err;
  }
  return out;
}

/** The `attachments` of a post or reply body: a list of upload ids. */
export function parseAttachmentIds(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.some((id) => typeof id !== "string" || !id)) {
    throw new ValidationError("attachments must be a list of attachment ids.");
  }
  const ids = [...new Set(raw as string[])];
  if (ids.length > MAX_ATTACHMENTS) throw new ValidationError(`A message takes at most ${MAX_ATTACHMENTS} files.`);
  return ids;
}

/**
 * Tie uploads to the message being written, in its transaction. Each must be
 * the sender's own, unsent, and uploaded to this very conversation; one that
 * is not throws, so the message is not written either. The guard is in the
 * UPDATE, so two messages can't both take one file.
 */
export async function bindAttachments(
  tx: Pick<DatabaseAdapter, "run">,
  at: { nestId: string; nodeId: string; commentId: string },
  files: AttachmentBinding,
): Promise<void> {
  for (const [i, id] of files.ids.entries()) {
    const { changes } = await tx.run(
      `UPDATE message_attachments SET comment_id = ?, position = ?
        WHERE id = ? AND comment_id IS NULL AND uploaded_by = ? AND nest_id = ? AND node_id = ?`,
      [at.commentId, i, id, files.userId, at.nestId, at.nodeId],
    );
    if (changes !== 1) throw new ValidationError("An attached file can't be used: upload it again in this conversation.");
  }
}

/** Message id → its files, in the order they were sent. */
export async function attachmentsFor(commentIds: string[]): Promise<Map<string, MessageAttachment[]>> {
  const out = new Map<string, MessageAttachment[]>();
  const db = getDb();
  for (let i = 0; i < commentIds.length; i += 500) {
    const ids = commentIds.slice(i, i + 500);
    const rows = (await db.all(
      `SELECT id, comment_id, name, type, size FROM message_attachments
        WHERE comment_id IN (${ids.map(() => "?").join(", ")}) ORDER BY position ASC`,
      ids,
    )) as Array<MessageAttachment & { comment_id: string }>;
    for (const { comment_id, id, name, type, size } of rows) {
      const list = out.get(comment_id) ?? [];
      list.push({ id, name, type, size: Number(size) });
      out.set(comment_id, list);
    }
  }
  return out;
}

/** A file that is on a live message of this nest. The caller still has to
 *  check who is asking. */
export async function sentAttachment(nestId: string, id: string): Promise<AttachmentRow | undefined> {
  return (await getDb().get(
    `SELECT a.id, a.name, a.type, a.size, a.nest_id, a.node_id, a.comment_id FROM message_attachments a
       JOIN annotation_comments c ON c.id = a.comment_id
      WHERE a.id = ? AND a.nest_id = ? AND c.deleted_at IS NULL`,
    [id, nestId],
  )) as AttachmentRow | undefined;
}

/** Drop a deleted message's rows in its transaction. Returns what to do once
 *  that has committed: remove the bytes. */
export async function dropAttachments(
  tx: Pick<DatabaseAdapter, "run" | "all">,
  nestId: string,
  commentId: string,
): Promise<() => Promise<void>> {
  const files = (await tx.all("SELECT id, type FROM message_attachments WHERE comment_id = ?", [commentId])) as Array<{ id: string; type: string }>;
  if (files.length) await tx.run("DELETE FROM message_attachments WHERE comment_id = ?", [commentId]);
  return () => unlinkFiles(nestId, files);
}

/** `inline` with an ASCII fallback and the real name (RFC 5987). */
export function inlineDisposition(name: string): string {
  const ascii = name.replace(/[^A-Za-z0-9._ -]/g, "_");
  const real = encodeURIComponent(name).replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
  return `inline; filename="${ascii}"; filename*=UTF-8''${real}`;
}
