/**
 * PO-1620: server admins manage templates.
 *
 * Root (server admin) lists the libraries and their templates, adds and
 * removes a library, and retires a template through review. The fixture
 * template (team-tracker: a table, an app page and a dashboard) is the only
 * content. Each `it` names the ticket example (EX-n) it covers.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { randomUUID } from "crypto";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit, settleSeals } from "./helpers.js";
import { readFixture, publishFixture, withId, type Fixture } from "./template-fixture.js";
import { parseManifest } from "../src/surfaces/services/seed-format.js";
import { withRetired } from "../src/nests/template-admin-service.js";

type User = { apiKey: string; userId: string; email: string; cookie: string };
let app: any;
let env: { cleanup: () => Promise<void> } | undefined;
let root: User; // server admin
let olivia: User; // owns a nest, reads the library; not a server admin
let L: string;
let base: Fixture;
let made: string; // a nest made from team-tracker before it was retired

const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
async function serverMcp(name: string, args: Record<string, unknown>, apiKey: string) {
  const res = await app.request(`/mcp`, {
    method: "POST",
    headers: { ...MCP_HEADERS, Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const ct = res.headers.get("content-type") || "";
  const body = ct.includes("application/json") ? await res.json() : JSON.parse((await res.text()).split("\n").find((l: string) => l.startsWith("data: "))!.slice(6));
  return { text: String(body?.result?.content?.[0]?.text ?? ""), data: body?.result?.structuredContent, isError: !!body?.result?.isError };
}
async function newNest(owner: User, name = `Nest ${randomUUID().slice(0, 6)}`, recipe?: string) {
  const r = await jsonRequest(app, "POST", "/nests", { name, ...(recipe ? { recipe } : {}) }, owner.apiKey);
  return { status: r.status, id: r.data?.nest?.id as string, recipe: r.data?.recipe, data: r.data };
}
const admin = (who: User) => jsonRequest(app, "GET", "/templates/libraries", undefined, who.apiKey);
const recipeIds = async (who: User) => (await jsonRequest(app, "GET", "/recipes", undefined, who.apiKey)).data.recipes.map((r: any) => r.id);
async function approveAll(nestId: string) {
  const { getDb } = await import("../src/db/client.js");
  for (const r of (await getDb().all("SELECT node_id FROM review_requests WHERE nest_id = ? AND status = 'pending'", [nestId])) as Array<{ node_id: string }>) {
    const a = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${r.node_id}/approve`, { note: "ok" }, root.apiKey);
    expect(a.status, JSON.stringify(a.data)).toBe(200);
  }
  await settleSeals();
}

beforeAll(async () => {
  for (const k of ["FEATURE_SURFACES", "FEATURE_WORKFLOW_PLANE", "FEATURE_METACOGNITION"]) process.env[k] = "true";
  env = setupTestEnv() as any;
  app = await createTestApp("key", { superAdmins: ["root@tpl3.test"] });
  root = await registerUser(app, "root@tpl3.test", "Root");
  olivia = await registerUser(app, "olivia@tpl3.test", "Olivia");
  await resetAuthRateLimit();
  L = (await newNest(root, "Template library")).id;
  await jsonRequest(app, "POST", `/nests/${L}/collaborators`, { email: olivia.email, permission: "read" }, root.apiKey);
  await jsonRequest(app, "PATCH", `/nests/${L}/settings`, { stewardship_enabled: true, allow_self_approve: true }, root.apiKey);
  base = readFixture("team-tracker");
  await publishFixture(L, base, root.email);
  // A second template saved but never approved.
  await publishFixture(L, withId(base, "tracker-draft"), root.email, { draft: [...base.items.map((i) => i.rel), "seed"] });
  await settleSeals();
}, 120_000);
afterAll(async () => {
  for (const k of ["FEATURE_SURFACES", "FEATURE_WORKFLOW_PLANE", "FEATURE_METACOGNITION"]) delete process.env[k];
  await env?.cleanup?.();
});

describe("libraries", () => {
  it("EX-3: adding a library nest without review is refused (422); with review it is listed", async () => {
    const { id: X } = await newNest(root, "Ungoverned");
    const bad = await jsonRequest(app, "POST", "/templates/libraries", { nest_id: X }, root.apiKey);
    expect(bad.status).toBe(422);
    expect(bad.data.error).toMatch(/review turned on/);
    const ok = await jsonRequest(app, "POST", "/templates/libraries", { nest_id: L }, root.apiKey);
    expect(ok.status, JSON.stringify(ok.data)).toBe(200);
    expect(ok.data.seed_library_nests).toEqual([L]);
  });

  it("EX-1, EX-2: the admin list shows Built-in, then the library with each template's title, version, status and what it gives (tables, dashboards and apps counted)", async () => {
    const r = await admin(root);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.built_in.map((t: any) => t.id)).toEqual(expect.arrayContaining(["product-factory"]));
    expect(r.data.built_in.every((t: any) => t.source === "bundled")).toBe(true);
    expect(r.data.marketplace).toEqual({ available: false });
    const lib = r.data.libraries.find((l: any) => l.nest_id === L);
    expect(lib).toMatchObject({ name: "Template library", governed: true });
    const tracker = lib.templates.find((t: any) => t.id === "team-tracker");
    expect(tracker).toMatchObject({ status: "published", version: 1, source: "library", scope: "org", retired: false, recipe_id: `${L}:team-tracker` });
    expect(tracker.gets.tables).toEqual(["Requests"]);
    expect(tracker.gets.views).toHaveLength(1);
    expect(tracker.gets.artifacts).toHaveLength(1);
  });

  it("EX-1: a template saved but never approved is listed as a draft, with its open reviews; one whose approved manifest does not load is invalid, with the reason", async () => {
    const lib = (await admin(root)).data.libraries.find((l: any) => l.nest_id === L);
    const d = lib.templates.find((t: any) => t.id === "tracker-draft");
    expect(d).toMatchObject({ status: "draft", version: null, gets: null });
    expect(await recipeIds(olivia)).not.toContain(`${L}:tracker-draft`);
    // An approved manifest that names a document the library doesn't have.
    const f = withId(base, "tracker-broken");
    f.items = f.items.filter((i) => i.rel !== "work/requests-app");
    await publishFixture(L, f, root.email);
    await settleSeals();
    const lib2 = (await admin(root)).data.libraries.find((l: any) => l.nest_id === L);
    const broken = lib2.templates.find((t: any) => t.id === "tracker-broken");
    expect(broken.status).toBe("invalid");
    expect(broken.error).toBeTruthy();
    expect(await recipeIds(olivia)).not.toContain(`${L}:tracker-broken`);
  });

  it("EX-10, EX-11: a person who is not a server admin is refused the list and every change (403)", async () => {
    expect((await admin(olivia)).status).toBe(403);
    expect((await jsonRequest(app, "POST", "/templates/libraries", { nest_id: L }, olivia.apiKey)).status).toBe(403);
    expect((await jsonRequest(app, "DELETE", `/templates/libraries/${L}`, undefined, olivia.apiKey)).status).toBe(403);
    expect((await jsonRequest(app, "POST", "/templates/retire", { library_nest_id: L, template_id: "team-tracker" }, olivia.apiKey)).status).toBe(403);
  });
});

describe("retire through review", () => {
  it("EX-5: retire writes retired: true as a draft for review; the template is still offered until it is approved", async () => {
    const r = await jsonRequest(app, "POST", "/templates/retire", { library_nest_id: L, template_id: "team-tracker" }, root.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data).toMatchObject({ status: "draft", retired: true, manifest_id: "nodes/seeds/team-tracker/seed" });
    expect(typeof r.data.review_id).toBe("string");
    expect(await recipeIds(olivia)).toContain(`${L}:team-tracker`);
    const lib = (await admin(root)).data.libraries.find((l: any) => l.nest_id === L);
    expect(lib.templates.find((t: any) => t.id === "team-tracker").pending_reviews).toBeGreaterThanOrEqual(1);
  });

  it("EX-6: once approved, the template leaves the picker and a new nest from it is 404; it is listed as retired", async () => {
    // A nest made from it BEFORE the retirement is approved.
    const before = await newNest(olivia, "Made before", `${L}:team-tracker`);
    expect(before.recipe.status, JSON.stringify(before.recipe)).toBe("applied");
    made = before.id;
    await approveAll(L);
    expect(await recipeIds(olivia)).not.toContain(`${L}:team-tracker`);
    const after = await newNest(olivia, "Made after", `${L}:team-tracker`);
    expect(after.status).toBe(404);
    const lib = (await admin(root)).data.libraries.find((l: any) => l.nest_id === L);
    expect(lib.templates.find((t: any) => t.id === "team-tracker")).toMatchObject({ status: "retired", retired: true });
  });

  it("EX-6: a nest made from it keeps everything, and may still re-apply it; a fresh apply is refused", async () => {
    const { engineCache } = await import("../src/nodes/engine.js");
    const { storage } = await engineCache.get(made);
    expect((await storage.readDocument("nodes/work/requests")).frontmatter.type).toBe("table");
    expect((await storage.readDocument("nodes/work/dashboard")).frontmatter.type).toBe("view");
    const re = await jsonRequest(app, "POST", "/surfaces/seeds/apply", { nest_id: made, seed_id: "team-tracker", library_nest_id: L }, olivia.apiKey);
    expect(re.status, JSON.stringify(re.data)).toBe(200);
    const fresh = await newNest(olivia, "Fresh");
    const no = await jsonRequest(app, "POST", "/surfaces/seeds/apply", { nest_id: fresh.id, seed_id: "team-tracker", library_nest_id: L }, olivia.apiKey);
    expect(no.status).toBe(422);
    expect(no.data.error).toMatch(/retired/);
  });

  it("EX-7: bringing it back (retired: false) is a draft too; approved, it is offered again", async () => {
    const r = await jsonRequest(app, "POST", "/templates/retire", { library_nest_id: L, template_id: "team-tracker", retired: false }, root.apiKey);
    expect(r.data).toMatchObject({ status: "draft", retired: false });
    await approveAll(L);
    expect(await recipeIds(olivia)).toContain(`${L}:team-tracker`);
  });
});

describe("scope", () => {
  it("EX-8, EX-1: scope: marketplace is listed for the admin as marketplace and never offered", async () => {
    const f = withId(base, "tracker-market");
    f.yaml = f.yaml.replace(/^version: 1$/m, "version: 1\nscope: marketplace");
    await publishFixture(L, f, root.email);
    await settleSeals();
    expect(await recipeIds(olivia)).not.toContain(`${L}:tracker-market`);
    const lib = (await admin(root)).data.libraries.find((l: any) => l.nest_id === L);
    expect(lib.templates.find((t: any) => t.id === "tracker-market")).toMatchObject({ status: "marketplace", scope: "marketplace" });
    expect((await newNest(olivia, "M", `${L}:tracker-market`)).status).toBe(404);
  });

  it("manifest rules: the manifest refuses an unknown scope and a non-boolean retired; withRetired keeps the rest of the manifest", () => {
    const head = "---\nid: t\nversion: 1\ntitle: T\n";
    expect(() => parseManifest(`${head}scope: public\n---\n`)).toThrow(/scope must be one of org, marketplace/);
    expect(() => parseManifest(`${head}retired: "yes"\n---\n`)).toThrow(/retired must be true or false/);
    expect(parseManifest(`${head}---\n`)).toMatchObject({ scope: "org", retired: false });
    const text = "Intro line.\n\n```yaml\nid: t\nversion: 3\ntitle: T\n```\n\nOutro.";
    const on = withRetired(text, true);
    expect(on).toMatch(/^Intro line\./);
    expect(on).toMatch(/Outro\.$/);
    expect(parseManifest(on)).toMatchObject({ retired: true, version: 3, title: "T" });
    expect(parseManifest(withRetired(on, false)).retired).toBe(false);
  });
});

describe("removing a library", () => {
  it("EX-4: removing the library takes its templates off the picker; nests made from them and its documents stay", async () => {
    const r = await jsonRequest(app, "DELETE", `/templates/libraries/${L}`, undefined, root.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.seed_library_nests).toEqual([]);
    expect((await recipeIds(olivia)).some((id: string) => id.startsWith(`${L}:`))).toBe(false);
    const { engineCache } = await import("../src/nodes/engine.js");
    expect((await (await engineCache.get(L)).storage.readDocument("nodes/seeds/team-tracker/seed")).body).toContain("id: team-tracker");
    expect((await (await engineCache.get(made)).storage.readDocument("nodes/work/requests")).frontmatter.type).toBe("table");
    expect((await jsonRequest(app, "DELETE", `/templates/libraries/${L}`, undefined, root.apiKey)).status).toBe(404);
  });

  it("EX-12: MCP — context_template_library_add, context_template_libraries and context_template_retire match REST", async () => {
    const add = await serverMcp("context_template_library_add", { nest_id: L }, root.apiKey);
    expect(add.isError, add.text).toBe(false);
    expect(add.data.seed_library_nests).toEqual([L]);
    const list = await serverMcp("context_template_libraries", {}, root.apiKey);
    expect(list.isError, list.text).toBe(false);
    expect(list.data).toEqual((await admin(root)).data);
    expect(list.text).toMatch(/team-tracker v1/);
    const denied = await serverMcp("context_template_libraries", {}, olivia.apiKey);
    expect(denied.isError).toBe(true);
    const ret = await serverMcp("context_template_retire", { library_nest_id: L, template_id: "team-tracker" }, root.apiKey);
    expect(ret.isError, ret.text).toBe(false);
    expect(ret.data).toMatchObject({ status: "draft", retired: true });
  });
});
