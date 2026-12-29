/**
 * PO-1568 EX-18: a viewer (read-only collaborator) reading a pdf document is
 * served the approved version's bytes and text, never a draft re-upload.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, authed, resetAuthRateLimit } from "./helpers.js";
import { textPdf, textPdfV2 } from "./pdf-fixtures.js";

type User = { apiKey: string; userId: string; email: string };

const V1 = textPdf();
const V2 = textPdfV2();
const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: User;
let viewer: User;
let nestId: string;
let pdfId: string;

function upload(bytes: Uint8Array, fields: Record<string, string> = {}) {
  const form = new FormData();
  form.append("file", new File([bytes], "report.pdf", { type: "application/pdf" }));
  for (const [k, v] of Object.entries(fields)) form.append(k, v);
  return app.request(`/nests/${nestId}/nodes/pdf`, { method: "POST", headers: authed(owner.apiKey), body: form });
}

async function getPdf(path: string, u: User) {
  const res = await app.request(path, { headers: authed(u.apiKey) });
  return { status: res.status, bytes: new Uint8Array(await res.arrayBuffer()) };
}

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  owner = await registerUser(app, "owner@pdf-picnic.test", "Owner");
  await resetAuthRateLimit();
  viewer = await registerUser(app, "viewer@pdf-picnic.test", "Viewer");
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Pdf Picnic" }, owner.apiKey)).data.nest.id;

  // v1 published before governance; the owner's re-upload under governance is draft v2.
  const first = await upload(V1);
  expect(first.status).toBe(201);
  pdfId = (await first.json()).node.id;
  expect((await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { stewardship_enabled: true }, owner.apiKey)).status).toBe(200);
  expect((await upload(V2, { nodeId: pdfId })).status).toBe(200);
  const added = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: viewer.email, permission: "read" }, owner.apiKey);
  expect(added.status).toBeLessThan(300);
}, 60_000);

afterAll(() => env.cleanup());

describe("PO-1568 EX-18 pdf reads for a viewer", () => {
  it("EX-18 the owner gets the draft v2 bytes (the Given)", async () => {
    const { status, bytes } = await getPdf(`/nests/${nestId}/nodes/${pdfId}/pdf`, owner);
    expect(status).toBe(200);
    expect(same(bytes, V2)).toBe(true);
  });

  it("EX-18 a viewer's pdf read serves the approved version's bytes and text", async () => {
    const cur = await getPdf(`/nests/${nestId}/nodes/${pdfId}/pdf`, viewer);
    expect(cur.status).toBe(200);
    expect(same(cur.bytes, V2)).toBe(false);
    expect(same(cur.bytes, V1)).toBe(true);

    const asked = await getPdf(`/nests/${nestId}/nodes/${pdfId}/pdf?version=2`, viewer);
    expect(same(asked.bytes, V2)).toBe(false);
    if (asked.status === 200) expect(same(asked.bytes, V1)).toBe(true);
    else expect([403, 404]).toContain(asked.status);

    const json = await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${pdfId}`, undefined, viewer.apiKey);
    expect(json.status).toBe(200);
    expect(json.data.node.content).toContain("Revenue grew 12 percent.");
    expect(json.data.node.content).not.toContain("14 percent");
  });
});
