/**
 * PO-1995 — nest videos play only a couple of seconds, because
 * GET /nests/:nestId/assets/:file ignores the Range header.
 *
 * Browsers stream and seek <video> with range requests (Chrome's first
 * request is `Range: bytes=0-`, a seek is `bytes=N-`; Safari will not play
 * media without 206 answers). These tests pin the approved examples
 * EX-1..EX-5 of the ticket against the route itself.
 *
 * EX-4 ("plays to the end and seeks in Chrome") is covered here at server
 * level — the open-ended and mid-file range forms a <video> element sends —
 * not as a Playwright e2e: the bundled Chromium has no H.264, and the e2e
 * harness needs a live server + seeded video fixture for one header check.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: { apiKey: string; userId: string; email: string };
let reader: { apiKey: string; userId: string; email: string };
let outsider: { apiKey: string; userId: string; email: string };
let nestId: string;
let videoUrl: string;

// The size measured on the real PR video in the ticket (2,595,431 bytes).
const SIZE = 2_595_431;
// Deterministic, position-dependent bytes so a wrong slice is visible.
const VIDEO_BYTES = Uint8Array.from({ length: SIZE }, (_, i) => (i * 31 + (i >> 8)) & 0xff);

function get(url: string, key?: string, range?: string) {
  const headers: Record<string, string> = {};
  if (key) headers.Authorization = `Bearer ${key}`;
  if (range) headers.Range = range;
  return app.request(url, { headers });
}

async function body(res: Response): Promise<Uint8Array> {
  return new Uint8Array(await res.arrayBuffer());
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && Buffer.from(a).equals(Buffer.from(b));
}

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  owner = await registerUser(app, "owner@acme.com", "Owner");
  reader = await registerUser(app, "reader@acme.com", "Reader");
  outsider = await registerUser(app, "outsider@acme.com", "Outsider");
  const nest = await jsonRequest(app, "POST", "/nests", { name: "Videos" }, owner.apiKey);
  nestId = nest.data.nest.id;
  await jsonRequest(
    app,
    "POST",
    `/nests/${nestId}/collaborators`,
    { email: reader.email, permission: "read" },
    owner.apiKey,
  );
  const form = new FormData();
  form.append("file", new File([VIDEO_BYTES], "walk.mp4", { type: "video/mp4" }));
  const res = await app.request(`/nests/${nestId}/assets`, {
    method: "POST",
    headers: { Authorization: `Bearer ${owner.apiKey}` },
    body: form,
  });
  expect(res.status).toBe(201);
  videoUrl = (await res.json()).url;
}, 60_000);

afterAll(() => env.cleanup());

describe("PO-1995 asset route honours Range requests", () => {
  it("EX-1 Range bytes=0-999 on a 2.5 MB video → 206, Content-Range, Accept-Ranges, exactly those 1000 bytes", async () => {
    const res = await get(videoUrl, reader.apiKey, "bytes=0-999");
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe(`bytes 0-999/${SIZE}`);
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(res.headers.get("content-type")).toBe("video/mp4");
    const bytes = await body(res);
    expect(bytes.length).toBe(1000);
    expect(sameBytes(bytes, VIDEO_BYTES.subarray(0, 1000))).toBe(true);
  });

  it("EX-2 no Range header → 200, the full file, Accept-Ranges: bytes", async () => {
    const res = await get(videoUrl, reader.apiKey);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("video/mp4");
    expect(res.headers.get("cache-control")).toContain("immutable");
    const bytes = await body(res);
    expect(sameBytes(bytes, VIDEO_BYTES)).toBe(true);
    // Advertising range support is what tells the browser it can seek.
    expect(res.headers.get("accept-ranges")).toBe("bytes");
  });

  it("EX-3 a range past the end of the file → 416", async () => {
    const res = await get(videoUrl, reader.apiKey, `bytes=${SIZE}-${SIZE + 999}`);
    expect(res.status).toBe(416);
    const res2 = await get(videoUrl, reader.apiKey, `bytes=${SIZE + 5000}-`);
    expect(res2.status).toBe(416);
  });

  it("EX-4 (server level) Chrome's opening request bytes=0- → 206 with the whole file", async () => {
    const res = await get(videoUrl, reader.apiKey, "bytes=0-");
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe(`bytes 0-${SIZE - 1}/${SIZE}`);
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    expect(sameBytes(await body(res), VIDEO_BYTES)).toBe(true);
  });

  it("EX-4 (server level) a seek, open-ended bytes=N- → 206 from N to the end", async () => {
    const N = 2_000_000;
    const res = await get(videoUrl, reader.apiKey, `bytes=${N}-`);
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe(`bytes ${N}-${SIZE - 1}/${SIZE}`);
    expect(res.headers.get("accept-ranges")).toBe("bytes");
    const bytes = await body(res);
    expect(bytes.length).toBe(SIZE - N);
    expect(sameBytes(bytes, VIDEO_BYTES.subarray(N))).toBe(true);
  });

  it("EX-4 (server level) a mid-file range → 206 with exactly that slice", async () => {
    const res = await get(videoUrl, reader.apiKey, "bytes=1000000-1065535");
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe(`bytes 1000000-1065535/${SIZE}`);
    const bytes = await body(res);
    expect(bytes.length).toBe(65536);
    expect(sameBytes(bytes, VIDEO_BYTES.subarray(1_000_000, 1_065_536))).toBe(true);
  });

  it("EX-5 a non-member gets no bytes, with or without Range", async () => {
    for (const range of [undefined, "bytes=0-999", "bytes=0-"]) {
      const res = await get(videoUrl, outsider.apiKey, range);
      expect([401, 403, 404]).toContain(res.status);
      const bytes = await body(res);
      expect(bytes.length).toBeLessThan(1000);
    }
  });

  it("EX-5 an unauthenticated request gets no bytes, with or without Range", async () => {
    for (const range of [undefined, "bytes=0-999", "bytes=0-"]) {
      const res = await get(videoUrl, undefined, range);
      expect([401, 403, 404]).toContain(res.status);
      const bytes = await body(res);
      expect(bytes.length).toBeLessThan(1000);
    }
  });
});
