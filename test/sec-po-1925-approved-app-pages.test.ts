/**
 * PO-1925 — app pages only ever run their approved version.
 *
 * Wherever an artifact runs as code (a view's html-block frame, /hosted,
 * ?format=raw, /p/:slug/view, frames reached from the view page) the server
 * serves the artifact's approved version. A page never approved runs nothing
 * and says it is waiting for review. A `?v=` naming an unapproved version is
 * refused. Reading the draft as a document (JSON read, version history) is
 * unchanged.
 *
 * Governed nest: the owner is the only reviewer, `ed` is a write collaborator
 * whose edits land as drafts.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, authed, resetAuthRateLimit } from "./helpers.js";

type User = { apiKey: string; userId: string; email: string };

const OWNER = "owner@sec1925.test";
const ED = "ed@sec1925.test";

const APPROVED = "<!doctype html><html><body><p>APPROVED-CODE</p><script>window.x=1</script></body></html>";
const DRAFT = "<!doctype html><html><body><p>DRAFT-CODE</p><script>window.x=2</script></body></html>";
const NEVER = "<!doctype html><html><body><p>NEVER-APPROVED-CODE</p><script>window.x=3</script></body></html>";
const WAITING = /waiting for review/i;

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: User;
let ed: User;
let nestId: string;
let appPage: string; // approved vA, draft vD
let neverPage: string; // never approved
let approvedV: number;
let draftV: number;
let edView: string; // ed's own (non-app) view over appPage
let neverView: string; // view over neverPage
let slug: string; // /p link to appPage

const req = (method: string, path: string, body: any, key: string) =>
  jsonRequest(app, method, `/nests/${nestId}${path}`, body, key);
const get = (path: string, who: User, headers: Record<string, string> = {}) =>
  app.request(`/nests/${nestId}${path}`, { headers: { ...authed(who.apiKey), ...headers } });
const frame = (viewId: string, q = "") => `/nodes/${viewId}/view/blocks/h/hosted${q}`;

async function createAsEd(body: Record<string, unknown>): Promise<string> {
  const r = await req("POST", "/nodes", body, ed.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  return r.data.node.id as string;
}

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  resetAuthRateLimit();
  owner = await registerUser(app, OWNER, "Owner");
  ed = await registerUser(app, ED, "Ed");
  const nest = await jsonRequest(app, "POST", "/nests", { name: "Sec 1925" }, owner.apiKey);
  nestId = nest.data.nest.id;
  expect((await req("POST", "/collaborators", { email: ED, permission: "write" }, owner.apiKey)).status).toBeLessThan(300);
  const nestPath = join(env.dataDir, "nests", nestId);
  mkdirSync(nestPath, { recursive: true });
  writeFileSync(join(nestPath, "stewards.yaml"), `nest:\n  - email: ${OWNER}, role: reviewer, can_approve: true\n`);
  expect((await req("POST", "/stewards/sync", {}, owner.apiKey)).status).toBeLessThan(300);
  expect((await req("PATCH", "/settings", { stewardship_enabled: true }, owner.apiKey)).status).toBe(200);

  // The app page: approved, then a newer draft by ed.
  appPage = await createAsEd({ title: "Tracker App", type: "artifact", content: APPROVED });
  expect((await req("POST", `/nodes/${appPage}/submit-review`, {}, ed.apiKey)).status).toBe(201);
  expect((await req("POST", `/nodes/${appPage}/approve`, {}, owner.apiKey)).status).toBe(200);
  const hosted = await get(`/nodes/${appPage}/hosted`, owner);
  approvedV = Number(hosted.headers.get("x-artifact-snapshot"));
  expect(await hosted.text()).toContain("APPROVED-CODE");
  const d = await req("PATCH", `/nodes/${appPage}`, { content: DRAFT }, ed.apiKey);
  expect(d.status, JSON.stringify(d.data)).toBe(200);
  draftV = Number(d.data.node.version);
  expect(draftV).toBeGreaterThan(approvedV);

  // A page nobody ever approved.
  neverPage = await createAsEd({ title: "Unreviewed App", type: "artifact", content: NEVER });

  // Ed's own views: plain views (no view:app tag), never approved.
  edView = await createAsEd({
    title: "Ed's view",
    type: "view",
    content: "mine",
    view: { blocks: [{ id: "h", html: { ref: appPage } }] },
  });
  neverView = await createAsEd({
    title: "Ed's other view",
    type: "view",
    content: "mine too",
    view: { blocks: [{ id: "h", html: { ref: neverPage } }] },
  });

  const pub = await req("POST", "/publications", { node_id: appPage, access_mode: "public" }, owner.apiKey);
  expect(pub.status, JSON.stringify(pub.data)).toBe(201);
  slug = pub.data.publish.slug;
});

afterAll(() => env?.cleanup());

describe("PO-1925 app pages only run their approved version", () => {
  it("SEC-1 an editor's own view over an app page runs the approved version, not the draft", async () => {
    for (const who of [ed, owner]) {
      for (const headers of [{}, { "Sec-Fetch-Dest": "iframe" }]) {
        const res = await get(frame(edView), who, headers);
        expect(res.status).toBe(200);
        const html = await res.text();
        expect(html).toContain("APPROVED-CODE");
        expect(html).not.toContain("DRAFT-CODE");
      }
    }
  });

  it("SEC-2 a view over a never-approved page runs no page code and says it is waiting for review", async () => {
    for (const who of [ed, owner]) {
      const res = await get(frame(neverView), who, { "Sec-Fetch-Dest": "iframe" });
      const html = await res.text();
      expect(html).not.toContain("NEVER-APPROVED-CODE");
      expect(html).not.toContain("<script");
      expect(html).toMatch(WAITING);
      // The page's own address runs nothing either.
      const hosted = await get(`/nodes/${neverPage}/hosted`, who);
      const hostedHtml = await hosted.text();
      expect(hostedHtml).not.toContain("NEVER-APPROVED-CODE");
      expect(hostedHtml).toMatch(WAITING);
      const raw = await get(`/nodes/${neverPage}?format=raw`, who);
      expect(await raw.text()).not.toContain("NEVER-APPROVED-CODE");
    }
  });

  it("SEC-3 ?v=<draft> on /hosted is refused or serves the approved version, never the draft", async () => {
    for (const who of [ed, owner]) {
      for (const q of [`?v=${draftV}`, `?v=${draftV}&embed=1`]) {
        const res = await get(`/nodes/${appPage}/hosted${q}`, who);
        const html = await res.text();
        expect(html, q).not.toContain("DRAFT-CODE");
        if (res.status === 200) expect(html).toContain("APPROVED-CODE");
      }
      // The default is the approved version.
      const res = await get(`/nodes/${appPage}/hosted`, who);
      expect(res.headers.get("x-artifact-snapshot")).toBe(String(approvedV));
      expect(await res.text()).toContain("APPROVED-CODE");
    }
  });

  it("SEC-3 the view page's ?v= and the frame's ?v= never run the draft", async () => {
    const live = (await req("GET", `/nodes/${edView}`, undefined, ed.apiKey)).data.node.version;
    for (const q of [`?v=${live}`, `?v=${draftV}`]) {
      const page = await get(`/nodes/${edView}/view/hosted${q}`, ed);
      expect(await page.text()).not.toContain("DRAFT-CODE");
      const f = await get(frame(edView, q), ed);
      expect(await f.text()).not.toContain("DRAFT-CODE");
    }
  });

  it("SEC-3 ?format=raw never serves the draft as a page", async () => {
    for (const who of [ed, owner]) {
      const res = await get(`/nodes/${appPage}?format=raw`, who);
      const body = await res.text();
      expect(body).not.toContain("DRAFT-CODE");
      if (res.status === 200) expect(body).toContain("APPROVED-CODE");
    }
  });

  it("SEC-3 /p serves the approved version, never the draft", async () => {
    const res = await app.request(`/p/${slug}/view`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("APPROVED-CODE");
    expect(html).not.toContain("DRAFT-CODE");
  });

  it("SEC-4 the draft stays readable as a document: the JSON read and version history", async () => {
    const node = await req("GET", `/nodes/${appPage}`, undefined, ed.apiKey);
    expect(node.status).toBe(200);
    expect(node.data.node.content).toContain("DRAFT-CODE");
    const v = await req("GET", `/nodes/${appPage}/versions/${draftV}`, undefined, ed.apiKey);
    expect(v.status, JSON.stringify(v.data)).toBe(200);
    expect(JSON.stringify(v.data)).toContain("DRAFT-CODE");
    const never = await req("GET", `/nodes/${neverPage}`, undefined, ed.apiKey);
    expect(never.data.node.content).toContain("NEVER-APPROVED-CODE");
  });
});
