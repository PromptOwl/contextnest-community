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
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, authed, resetAuthRateLimit } from "./helpers.js";

type User = { apiKey: string; userId: string; email: string };

const OWNER = "owner@sec1925.test";
const ED = "ed@sec1925.test";
const READER = "reader@sec1925.test";
const ADMIN = "admin@sec1925.test"; // server admin, not a nest member

const APPROVED = "<!doctype html><html><body><p>APPROVED-CODE</p><script>window.x=1</script></body></html>";
const DRAFT = "<!doctype html><html><body><p>DRAFT-CODE</p><script>window.x=2</script></body></html>";
const NEVER = "<!doctype html><html><body><p>NEVER-APPROVED-CODE</p><script>window.x=3</script></body></html>";
const WAITING = /waiting for review/i;

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: User;
let ed: User;
let reader: User;
let admin: User;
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
  app = await createTestApp("key", { superAdmins: [ADMIN] });
  resetAuthRateLimit();
  owner = await registerUser(app, OWNER, "Owner");
  ed = await registerUser(app, ED, "Ed");
  await resetAuthRateLimit(); // /auth/register is rate limited per window
  reader = await registerUser(app, READER, "Reader");
  await resetAuthRateLimit();
  admin = await registerUser(app, ADMIN, "Admin");
  const nest = await jsonRequest(app, "POST", "/nests", { name: "Sec 1925" }, owner.apiKey);
  nestId = nest.data.nest.id;
  expect((await req("POST", "/collaborators", { email: ED, permission: "write" }, owner.apiKey)).status).toBeLessThan(300);
  expect((await req("POST", "/collaborators", { email: READER, permission: "read" }, owner.apiKey)).status).toBeLessThan(300);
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
      expect(raw.status).toBe(404);
      expect(await raw.text()).not.toContain("NEVER-APPROVED-CODE");
    }
  });

  it("SEC-3 ?v=<draft> on /hosted is refused with 404, never the draft", async () => {
    for (const who of [ed, owner]) {
      for (const q of [`?v=${draftV}`, `?v=${draftV}&embed=1`]) {
        const res = await get(`/nodes/${appPage}/hosted${q}`, who);
        const html = await res.text();
        expect(res.status, q).toBe(404);
        expect(html, q).not.toContain("DRAFT-CODE");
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

  it("SEC-3 ?format=raw of a page with a newer draft serves the approved HTML (200), never the draft", async () => {
    for (const who of [ed, owner]) {
      const res = await get(`/nodes/${appPage}?format=raw`, who);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/html");
      const body = await res.text();
      expect(body).toContain("APPROVED-CODE");
      expect(body).not.toContain("DRAFT-CODE");
      // frontmatter=1 must not label the approved body with the draft's block.
      const fm = await (await get(`/nodes/${appPage}?format=raw&frontmatter=1`, who)).text();
      expect(fm).toContain("APPROVED-CODE");
      expect(fm).not.toMatch(new RegExp(`version: ${draftV}\\b`));
    }
  });

  it("SEC-3 ?format=raw&v= follows /hosted?v=: a draft v is 404, the approved v is served", async () => {
    const draft = await get(`/nodes/${appPage}?format=raw&v=${draftV}`, ed);
    expect(draft.status).toBe(404);
    expect(await draft.text()).not.toContain("DRAFT-CODE");
    const ok = await get(`/nodes/${appPage}?format=raw&v=${approvedV}`, ed);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toContain("APPROVED-CODE");
  });

  it("SEC-3 /p serves the approved version, never the draft", async () => {
    const res = await app.request(`/p/${slug}/view`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain("APPROVED-CODE");
    expect(html).not.toContain("DRAFT-CODE");
  });

  it("access table: a reader, a non-member server admin and a signed-out caller never run the draft or a never-approved page", async () => {
    for (const who of [reader, admin]) {
      for (const path of [`/nodes/${appPage}/hosted?v=${draftV}`, `/nodes/${appPage}?format=raw&v=${draftV}`]) {
        const res = await get(path, who);
        expect(res.status, `${who.email} ${path}`).toBe(404);
        expect(await res.text()).not.toContain("DRAFT-CODE");
      }
      for (const path of [`/nodes/${appPage}/hosted`, `/nodes/${appPage}?format=raw`, frame(edView)]) {
        expect(await (await get(path, who)).text(), `${who.email} ${path}`).not.toContain("DRAFT-CODE");
      }
      for (const path of [`/nodes/${neverPage}/hosted`, `/nodes/${neverPage}?format=raw`, frame(neverView)]) {
        expect(await (await get(path, who)).text(), `${who.email} ${path}`).not.toContain("NEVER-APPROVED-CODE");
      }
    }
    for (const path of [`/nodes/${appPage}/hosted?v=${draftV}`, `/nodes/${neverPage}/hosted`, `/nodes/${appPage}?format=raw`]) {
      const res = await app.request(`/nests/${nestId}${path}`);
      expect(res.status, path).toBeGreaterThanOrEqual(400);
      const body = await res.text();
      expect(body).not.toContain("DRAFT-CODE");
      expect(body).not.toContain("NEVER-APPROVED-CODE");
    }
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

// ── Review round 1 ──────────────────────────────────────────────────────────

const db = async () => (await import("../src/db/client.js")).getDb();

/** Delete a node's version chain on disk (history files), keeping the doc. */
function dropHistory(nest: string, slug: string) {
  const nestDir = join(env.dataDir, "nests", nest);
  const victims: string[] = [];
  const walk = (dir: string) => {
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      if (statSync(p).isDirectory()) {
        if (f.includes(slug)) victims.push(p);
        else walk(p);
      } else if (f.includes(slug) && !p.endsWith(join("nodes", `${slug}.md`))) {
        victims.push(p);
      }
    }
  };
  walk(nestDir);
  expect(victims.length, `${slug} history on disk`).toBeGreaterThan(0);
  for (const v of victims) if (existsSync(v)) rmSync(v, { recursive: true, force: true });
}

describe("PO-1925 review round 1: callers of a page that runs nothing", () => {
  it("annotating a never-approved page works and pins no version", async () => {
    const r = await req("POST", `/nodes/${neverPage}/annotations`, { body: "looks good" }, ed.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
    expect(r.data.thread.snapshotVersion ?? null).toBeNull();
    const list = await req("GET", `/nodes/${neverPage}/annotations`, undefined, ed.apiKey);
    expect(list.status).toBe(200);
    expect(list.data.threads.some((t: any) => t.comments?.[0]?.body === "looks good")).toBe(true);
  });

  it("/p: a never-approved page cannot be published, and a page that loses its approval runs nothing", async () => {
    const refused = await req("POST", "/publications", { node_id: neverPage, access_mode: "public" }, owner.apiKey);
    expect(refused.status).toBe(400);
    const id = await createAsEd({ title: "Unapproved later", type: "artifact", content: "<p>LOST-APPROVAL-CODE</p>" });
    expect((await req("POST", `/nodes/${id}/submit-review`, {}, ed.apiKey)).status).toBe(201);
    expect((await req("POST", `/nodes/${id}/approve`, {}, owner.apiKey)).status).toBe(200);
    const pub = await req("POST", "/publications", { node_id: id, access_mode: "public" }, owner.apiKey);
    expect(pub.status, JSON.stringify(pub.data)).toBe(201);
    expect(await (await app.request(`/p/${pub.data.publish.slug}/view`)).text()).toContain("LOST-APPROVAL-CODE");
    // readArtifact returns html: null — /p shows its unavailable page.
    await (await db()).run("DELETE FROM approved_versions WHERE nest_id = ? AND node_id = ?", [nestId, id]);
    const view = await app.request(`/p/${pub.data.publish.slug}/view`);
    expect(view.status).toBe(404);
    expect(await view.text()).not.toContain("LOST-APPROVAL-CODE");
    const page = await app.request(`/p/${pub.data.publish.slug}`);
    expect(await page.text()).not.toContain("LOST-APPROVAL-CODE");
  });
});

describe("PO-1925 review round 1: ?v= and the ungoverned nest", () => {
  let open: string; // ungoverned nest
  const oreq = (method: string, path: string, body: any) => jsonRequest(app, method, `/nests/${open}${path}`, body, owner.apiKey);
  const oget = (path: string) => app.request(`/nests/${open}${path}`, { headers: authed(owner.apiKey) });

  beforeAll(async () => {
    const n = await jsonRequest(app, "POST", "/nests", { name: "Open 1925" }, owner.apiKey);
    open = n.data.nest.id;
  });

  async function openArtifact(title: string, content: string) {
    const r = await oreq("POST", "/nodes", { title, type: "artifact", content });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    return r.data.node.id as string;
  }

  it("an earlier approved/published ?v= is served (frozen snapshot), on /hosted and raw", async () => {
    const id = await openArtifact("Two releases", "<p>RELEASE-ONE</p>");
    const v1 = Number((await oget(`/nodes/${id}/hosted`)).headers.get("x-artifact-snapshot"));
    expect((await oreq("PATCH", `/nodes/${id}`, { content: "<p>RELEASE-TWO</p>" })).status).toBe(200);
    for (const path of [`/nodes/${id}/hosted?v=${v1}`, `/nodes/${id}?format=raw&v=${v1}`]) {
      const res = await oget(path);
      expect(res.status, path).toBe(200);
      const html = await res.text();
      expect(html).toContain("RELEASE-ONE");
      expect(html).not.toContain("RELEASE-TWO");
    }
  });

  it("?v= above the approved version, or one with no row, is refused", async () => {
    const id = await openArtifact("Gaps", "<p>GAP-ONE</p>");
    const v1 = Number((await oget(`/nodes/${id}/hosted`)).headers.get("x-artifact-snapshot"));
    expect((await oreq("PATCH", `/nodes/${id}`, { content: "<p>GAP-TWO</p>" })).status).toBe(200);
    for (const q of ["?v=999", `?format=raw&v=999`]) {
      const path = q.startsWith("?format") ? `/nodes/${id}${q}` : `/nodes/${id}/hosted${q}`;
      expect((await oget(path)).status, path).toBe(404);
    }
    // v1 is below the approved version, but its row is gone: not a known release.
    await (await db()).run("DELETE FROM node_versions WHERE nest_id = ? AND node_id = ? AND version = ?", [open, id, v1]);
    const res = await oget(`/nodes/${id}/hosted?v=${v1}`);
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain("GAP-ONE");
  });

  it("an ungoverned nest's page with no version rows still runs (imported before rows were kept)", async () => {
    const id = await openArtifact("Imported page", "<p>IMPORTED-CODE</p>");
    const d = await db();
    await d.run("DELETE FROM node_versions WHERE nest_id = ? AND node_id = ?", [open, id]);
    await d.run("DELETE FROM approved_versions WHERE nest_id = ? AND node_id = ?", [open, id]);
    const hosted = await oget(`/nodes/${id}/hosted`);
    expect(hosted.status).toBe(200);
    expect(await hosted.text()).toContain("IMPORTED-CODE");
    const raw = await oget(`/nodes/${id}?format=raw`);
    expect(raw.status).toBe(200);
    expect(await raw.text()).toContain("IMPORTED-CODE");
    const view = await oreq("POST", "/nodes", {
      title: "Imported view",
      type: "view",
      content: "x",
      view: { blocks: [{ id: "h", html: { ref: id } }] },
    });
    expect(view.status).toBe(201);
    const f = await app.request(`/nests/${open}/nodes/${view.data.node.id}/view/blocks/h/hosted`, {
      headers: { ...authed(owner.apiKey), "Sec-Fetch-Dest": "iframe" },
    });
    expect(f.status).toBe(200);
    expect(await f.text()).toContain("IMPORTED-CODE");
  });

  it("reconstruct failure: the on-disk copy stands in only when it IS the approved version", async () => {
    const id = await openArtifact("Fragile release", "<p>FRAGILE-RELEASE</p>");
    dropHistory(open, id.replace(/^nodes\//, ""));
    const res = await oget(`/nodes/${id}/hosted`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(await res.text()).toContain("FRAGILE-RELEASE");
  });

  it("reconstruct failure: an out-of-band edit with the same version number is not served", async () => {
    const id = await openArtifact("Tampered release", "<p>TAMPER-RELEASE</p>");
    const slug = id.replace(/^nodes\//, "");
    dropHistory(open, slug);
    const doc = join(env.dataDir, "nests", open, "nodes", `${slug}.md`);
    writeFileSync(doc, readFileSync(doc, "utf8").replace("TAMPER-RELEASE", "TAMPER-EDIT"));
    (await import("../src/nodes/engine.js")).engineCache.evict(open);
    const res = await oget(`/nodes/${id}/hosted`);
    const html = await res.text();
    expect(html).not.toContain("TAMPER-EDIT");
    expect(html).toMatch(WAITING);
  });
});

describe("PO-1925 review round 1: governed ?v= and reconstruct failure", () => {
  it("a pending ?v= is refused on /hosted and raw", async () => {
    const id = await createAsEd({ title: "Pending page", type: "artifact", content: "<p>PEND-APPROVED</p>" });
    expect((await req("POST", `/nodes/${id}/submit-review`, {}, ed.apiKey)).status).toBe(201);
    expect((await req("POST", `/nodes/${id}/approve`, {}, owner.apiKey)).status).toBe(200);
    const d = await req("PATCH", `/nodes/${id}`, { content: "<p>PEND-DRAFT</p>" }, ed.apiKey);
    const pv = Number(d.data.node.version);
    expect((await req("POST", `/nodes/${id}/submit-review`, {}, ed.apiKey)).status).toBe(201);
    const versionsList = await req("GET", `/nodes/${id}/versions`, undefined, owner.apiKey);
    const row = versionsList.data.versions.find((v: any) => Number(v.version) === pv);
    expect(row?.status).toBe("pending_review");
    for (const path of [`/nodes/${id}/hosted?v=${pv}`, `/nodes/${id}?format=raw&v=${pv}`]) {
      const res = await get(path, owner);
      expect(res.status, path).toBe(404);
      expect(await res.text()).not.toContain("PEND-DRAFT");
    }
  });

  it("a superseded approved release stays servable: approve v1 and v2, ?v=v1 serves v1", async () => {
    const id = await createAsEd({ title: "Two approvals", type: "artifact", content: "<p>REL-V1</p>" });
    expect((await req("POST", `/nodes/${id}/submit-review`, {}, ed.apiKey)).status).toBe(201);
    expect((await req("POST", `/nodes/${id}/approve`, {}, owner.apiKey)).status).toBe(200);
    const v1 = Number((await get(`/nodes/${id}/hosted`, owner)).headers.get("x-artifact-snapshot"));
    expect((await req("PATCH", `/nodes/${id}`, { content: "<p>REL-V2</p>" }, ed.apiKey)).status).toBe(200);
    expect((await req("POST", `/nodes/${id}/submit-review`, {}, ed.apiKey)).status).toBe(201);
    expect((await req("POST", `/nodes/${id}/approve`, {}, owner.apiKey)).status).toBe(200);
    expect(await (await get(`/nodes/${id}/hosted`, owner)).text()).toContain("REL-V2");
    for (const path of [`/nodes/${id}/hosted?v=${v1}`, `/nodes/${id}?format=raw&v=${v1}`]) {
      const res = await get(path, owner);
      expect(res.status, path).toBe(200);
      expect(await res.text()).toContain("REL-V1");
    }
  });

  it("reconstruct failure with a newer draft on disk serves nothing, not the draft", async () => {
    const id = await createAsEd({ title: "Fragile app", type: "artifact", content: "<p>FRAG-APPROVED</p>" });
    expect((await req("POST", `/nodes/${id}/submit-review`, {}, ed.apiKey)).status).toBe(201);
    expect((await req("POST", `/nodes/${id}/approve`, {}, owner.apiKey)).status).toBe(200);
    expect((await req("PATCH", `/nodes/${id}`, { content: "<p>FRAG-DRAFT</p>" }, ed.apiKey)).status).toBe(200);
    dropHistory(nestId, id.replace(/^nodes\//, ""));
    for (const path of [`/nodes/${id}/hosted`, `/nodes/${id}?format=raw`]) {
      const res = await get(path, owner);
      expect(await res.text(), path).not.toContain("FRAG-DRAFT");
    }
  });
});
