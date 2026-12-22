/**
 * Serve a file from disk with single byte-range support (RFC 9110 §14).
 *
 * Browsers stream and seek <video> with Range requests — Chrome opens with
 * `bytes=0-`, a seek sends `bytes=N-`, and Safari will not play media at all
 * without 206 answers (PO-1995). The file is streamed, never read whole.
 *
 * Handled: `bytes=a-b`, `bytes=a-`, `bytes=-n` → 206 + Content-Range; a range
 * that starts past the end → 416 with an unsatisfied-range Content-Range. A
 * multi-range or malformed Range header is ignored and answered with the
 * full 200, as the RFC allows. `Accept-Ranges: bytes` is always sent.
 *
 * Callers run auth/membership checks first; this only touches the disk.
 * Returns null when the file does not exist, so the caller keeps its own 404.
 */
import type { Context } from "hono";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";

type Range = { start: number; end: number } | "unsatisfiable" | null;

/** Parse a single byte range against `size`. null = ignore the header. */
export function parseByteRange(header: string | undefined, size: number): Range {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return null; // multi-range, other unit, or malformed → full body
  const [, a, b] = m;
  if (a === "" && b === "") return null;
  if (a === "") {
    // Suffix range: the last n bytes.
    const n = Number(b);
    if (n === 0 || size === 0) return "unsatisfiable";
    return { start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(a);
  const end = b === "" ? size - 1 : Math.min(Number(b), size - 1);
  if (b !== "" && Number(b) < start) return null; // invalid → ignore
  if (start >= size) return "unsatisfiable";
  return { start, end };
}

/** The same answers as serveFileWithRange, for bytes already in memory (PO-2022 asset cache). */
export function serveBytesWithRange(c: Context, bytes: Uint8Array, headers: Record<string, string>): Response {
  const size = bytes.length;
  const base = { ...headers, "Accept-Ranges": "bytes" };
  const range = parseByteRange(c.req.header("Range"), size);
  if (range === "unsatisfiable") {
    return c.body(null, 416, { ...base, "Cache-Control": "no-store", "Content-Range": `bytes */${size}` });
  }
  const { start, end } = range ?? { start: 0, end: size - 1 };
  const out: Record<string, string> = { ...base, "Content-Length": String(end - start + 1) };
  if (range) out["Content-Range"] = `bytes ${start}-${end}/${size}`;
  const status = range ? 206 : 200;
  if (c.req.method === "HEAD" || size === 0) return c.body(null, status, out);
  // A copy of the slice: the kept buffer must never be handed to a stream that could detach it.
  return c.body(new Uint8Array(bytes.subarray(start, end + 1)), status, out);
}

export async function serveFileWithRange(
  c: Context,
  path: string,
  headers: Record<string, string>,
): Promise<Response | null> {
  let size: number;
  try {
    const st = await stat(path);
    if (!st.isFile()) return null;
    size = st.size;
  } catch {
    return null;
  }
  const base = { ...headers, "Accept-Ranges": "bytes" };
  const range = parseByteRange(c.req.header("Range"), size);
  if (range === "unsatisfiable") {
    // Never cached: the caller's cache headers describe the file, not this error.
    return c.body(null, 416, {
      ...base,
      "Cache-Control": "no-store",
      "Content-Range": `bytes */${size}`,
    });
  }
  const { start, end } = range ?? { start: 0, end: size - 1 };
  const out: Record<string, string> = { ...base, "Content-Length": String(end - start + 1) };
  if (range) out["Content-Range"] = `bytes ${start}-${end}/${size}`;
  const status = range ? 206 : 200;
  // Hono answers HEAD through the GET handler and drops the body, so a stream
  // opened here would never be read or closed.
  if (c.req.method === "HEAD" || size === 0) return c.body(null, status, out);
  const stream = Readable.toWeb(createReadStream(path, { start, end })) as unknown as ReadableStream;
  return c.body(stream, status, out);
}
