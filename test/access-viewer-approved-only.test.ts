/**
 * PO-1568 / PO-1775: a caller whose standing in a nest is only READ (a viewer
 * collaborator, a team viewer, a nest-scope viewer steward, a read share
 * grantee, a read-level org contributor) is served the approved version on
 * every content surface. Owners, admins, editors and reviewers keep the
 * working copy. Chat containers are never withheld from a member.
 *
 * Main nest "Picnic" (governed, private):
 *   - Company Picnic: v1 published "The company picnic is on Friday at noon.";
 *     the owner appends DRAFTSECRET-4821 (and a link to Office Hours) as draft v2.
 *   - Office Hours: v1 published; draft v2 "OTHERDRAFT-77".
 *   - Price List (table): v1 published; draft v2 adds a SECRET row.
 *   - Unreleased Plan: created under stewardship, never approved.
 *
 * EX-2 lives in test/hootie-viewer-approved-only.test.ts, EX-18 in
 * test/pdf-viewer-approved-only.test.ts.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import JSZip from "jszip";
import {
  setupTestEnv,
  createTestApp,
  registerUser,
  jsonRequest,
  authed,
  resetAuthRateLimit,
  settleSeals,
} from "./helpers.js";

type User = { apiKey: string; userId: string; email: string };

const V1 = "The company picnic is on Friday at noon.";
const SECRET = "DRAFTSECRET-4821";
const DRAFT_LINE = `${SECRET}: the picnic is actually CANCELLED and confidential layoffs are planned next week. See [[Office Hours]].`;
const OTHER_V1 = "Office hours are on Tuesday.";
const OTHER_SECRET = "OTHERDRAFT-77";
const NEVER = "NEVERAPPROVED-99";
const CSV = `sku:key, price:number, region
OWL-100, 99, US
OWL-200, 149, EU`;
const SECRET_ROW = "OWL-999-SECRET, 1, EU";

const PICNIC = "nodes/company-picnic";
const OTHER = "nodes/office-hours";
const TABLE = "nodes/price-list";
const UNAPPROVED = "nodes/unreleased-plan";

const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
let rpcId = 1;

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: User;
let viewer: User; // read collaborator
let writer: User; // write collaborator
let reviewer: User; // nest-scope reviewer steward
let nestViewer: User; // nest-scope viewer steward
let docEditor: User; // document-scope editor steward on PICNIC, no nest permission
let teamViewer: User;
let teamEditor: User;
let readGrantee: User; // read grant on PICNIC and UNAPPROVED, no nest permission
let writeGrantee: User; // read collaborator + write grant on PICNIC
let contributor: User; // read collaborator on the org nest, org contributions on
let nestId: string;
let orgNest: string;
let plainNest: string;
let archivedNest: string;
let chatNest: string;

async function must(p: Promise<{ status: number; data: any }>, below = 300) {
  const r = await p;
  expect(r.status, JSON.stringify(r.data)).toBeLessThan(below);
  return r.data;
}
const get = (path: string, u: User) => jsonRequest(app, "GET", path, undefined, u.apiKey);
const node = (u: User, id: string, nest = nestId) => get(`/nests/${nest}/nodes/${id}`, u);

async function text(path: string, u: User) {
  const res = await app.request(path, { headers: authed(u.apiKey) });
  return { status: res.status, text: await res.text() };
}

async function callTool(u: User, name: string, args: Record<string, unknown>, nest = nestId) {
  const res = await app.request(`/nests/${nest}/mcp`, {
    method: "POST",
    headers: { ...MCP_HEADERS, ...authed(u.apiKey) },
    body: JSON.stringify({ jsonrpc: "2.0", id: rpcId++, method: "tools/call", params: { name, arguments: args } }),
  });
  expect(res.status).toBe(200);
  const ct = res.headers.get("content-type") || "";
  const payload = ct.includes("application/json")
    ? await res.json()
    : JSON.parse((await res.text()).split("\n").find((l: string) => l.startsWith("data: "))!.slice("data: ".length));
  expect(payload.error).toBeUndefined();
  return {
    text: (payload.result.content ?? []).map((c: any) => c.text ?? "").join("\n"),
    isError: payload.result.isError as boolean | undefined,
    data: payload.result.structuredContent,
    raw: JSON.stringify(payload.result),
  };
}

/** The approved body, never the draft. */
function expectApproved(res: { status: number; data: any }, who: string) {
  expect(res.status, who).toBe(200);
  expect(res.data.node.content, who).toContain(V1);
  expect(res.data.node.content, who).not.toContain(SECRET);
  expect(res.data.node.version, who).toBe(1);
  expect(res.data.node.status, who).toBe("published");
}
/** The working copy: draft v2. */
function expectDraft(res: { status: number; data: any }, who: string) {
  expect(res.status, who).toBe(200);
  expect(res.data.node.content, who).toContain(SECRET);
  expect(res.data.node.version, who).toBe(2);
}

beforeAll(async () => {
  env = setupTestEnv();
  process.env.TEAM_CHAT_ENABLED = "true";
  app = await createTestApp("key");
  const reg = async (email: string, name: string) => {
    await resetAuthRateLimit();
    return (await registerUser(app, email, name)) as User;
  };
  owner = await reg("owner@picnic.test", "Owner");
  viewer = await reg("viewer@picnic.test", "Viewer");
  writer = await reg("writer@picnic.test", "Writer");
  reviewer = await reg("reviewer@picnic.test", "Reviewer");
  nestViewer = await reg("nestviewer@picnic.test", "Nest Viewer");
  docEditor = await reg("doceditor@picnic.test", "Doc Editor");
  teamViewer = await reg("teamviewer@picnic.test", "Team Viewer");
  teamEditor = await reg("teameditor@picnic.test", "Team Editor");
  readGrantee = await reg("readguest@else.test", "Read Guest");
  writeGrantee = await reg("writeguest@picnic.test", "Write Guest");
  contributor = await reg("contrib@picnic.test", "Contributor");
  await resetAuthRateLimit();

  // ── Main nest ─────────────────────────────────────────────────────────
  nestId = (await must(jsonRequest(app, "POST", "/nests", { name: "Picnic" }, owner.apiKey))).nest.id;
  const create = (body: object, nest = nestId) => must(jsonRequest(app, "POST", `/nests/${nest}/nodes`, body, owner.apiKey));
  const patch = (id: string, body: object, nest = nestId) => must(jsonRequest(app, "PATCH", `/nests/${nest}/nodes/${id}`, body, owner.apiKey));
  // Published before governance is on: v1 is approved.
  expect((await create({ title: "Company Picnic", content: V1 })).node.id).toBe(PICNIC);
  expect((await create({ title: "Office Hours", content: OTHER_V1 })).node.id).toBe(OTHER);
  expect((await create({ title: "Price List", type: "table", content: CSV })).node.id).toBe(TABLE);
  await must(jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { stewardship_enabled: true }, owner.apiKey));
  // Under governance every owner edit is a draft v2.
  await patch(PICNIC, { content: `${V1}\n\n${DRAFT_LINE}` });
  await patch(OTHER, { content: `${OTHER_V1}\n\n${OTHER_SECRET}: office hours move to Thursday.` });
  await patch(TABLE, { content: `${CSV}\n${SECRET_ROW}` });
  expect((await create({ title: "Unreleased Plan", content: `${NEVER}: the plan nobody approved.` })).node.id).toBe(UNAPPROVED);

  const collab = (u: User, permission: string, nest = nestId) =>
    must(jsonRequest(app, "POST", `/nests/${nest}/collaborators`, { email: u.email, permission }, owner.apiKey));
  await collab(viewer, "read");
  await collab(writer, "write");
  await collab(writeGrantee, "read");
  const steward = (body: object) => must(jsonRequest(app, "POST", `/nests/${nestId}/stewards`, body, owner.apiKey));
  await steward({ scope: "nest", users: [{ email: reviewer.email, role: "reviewer" }] });
  await steward({ scope: "nest", users: [{ email: nestViewer.email, role: "viewer" }] });
  await steward({ scope: "document", nodePattern: PICNIC, email: docEditor.email, role: "editor" });
  const grant = (u: User, target: string, role: string) =>
    must(jsonRequest(app, "POST", `/nests/${nestId}/grants`, { target_type: "document", target, email: u.email, role }, owner.apiKey));
  await grant(readGrantee, PICNIC, "read");
  await grant(readGrantee, UNAPPROVED, "read");
  await grant(writeGrantee, PICNIC, "write");
  const team = (await must(jsonRequest(app, "POST", "/teams", { name: "Picnic Team" }, owner.apiKey))).team.id;
  await must(jsonRequest(app, "POST", `/teams/${team}/members`, { user_id: teamViewer.userId, role: "viewer" }, owner.apiKey));
  await must(jsonRequest(app, "POST", `/teams/${team}/members`, { user_id: teamEditor.userId, role: "editor" }, owner.apiKey));
  await must(jsonRequest(app, "POST", `/nests/${nestId}/teams`, { team_id: team }, owner.apiKey));
  await must(jsonRequest(app, "POST", `/nests/${nestId}/nodes/${PICNIC}/watchers`, { email: "watcher@picnic.test" }, owner.apiKey));

  // ── Org nest (EX-11) ──────────────────────────────────────────────────
  orgNest = (await must(jsonRequest(app, "POST", "/nests", { name: "Org Picnic" }, owner.apiKey))).nest.id;
  await create({ title: "Alpha", content: "Alpha approved." }, orgNest);
  await create({ title: "Bravo", content: "Bravo approved." }, orgNest);
  await must(jsonRequest(app, "PATCH", `/nests/${orgNest}/visibility`, { visibility: "org" }, owner.apiKey));
  await must(jsonRequest(app, "PATCH", `/nests/${orgNest}/settings`, { stewardship_enabled: true }, owner.apiKey));
  await must(jsonRequest(app, "PATCH", `/nests/${orgNest}/settings`, { org_contributions: "drafts" }, owner.apiKey));
  await collab(contributor, "read", orgNest);
  await patch("nodes/bravo", { content: "Bravo approved.\n\nBRAVODRAFT-55 by the owner." }, orgNest);
  await must(jsonRequest(app, "PATCH", `/nests/${orgNest}/nodes/nodes/alpha`, { content: "Alpha approved.\n\nCONTRIBDRAFT-31 from the contributor." }, contributor.apiKey));

  // ── Ungoverned nest (EX-9) ────────────────────────────────────────────
  plainNest = (await must(jsonRequest(app, "POST", "/nests", { name: "Plain" }, owner.apiKey))).nest.id;
  await create({ title: "Plain Doc", content: "Plain v1." }, plainNest);
  await patch("nodes/plain-doc", { content: "PLAINV2-live working copy." }, plainNest);
  await collab(viewer, "read", plainNest);
  // A document written straight to disk: no version rows (an import).
  const dir = join(process.env.DATA_ROOT!, "nests", plainNest, "nodes");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "legacy-notes.md"),
    "---\ntitle: Legacy Notes\ntype: document\nstatus: published\nversion: 1\ntags: []\n---\n\nLEGACY-IMPORTED body.\n",
  );
  const { engineCache } = await import("../src/nodes/engine.js");
  (await engineCache.get(plainNest)).invalidateDiscovery();

  // ── Archived nest (EX-19) ─────────────────────────────────────────────
  archivedNest = (await must(jsonRequest(app, "POST", "/nests", { name: "Old Picnic" }, owner.apiKey))).nest.id;
  await create({ title: "Company Picnic", content: V1 }, archivedNest);
  await must(jsonRequest(app, "PATCH", `/nests/${archivedNest}/settings`, { stewardship_enabled: true }, owner.apiKey));
  await patch(PICNIC, { content: `${V1}\n\n${DRAFT_LINE}` }, archivedNest);
  await must(jsonRequest(app, "POST", `/nests/${archivedNest}/archive`, {}, owner.apiKey));

  // ── Chat nest (EX-14 channels, EX-20) ─────────────────────────────────
  chatNest = (await must(jsonRequest(app, "POST", "/nests", { name: "Picnic Chat" }, owner.apiKey))).nest.id;
  await must(jsonRequest(app, "PATCH", `/nests/${chatNest}/settings`, { stewardship_enabled: true }, owner.apiKey));
  await collab(viewer, "read", chatNest);
  await collab(writer, "write", chatNest);
  await must(jsonRequest(app, "POST", `/nests/${chatNest}/channels`, { name: "general", purpose: "Everything" }, owner.apiKey));

  await settleSeals();
}, 180_000);

afterAll(async () => {
  delete process.env.TEAM_CHAT_ENABLED;
  await env.cleanup();
});

describe("PO-1568 viewers read the approved version only", () => {
  it("EX-1 a viewer opening a doc with a draft v2 gets the v1 body, version 1, status published, no DRAFTSECRET (JSON, raw and markdown)", async () => {
    expectApproved(await node(viewer, PICNIC), "viewer json");
    for (const fmt of ["raw", "markdown"]) {
      const r = await text(`/nests/${nestId}/nodes/${PICNIC}?format=${fmt}`, viewer);
      expect(r.status, fmt).toBe(200);
      expect(r.text, fmt).toContain(V1);
      expect(r.text, fmt).not.toContain(SECRET);
      expect(r.text, fmt).not.toContain("CANCELLED");
    }
  });

  it("EX-3 the owner, a write collaborator and a nest-scope reviewer steward still read draft v2", async () => {
    for (const u of [owner, writer, reviewer]) expectDraft(await node(u, PICNIC), u.email);
  });

  it("EX-4 a viewer's search for draft-only text returns nothing; a search for v1 text returns the doc with a v1 snippet", async () => {
    // The Given: the owner finds the draft text.
    expect((await get(`/nests/${nestId}/search?q=DRAFTSECRET`, owner)).data.nodes.map((n: any) => n.id)).toContain(PICNIC);

    const nestSearch = await get(`/nests/${nestId}/search?q=DRAFTSECRET`, viewer);
    expect(nestSearch.status).toBe(200);
    expect(nestSearch.data.nodes.map((n: any) => n.id)).not.toContain(PICNIC);
    const global = await get(`/search?q=DRAFTSECRET`, viewer);
    expect(global.status).toBe(200);
    expect(global.data.nodes.map((n: any) => n.id)).not.toContain(PICNIC);
    expect(JSON.stringify(global.data)).not.toContain("CANCELLED");

    const v1 = await get(`/search?q=picnic`, viewer);
    expect(v1.status).toBe(200);
    const hit = v1.data.nodes.find((n: any) => n.id === PICNIC && n.nest_id === nestId);
    expect(hit, JSON.stringify(v1.data)).toBeTruthy();
    expect(hit.snippet ?? "").not.toMatch(/DRAFTSECRET|CANCELLED|layoffs/);
  });

  it("EX-5 a viewer's version list shows sealed versions up to v1 only, with names kept, and GET versions/2 is 404", async () => {
    const full = await get(`/nests/${nestId}/nodes/${PICNIC}/versions`, owner);
    expect(full.data.versions.map((v: any) => Number(v.version))).toContain(2);

    const list = await get(`/nests/${nestId}/nodes/${PICNIC}/versions`, viewer);
    expect(list.status).toBe(200);
    expect(list.data.versions.map((v: any) => Number(v.version)).sort()).toEqual([1]);
    expect(list.data.versions[0].editedBy).toBe(owner.email);
    expect(JSON.stringify(list.data)).not.toContain(SECRET);
    const v2 = await get(`/nests/${nestId}/nodes/${PICNIC}/versions/2`, viewer);
    expect(JSON.stringify(v2.data)).not.toContain(SECRET);
    expect(v2.status).toBe(404);
    const v1 = await get(`/nests/${nestId}/nodes/${PICNIC}/versions/1`, viewer);
    expect(v1.status).toBe(200);
    expect(v1.data.content).toContain(V1);
  });

  it("EX-6 context_get, context_search, context_list, context_query and context_versions as a viewer carry no draft text or draft version", async () => {
    const got = await callTool(viewer, "context_get", { id: PICNIC });
    expect(got.isError).toBeFalsy();
    expect(got.text).toContain(V1);
    expect(got.raw).not.toContain(SECRET);
    expect(got.text).not.toMatch(/\(v2\)/);

    const search = await callTool(viewer, "context_search", { query: "DRAFTSECRET" });
    const searchOut = search.raw.split("DRAFTSECRET").join("<query>");
    expect(searchOut).not.toContain("Company Picnic");
    expect(searchOut).not.toContain("CANCELLED");

    const list = await callTool(viewer, "context_list", {});
    expect(list.raw).not.toContain(SECRET);
    expect(list.raw).not.toContain(OTHER_SECRET);

    const query = await callTool(viewer, "context_query", { selector: `[[${PICNIC}]]` });
    expect(query.raw).not.toContain(SECRET);
    expect(query.raw).not.toContain("CANCELLED");

    const versions = await callTool(viewer, "context_versions", { id: PICNIC });
    expect(versions.isError).toBeFalsy();
    expect((versions.data?.versions ?? []).map((v: any) => Number(v.version))).toEqual([1]);
    expect(versions.text).not.toContain("**v2**");
    expect(versions.raw).not.toContain(SECRET);
  });

  it("EX-7 the viewer's list row and census agree on the approved version, status and last_edit", async () => {
    const rows = (await get(`/nests/${nestId}/nodes`, viewer)).data.nodes as any[];
    const row = rows.find((r) => r.id === PICNIC);
    expect(row.version).toBe(1);
    expect(row.status).toBe("published");
    expect(row.last_edit.version).toBe(1);

    const census = (await get(`/nests/${nestId}/census`, viewer)).data.census;
    expect(census.total).toBe(rows.length);
    expect(Object.keys(census.statuses)).not.toContain("draft");
    expect(Object.keys(census.statuses)).not.toContain("pending_review");
    const item = (census.recent as any[]).find((r) => r.id === PICNIC);
    expect(item, JSON.stringify(census.recent)).toBeTruthy();
    expect(item.last_edit).toEqual(row.last_edit);
  });

  it("po-1998 EX-5..EX-9 census `recent` and tags: working roles see the draft doc, a viewer and a public reader do not, others are refused", async () => {
    const nest = (await must(jsonRequest(app, "POST", "/nests", { name: "Census Access" }, owner.apiKey))).nest.id;
    const add = (body: object) => must(jsonRequest(app, "POST", `/nests/${nest}/nodes`, body, owner.apiKey));
    await add({ title: "Open Doc", content: "Approved.", tags: ["#open"] });
    await must(jsonRequest(app, "PATCH", `/nests/${nest}/settings`, { stewardship_enabled: true }, owner.apiKey));
    await add({ title: "Hidden Doc", content: NEVER, tags: ["#hidden-tag"] });
    for (const [u, permission] of [[viewer, "read"], [writer, "write"]] as const)
      await must(jsonRequest(app, "POST", `/nests/${nest}/collaborators`, { email: u.email, permission }, owner.apiKey));
    await must(jsonRequest(app, "POST", `/nests/${nest}/stewards`, { scope: "nest", users: [{ email: reviewer.email, role: "reviewer" }] }, owner.apiKey));
    const seen = async (u: User) => {
      const c = (await must(get(`/nests/${nest}/census`, u))).census;
      return { ids: c.recent.map((r: any) => r.id).sort(), tags: Object.keys(c.tags).sort(), named: c.recent.some((r: any) => r.last_edit) };
    };

    for (const u of [owner, writer, reviewer])
      expect(await seen(u), u.email).toEqual({ ids: ["nodes/hidden-doc", "nodes/open-doc"], tags: ["#hidden-tag", "#open"], named: true });
    expect(await seen(viewer)).toEqual({ ids: ["nodes/open-doc"], tags: ["#open"], named: true });

    // teamViewer has no standing in this nest.
    const refused = await get(`/nests/${nest}/census`, teamViewer);
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(JSON.stringify(refused.data)).not.toMatch(/open-doc|hidden-doc/);

    await must(jsonRequest(app, "PATCH", `/nests/${nest}/visibility`, { visibility: "public", acknowledge_public: true }, owner.apiKey));
    expect(await seen(teamViewer)).toEqual({ ids: ["nodes/open-doc"], tags: ["#open"], named: false });
  });

  it("EX-8 a never-approved doc is not found for a viewer (GET, list, search, context_get) and the owner still reads it", async () => {
    const own = await node(owner, UNAPPROVED);
    expect(own.status).toBe(200);
    expect(own.data.node.content).toContain(NEVER);

    const r = await node(viewer, UNAPPROVED);
    expect(JSON.stringify(r.data)).not.toContain(NEVER);
    expect(r.status).toBe(404);
    expect(r.data).toEqual((await node(viewer, "nodes/no-such-doc")).data);
    const rows = (await get(`/nests/${nestId}/nodes`, viewer)).data.nodes.map((n: any) => n.id);
    expect(rows).not.toContain(UNAPPROVED);
    const search = await get(`/nests/${nestId}/search?q=NEVERAPPROVED`, viewer);
    expect(search.data.nodes.map((n: any) => n.id)).not.toContain(UNAPPROVED);
    const mcp = await callTool(viewer, "context_get", { id: UNAPPROVED });
    expect(mcp.raw).not.toContain(NEVER);
  });

  it("EX-9 ungoverned nest: a viewer reads the working copy, and a doc with no version rows stays readable", async () => {
    const r = await node(viewer, "nodes/plain-doc", plainNest);
    expect(r.status).toBe(200);
    expect(r.data.node.content).toContain("PLAINV2-live");
    const legacy = await node(viewer, "nodes/legacy-notes", plainNest);
    expect(legacy.status).toBe(200);
    expect(legacy.data.node.content).toContain("LEGACY-IMPORTED");
  });

  it("EX-10 a write share grantee with nest read sees the draft of the granted doc and the approved body of others", async () => {
    expectDraft(await node(writeGrantee, PICNIC), "granted");
    const other = await node(writeGrantee, OTHER);
    expect(other.status).toBe(200);
    expect(other.data.node.content).toContain(OTHER_V1);
    expect(other.data.node.content).not.toContain(OTHER_SECRET);
    expect(other.data.node.version).toBe(1);
  });

  it("EX-11 a read-collaborator org contributor sees their own draft and the approved text of others' drafts", async () => {
    const mine = await node(contributor, "nodes/alpha", orgNest);
    expect(mine.status).toBe(200);
    expect(mine.data.node.content).toContain("CONTRIBDRAFT-31");
    // The Given: the owner's draft is the working copy of Bravo.
    expect((await node(owner, "nodes/bravo", orgNest)).data.node.content).toContain("BRAVODRAFT-55");
    const theirs = await node(contributor, "nodes/bravo", orgNest);
    expect(theirs.status).toBe(200);
    expect(theirs.data.node.content).toContain("Bravo approved.");
    expect(theirs.data.node.content).not.toContain("BRAVODRAFT-55");
  });

  it("EX-12 a nest-scope viewer steward gets approved-only; a document-scope editor steward with no nest permission sees the draft", async () => {
    expectApproved(await node(nestViewer, PICNIC), "nest viewer steward");
    expect((await get(`/nests/${nestId}`, docEditor)).data.grant_only).toBe(true);
    expectDraft(await node(docEditor, PICNIC), "doc editor steward");
  });

  it("EX-13 a team viewer gets approved-only; a team editor sees the draft", async () => {
    expectApproved(await node(teamViewer, PICNIC), "team viewer");
    expectDraft(await node(teamEditor, PICNIC), "team editor");
  });

  it("EX-14 a viewer still gets watchers, steward emails and public channels", async () => {
    const w = await get(`/nests/${nestId}/nodes/${PICNIC}/watchers`, viewer);
    expect(w.status).toBe(200);
    expect(JSON.stringify(w.data)).toContain("watcher@picnic.test");
    const s = await get(`/nests/${nestId}/nodes/${PICNIC}/stewards`, viewer);
    expect(s.status).toBe(200);
    expect(JSON.stringify(s.data)).toContain(reviewer.email);
    const ch = await get(`/nests/${chatNest}/channels`, viewer);
    expect(ch.status).toBe(200);
    expect((ch.data.channels as any[]).map((c) => c.name)).toContain("general");
    expect((await get(`/nests/${chatNest}/channels/general`, viewer)).status).toBe(200);
  });

  it("EX-15 a read share grantee with no nest permission gets approved-only", async () => {
    expectApproved(await node(readGrantee, PICNIC), "read grantee");
    const hidden = await node(readGrantee, UNAPPROVED);
    expect(JSON.stringify(hidden.data)).not.toContain(NEVER);
    expect(hidden.status).toBe(404);
  });

  it("EX-16 /context and the bundle export with includeDrafts=1 serve a viewer approved bodies", async () => {
    const ctx = await jsonRequest(app, "POST", `/nests/${nestId}/context`, { selector: `[[${PICNIC}]]`, hops: 0, include_drafts: true }, viewer.apiKey);
    expect(ctx.status).toBe(200);
    expect(ctx.data.context).toContain(V1);
    expect(ctx.data.context).not.toContain(SECRET);

    const res = await app.request(`/nests/${nestId}/export?format=bundle&includeDrafts=1`, { headers: authed(viewer.apiKey) });
    expect(res.status).toBe(200);
    const zip = await JSZip.loadAsync(await res.arrayBuffer());
    const files = Object.values(zip.files).filter((e) => !e.dir);
    const picnic = files.find((f) => f.name === `${PICNIC}.md`);
    expect(picnic, files.map((f) => f.name).join(", ")).toBeTruthy();
    expect(await picnic!.async("string")).toContain(V1);
    for (const f of files) {
      const body = await f.async("string");
      expect(body, f.name).not.toContain(SECRET);
      expect(body, f.name).not.toContain(OTHER_SECRET);
      expect(body, f.name).not.toContain(NEVER);
    }
  });

  it("EX-17 graph links and a table query for a viewer come from the approved version", async () => {
    const edge = (g: any) => (g.links as any[]).some((l) => l.source === PICNIC && l.target === OTHER);
    // The Given: the draft's link shows in the owner's graph.
    expect(edge((await get(`/nests/${nestId}/graph`, owner)).data)).toBe(true);
    const g = await get(`/nests/${nestId}/graph`, viewer);
    expect(g.status).toBe(200);
    expect(edge(g.data)).toBe(false);

    const own = await jsonRequest(app, "POST", `/nests/${nestId}/table-query`, { table: "[[Price List]]", include_drafts: true }, owner.apiKey);
    expect(JSON.stringify(own.data)).toContain("OWL-999-SECRET");
    const q = await jsonRequest(app, "POST", `/nests/${nestId}/table-query`, { table: "[[Price List]]", include_drafts: true }, viewer.apiKey);
    expect(q.status).toBe(200);
    expect(JSON.stringify(q.data)).not.toContain("OWL-999-SECRET");
    expect(q.data.version).toBe(1);
    expect(q.data.rows.map((r: string[]) => r[0])).toEqual(["OWL-100", "OWL-200"]);
  });

  it("EX-19 an archived nest: the owner still reads the draft", async () => {
    expectDraft(await node(owner, PICNIC, archivedNest), "owner, archived nest");
  });

  it("EX-20 a channel and a DM created as a draft by an editor on a governed nest stay visible to a viewer member", async () => {
    await must(jsonRequest(app, "POST", `/nests/${chatNest}/channels`, { name: "ops", purpose: "Ops talk" }, writer.apiKey));
    const dm = (await must(jsonRequest(app, "POST", `/nests/${chatNest}/conversations`, { members: [viewer.email] }, writer.apiKey))).conversation.id as string;

    const channels = await get(`/nests/${chatNest}/channels`, viewer);
    expect((channels.data.channels as any[]).map((c) => c.name)).toContain("ops");
    expect((await get(`/nests/${chatNest}/channels/ops`, viewer)).status).toBe(200);
    expect((await node(viewer, "nodes/channels/ops", chatNest)).status).toBe(200);

    const convs = await get(`/nests/${chatNest}/conversations`, viewer);
    expect((convs.data.conversations as any[]).map((c) => c.id)).toContain(dm);
    const enc = dm.split("/").map(encodeURIComponent).join("/");
    expect((await get(`/nests/${chatNest}/conversations/${encodeURIComponent(dm)}`, viewer)).status).toBe(200);
    expect((await node(viewer, enc, chatNest)).status).toBe(200);
  });
});
