/**
 * PO-2022 — nest pictures load once, then come from cache.
 *
 * Measured on production (2026-12-22): every GET /nests/:id/assets/:file took
 * 2.4–3.3 s to first byte whatever its size (1.8 KB included), because each
 * one read the file from the Cloud Storage mount; there was no ETag, so a
 * revalidation got the whole file again; and a private nest's picture was
 * marked `public`, which lets a shared cache keep it.
 *
 *   EX-5 a private nest's asset: `private, max-age=31536000, immutable` and an
 *        ETag; If-None-Match gets a 304 with no body. A public nest's stays public.
 *   EX-6 the same asset twice on one server: the second read does not touch the
 *        storage (proved by removing the file after the first read).
 *   EX-7 someone without access gets no bytes, cached or not.
 *   Apps (PO-2022 shell route): an OAuth access token the server issued may
 *        read an asset, as it reads the nest over MCP.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { unlinkSync } from "node:fs";
import { join } from "node:path";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";
import { resolveNestPath } from "../src/shared/paths.js";
import { issueTokens } from "../src/auth/oauth-store.js";
import { clearAssetCache } from "../src/nests/asset-cache.js";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: { apiKey: string; userId: string; email: string };
let reader: { apiKey: string; userId: string; email: string };
let outsider: { apiKey: string; userId: string; email: string };
let privateNest: string;
let publicNest: string;

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

function get(url: string, key?: string, headers: Record<string, string> = {}) {
  return app.request(url, { headers: { ...(key ? { Authorization: `Bearer ${key}` } : {}), ...headers } });
}

async function upload(nestId: string, bytes: Uint8Array = PNG, name = "shot.png", type = "image/png"): Promise<string> {
  const form = new FormData();
  form.append("file", new File([bytes], name, { type }));
  const res = await app.request(`/nests/${nestId}/assets`, {
    method: "POST",
    headers: { Authorization: `Bearer ${owner.apiKey}` },
    body: form,
  });
  expect(res.status).toBe(201);
  return (await res.json()).url;
}

const fileOf = (url: string) => url.split("/").pop()!;
const diskPath = (nestId: string, url: string) => join(resolveNestPath(nestId), "assets", fileOf(url));

beforeAll(async () => {
  env = setupTestEnv();
  process.env.MCP_OAUTH_ENABLED = "true";
  app = await createTestApp("key");
  owner = await registerUser(app, "owner@acme.com", "Owner");
  reader = await registerUser(app, "reader@acme.com", "Reader");
  outsider = await registerUser(app, "outsider@acme.com", "Outsider");
  privateNest = (await jsonRequest(app, "POST", "/nests", { name: "Private pictures" }, owner.apiKey)).data.nest.id;
  publicNest = (await jsonRequest(app, "POST", "/nests", { name: "Public pictures", visibility: "public" }, owner.apiKey)).data.nest.id;
  const vis = await jsonRequest(app, "GET", `/nests/${publicNest}`, undefined, owner.apiKey);
  if (vis.data?.nest?.visibility !== "public" && vis.data?.visibility !== "public") {
    await jsonRequest(app, "PATCH", `/nests/${publicNest}`, { visibility: "public" }, owner.apiKey);
  }
  await jsonRequest(app, "POST", `/nests/${privateNest}/collaborators`, { email: reader.email, permission: "read" }, owner.apiKey);
}, 60_000);

afterAll(() => {
  delete process.env.MCP_OAUTH_ENABLED;
  env.cleanup();
});

beforeEach(() => clearAssetCache());

describe("PO-2022 EX-5 an asset is cached hard, privately for a private nest, with an ETag", () => {
  it("EX-5 a private nest's asset: private, immutable for a year, ETag of its name", async () => {
    const url = await upload(privateNest);
    const res = await get(url, reader.apiKey);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    expect(res.headers.get("etag")).toBe(`"${fileOf(url)}"`);
    expect(Buffer.from(await res.arrayBuffer()).equals(PNG)).toBe(true);
  });

  it("EX-5 If-None-Match with that ETag → 304, no body, same cache headers", async () => {
    const url = await upload(privateNest);
    const res = await get(url, reader.apiKey, { "If-None-Match": `"${fileOf(url)}"` });
    expect(res.status).toBe(304);
    expect((await res.arrayBuffer()).byteLength).toBe(0);
    expect(res.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
    expect(res.headers.get("etag")).toBe(`"${fileOf(url)}"`);
    // A weak form and a list are honoured; another tag is not.
    expect((await get(url, reader.apiKey, { "If-None-Match": `"x", W/"${fileOf(url)}"` })).status).toBe(304);
    expect((await get(url, reader.apiKey, { "If-None-Match": `"other.png"` })).status).toBe(200);
  });

  it("EX-5 a public nest's asset stays public", async () => {
    const url = await upload(publicNest);
    const res = await get(url, owner.apiKey);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
  });
});

describe("PO-2022 EX-6 the second read on one server does not touch the storage", () => {
  it("EX-6 after one read the file can vanish from disk and the asset still answers, ranges included", async () => {
    const url = await upload(privateNest);
    expect((await get(url, reader.apiKey)).status).toBe(200);
    unlinkSync(diskPath(privateNest, url));
    const again = await get(url, owner.apiKey);
    expect(again.status).toBe(200);
    expect(Buffer.from(await again.arrayBuffer()).equals(PNG)).toBe(true);
    const part = await get(url, owner.apiKey, { Range: "bytes=0-3" });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-range")).toBe(`bytes 0-3/${PNG.length}`);
    expect(Buffer.from(await part.arrayBuffer()).equals(PNG.subarray(0, 4))).toBe(true);
  });

  it("EX-6 a file too big for the cache is still served, streamed from disk with ranges", async () => {
    const big = Uint8Array.from({ length: 9 * 1024 * 1024 }, (_, i) => i & 0xff);
    const url = await upload(privateNest, big, "walk.mp4", "video/mp4");
    const res = await get(url, reader.apiKey, { Range: "bytes=100-199" });
    expect(res.status).toBe(206);
    expect(Buffer.from(await res.arrayBuffer()).equals(Buffer.from(big.subarray(100, 200)))).toBe(true);
    // Not cached: gone from disk means gone.
    unlinkSync(diskPath(privateNest, url));
    expect((await get(url, reader.apiKey)).status).toBe(404);
  });
});

describe("PO-2022 EX-7 no access, no bytes — cached or not", () => {
  it("EX-7 an outsider gets no bytes, even right after a member's read put it in the cache", async () => {
    const url = await upload(privateNest);
    expect((await get(url, reader.apiKey)).status).toBe(200);
    const res = await get(url, outsider.apiKey);
    expect([403, 404]).toContain(res.status);
    expect(res.headers.get("content-type") ?? "").not.toContain("image");
    const cond = await get(url, outsider.apiKey, { "If-None-Match": `"${fileOf(url)}"` });
    expect([403, 404]).toContain(cond.status);
    expect((await get(url)).status).toBe(401);
  });
});

describe("PO-2022 apps: an OAuth access token reads an asset", () => {
  const token = async (userId: string) =>
    (await issueTokens({ userId, clientId: "apps-test", clientName: "Apps", scope: "nests:read", resource: null, withRefresh: false })).accessToken;

  it("a member's OAuth token reads the asset; a non-member's does not; a stale one is 401", async () => {
    const url = await upload(privateNest);
    expect((await get(url, await token(reader.userId))).status).toBe(200);
    expect([403, 404]).toContain((await get(url, await token(outsider.userId))).status);
    expect((await get(url, "f".repeat(64))).status).toBe(401);
  });

  it("an OAuth token still can't write: uploading with one is refused", async () => {
    const form = new FormData();
    form.append("file", new File([PNG], "x.png", { type: "image/png" }));
    const res = await app.request(`/nests/${privateNest}/assets`, {
      method: "POST",
      headers: { Authorization: `Bearer ${await token(owner.userId)}` },
      body: form,
    });
    expect(res.status).toBe(401);
  });
});
