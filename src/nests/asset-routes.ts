/**
 * Per-nest media assets — the storage half of "images and video in
 * markdown docs".
 *
 * Files live beside the vault at <nest>/assets/<uuid>.<ext> and are
 * referenced from documents as relative same-origin URLs
 * (/nests/<id>/assets/<file>), so the standard markdown image syntax just
 * works in both the editor and the read view; video assets are referenced
 * by bare URL and rendered as a <video> player by the read view.
 *
 * Security posture:
 *   - image + video (mp4/webm) extensions only (upload-service.ts holds the
 *     allowlist, shared with MCP context_upload); SVG deliberately excluded
 *     v1 (stored-XSS surface — script-capable when navigated to directly)
 *   - server-minted uuid filenames; the GET route accepts ONLY that shape,
 *     so traversal input can never resolve to a path
 *   - POST is write-tier, GET read-tier via the standard nest middleware
 *     (public nests serve their media publicly, same as their docs)
 *   - size is capped per type in the POST handler (images 10 MB, video
 *     env-configurable via VIDEO_MAX_MB, default 30 MB). The global
 *     MAX_BODY_BYTES request cap still applies to
 *     every other route; app.ts raises ONLY this route's effective
 *     Content-Length limit to ASSET_MAX_REQUEST_BYTES so video uploads
 *     aren't rejected before the handler runs.
 */
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { getDb } from "../db/client.js";
import type { AuthEnv } from "../auth/middleware.js";
import { resolveNestPath } from "../shared/paths.js";
import { config } from "../config.js";
import { ValidationError, NotFoundError } from "../shared/errors.js";
import {
  ASSET_CONTENT_TYPES,
  IMAGE_MAX_BYTES,
  readUploadRequest,
  storeAsset,
} from "../nodes/upload-service.js";

export { IMAGE_MAX_BYTES };

export const assetRoutes = new Hono<AuthEnv>();

// Video cap is env-configurable (VIDEO_MAX_MB) — default 30 MB, under Cloud
// Run's 32 MiB request limit so oversized videos fail with our clear message,
// not a platform 413. See config.VIDEO_MAX_BYTES.
export const VIDEO_MAX_BYTES = config.VIDEO_MAX_BYTES;
// Effective Content-Length ceiling for the asset POST route only (largest
// allowed file + slack for multipart framing). app.ts consults this so the
// global MAX_BODY_BYTES cap never has to be raised for video uploads.
export const ASSET_MAX_REQUEST_BYTES = VIDEO_MAX_BYTES + 1024 * 1024;

// Server-minted names only: uuid + allowed extension. This regex IS the
// traversal defense — anything else 400s before touching the filesystem.
const SAFE_NAME = /^[0-9a-f-]{36}\.(png|jpe?g|gif|webp|mp4|webm)$/;

function tooLargeMessage(len?: number): string {
  return (
    `upload too large (${len === undefined ? "" : `${(len / (1024 * 1024)).toFixed(1)} MB, `}` +
    `max ${VIDEO_MAX_BYTES / (1024 * 1024)} MB for video, ` +
    `${IMAGE_MAX_BYTES / (1024 * 1024)} MB for images)`
  );
}

// POST /nests/:nestId/assets — multipart (field "file") or a JSON body
// { filename, content_base64 } / { url } (upload-service.ts). The first
// handler caps the body as it is read, so a chunked upload without a
// Content-Length can't be buffered past the ceiling either.
assetRoutes.post(
  "/",
  (c, next) =>
    bodyLimit({
      maxSize: ASSET_MAX_REQUEST_BYTES,
      onError: (c) => c.json({ error: tooLargeMessage() }, 400),
    })(c, next),
  async (c) => {
    const nestId = c.req.param("nestId")!;
    // Pre-parse guard. The media type (image vs video) lives inside the
    // body — the filename is not knowable from headers — so the per-type
    // caps CANNOT be applied before parsing. What can be rejected cheaply
    // here is anything larger than the biggest allowed upload: mirrors
    // app.ts's route-level Content-Length gate for defense in depth (and
    // covers a configuration where the global MAX_BODY_BYTES was raised
    // above the asset ceiling).
    const lenStr = c.req.header("Content-Length");
    if (lenStr) {
      const len = parseInt(lenStr, 10);
      if (Number.isFinite(len) && len > ASSET_MAX_REQUEST_BYTES) {
        throw new ValidationError(tooLargeMessage(len));
      }
    }
    // Type by extension and the per-type cap (on file.size, before the bytes
    // are copied) are checked inside readUploadRequest.
    const { upload } = await readUploadRequest(c, "asset");
    return c.json(await storeAsset(nestId, upload), 201);
  },
);

/**
 * One `Range: bytes=…` header against a file of `size` bytes (RFC 9110 §14).
 * null = serve the whole file: no header, a multi-range, or anything malformed
 * (ignoring Range is always allowed). "unsatisfiable" = 416. Digits only, at
 * most 15 of them, so no number ever overflows.
 */
export function parseByteRange(
  header: string | undefined,
  size: number,
): { start: number; end: number } | "unsatisfiable" | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (!m[1] && !m[2])) return null;
  if (m[1].length > 15 || m[2].length > 15) return "unsatisfiable";
  if (!m[1]) {
    const suffix = Number(m[2]);
    if (suffix === 0 || size === 0) return "unsatisfiable";
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(m[1]);
  if (start >= size) return "unsatisfiable";
  const end = m[2] ? Number(m[2]) : size - 1;
  if (end < start) return null;
  return { start, end: Math.min(end, size - 1) };
}

// GET /nests/:nestId/assets/:file — streamed, with single byte ranges so a
// video player can seek (PO-1969). Runs after the nest gate like every nest
// route, so a range never reaches a file the caller can't read.
assetRoutes.get("/:file", async (c) => {
  const nestId = c.req.param("nestId")!;
  const name = c.req.param("file")!;
  if (!SAFE_NAME.test(name)) {
    throw new ValidationError("invalid asset name");
  }
  // An image kept from a service request's email: only people added to the
  // nest, even when the nest is public (src/email-nest/service-desk.ts).
  {
    const desk = await import("../email-nest/service-desk.js");
    const { isNestMember } = await import("../governance/access-guard.js");
    if ((await desk.isRequestAsset(nestId, name)) && !(await isNestMember(nestId, c.get("userId")))) {
      throw new NotFoundError("Asset not found");
    }
  }
  const file = join(resolveNestPath(nestId), "assets", name);
  let size: number;
  try {
    const st = await stat(file);
    if (!st.isFile()) throw new Error("not a file");
    size = st.size;
  } catch {
    throw new NotFoundError("Asset not found");
  }
  const ext = name.split(".").pop()!;
  // uuid names never change content, so the name is the validator.
  const etag = `"${name}"`;
  // Cache hard — but only a public nest's media in shared caches. Anything else
  // was fetched with someone's credential, and a CDN or proxy must never hand
  // it to the next person with the URL (RFC 9111 §3.5).
  const nest = (await getDb().get("SELECT visibility FROM nests WHERE id = ?", [nestId])) as
    | { visibility?: string }
    | undefined;
  const isPublic = nest?.visibility === "public";
  const headers: Record<string, string> = {
    "Content-Type": ASSET_CONTENT_TYPES[ext],
    "Cache-Control": `${isPublic ? "public" : "private"}, max-age=31536000, immutable`,
    ...(isPublic ? {} : { Vary: "Authorization, Cookie" }),
    "Accept-Ranges": "bytes",
    ETag: etag,
    // Never let the browser second-guess the declared type on direct
    // navigation (same posture as annotation attachments).
    "X-Content-Type-Options": "nosniff",
  };
  const ifRange = c.req.header("If-Range");
  const range = ifRange && ifRange !== etag ? null : parseByteRange(c.req.header("Range"), size);
  if (range === "unsatisfiable") {
    return c.body(null, 416, { ...headers, "Content-Range": `bytes */${size}` });
  }
  const { start, end } = range ?? { start: 0, end: size - 1 };
  const length = size === 0 ? 0 : end - start + 1;
  const status = range ? 206 : 200;
  const out = {
    ...headers,
    "Content-Length": String(length),
    ...(range ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {}),
  };
  // HEAD answers from stat alone: no file is opened.
  if (c.req.method === "HEAD" || length === 0) return c.body(null, status, out);
  const stream = Readable.toWeb(createReadStream(file, { start, end })) as ReadableStream<Uint8Array>;
  return c.body(stream, status, out);
});
