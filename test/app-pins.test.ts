/**
 * Pin an app to Home or to a nest (PO-1613).
 *
 * An app pin is a document pin (node_pins, src/nodes/doc-pins.ts) of a §1.12
 * view whose layout has an html block (PO-1585's `view_app.available`). No new
 * store: pin for everyone (scope "nest") puts a tile on the nest's front; pin
 * for me (scope "user") puts a tile on my Home (GET /me/apps). MCP parity:
 * `context_app_pins` (read) and `context_app_pin` (write), server-level.
 *
 * Test data and examples EX-1..EX-11 are on the Engineering Ops ticket
 * "[Community Nest] Pin an app to Home or to a nest". Fernhill nest: Priya
 * owner, Alex read collaborator + nest-wide reviewer steward, Dana editor
 * (write collaborator), Vic a document grant on Pipeline board only, Sal no
 * access.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

type User = { apiKey: string; userId: string; email: string };

const ART_HTML = "<!doctype html><html><head><script>/*app*/</script></head><body></body></html>";
const T_CSV = "id:key,label,amount:number\nr1,Alpha,10\nr2,Beta,20";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User;
let alex: User;
let dana: User;
let vic: User;
let sal: User;
let nestId: string;
let pipelineId: string;
let notesId: string;
let leadsId: string;
let vicGrantId: string;

const pins = (u: User) => jsonRequest(app, "GET", `/nests/${nestId}/pins`, undefined, u.apiKey);
const pin = (u: User, nodeId: string, scope: "nest" | "user") =>
  jsonRequest(app, "POST", `/nests/${nestId}/pins`, { node_id: nodeId, scope }, u.apiKey);
const unpin = (u: User, nodeId: string, scope: "nest" | "user") =>
  jsonRequest(app, "DELETE", `/nests/${nestId}/pins?node_id=${encodeURIComponent(nodeId)}&scope=${scope}`, undefined, u.apiKey);
const homeApps = (u: User) => jsonRequest(app, "GET", "/me/apps", undefined, u.apiKey);

async function mcp(key: string, method: string, params: Record<string, unknown> = {}): Promise<any> {
  const res = await app.request("/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  expect(res.status).toBe(200);
  const ct = res.headers.get("content-type") || "";
  if (ct.includes("application/json")) return res.json();
  const line = (await res.text()).split("\n").find((l) => l.startsWith("data: "));
  return JSON.parse(line!.slice("data: ".length));
}

async function call(key: string, name: string, args: Record<string, unknown> = {}) {
  const res = await mcp(key, "tools/call", { name, arguments: args });
  expect(res.error).toBeUndefined();
  return {
    text: res.result.content.map((c: any) => c.text).join(""),
    data: res.result.structuredContent,
    isError: !!res.result.isError,
  };
}

async function mk(body: Record<string, unknown>) {
  const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, body, priya.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  return r.data.node.id as string;
}

beforeAll(async () => {
  env = setupTestEnv();
  process.env.EXPERIMENTAL_DOC_PINS = "true";
  app = await createTestApp("key");
  priya = await registerUser(app, "priya@fernhill.test", "Priya");
  alex = await registerUser(app, "alex@fernhill.test", "Alex");
  dana = await registerUser(app, "dana@fernhill.test", "Dana");
  await resetAuthRateLimit();
  vic = await registerUser(app, "vic@fernhill.test", "Vic");
  sal = await registerUser(app, "sal@fernhill.test", "Sal");
  await resetAuthRateLimit();

  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, priya.apiKey)).data.nest.id;
  for (const [u, permission] of [
    [alex, "read"],
    [dana, "write"],
  ] as const) {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: u.email, permission }, priya.apiKey);
    expect(r.status).toBeLessThan(300);
  }

  const tId = await mk({ title: "Pipeline", type: "table", content: T_CSV });
  const aId = await mk({ title: "Pipeline app", type: "artifact", content: ART_HTML });
  pipelineId = await mk({
    title: "Pipeline board",
    type: "view",
    content: "The pipeline.",
    view: { blocks: [{ id: "d", data: { binding: tId } }, { id: "h", html: { ref: aId, data_from: ["d"], write_to: ["d"] } }] },
  });
  notesId = await mk({
    title: "Weekly notes",
    type: "view",
    content: "Just notes.",
    view: { blocks: [{ callout: { text: "no app here" } }] },
  });
  leadsId = await mk({
    title: "Leads app",
    type: "view",
    content: "Leads.",
    view: { blocks: [{ id: "h", html: { ref: aId } }] },
  });

  // PO-1568: the steward turns stewardship on after the docs exist, so they are published for readers.
  const st = await jsonRequest(
    app,
    "POST",
    `/nests/${nestId}/stewards`,
    { scope: "nest", users: [{ email: alex.email, role: "reviewer" }] },
    priya.apiKey,
  );
  expect(st.status).toBeLessThan(300);

  // Vic reads Pipeline board only (a document grant), not Leads app.
  const g = await jsonRequest(
    app,
    "POST",
    `/nests/${nestId}/grants`,
    { target_type: "document", target: pipelineId, email: vic.email, role: "read" },
    priya.apiKey,
  );
  expect(g.status, JSON.stringify(g.data)).toBeLessThan(300);
  vicGrantId = g.data.grant.id;
}, 90000);

afterAll(() => {
  delete process.env.EXPERIMENTAL_DOC_PINS;
  return env.cleanup();
});

describe("PO-1613 pin an app to Home or to a nest", () => {
  it("EX-1: an owner pins an app view for everyone; the pin says it is an app", async () => {
    expect((await pin(priya, pipelineId, "nest")).status).toBe(201);
    const res = await pins(alex);
    expect(res.status).toBe(200);
    const p = res.data.editorial.find((x: any) => x.node_id === pipelineId);
    expect(p).toMatchObject({ node_id: pipelineId, title: "Pipeline board", type: "view", app: true });
  });

  it("EX-7 (superseded by PO-1634, Misha D4): a view without an html block is not an app, but still pins as a view tile", async () => {
    expect((await pin(priya, notesId, "nest")).status).toBe(201);
    const res = await pins(alex);
    expect(res.data.editorial.find((x: any) => x.node_id === notesId)).toMatchObject({ app: false, kind: "view", tile: true });
    const r = await call(priya.apiKey, "context_app_pin", { nest: nestId, node: notesId, target: "home" });
    expect(r.isError, r.text).toBe(false);
    expect((await homeApps(priya)).data.apps).toEqual([expect.objectContaining({ node_id: notesId, kind: "view" })]);
    expect((await call(priya.apiKey, "context_app_pin", { nest: nestId, node: notesId, target: "home", pinned: false })).isError).toBe(false);
  });

  it("EX-4 (denied): an editor cannot pin to the nest front, by REST or MCP", async () => {
    expect((await pin(dana, leadsId, "nest")).status).toBe(403);
    const r = await call(dana.apiKey, "context_app_pin", { nest: nestId, node: leadsId, target: "nest" });
    expect(r.isError).toBe(true);
    const res = await pins(priya);
    expect(res.data.editorial.map((x: any) => x.node_id)).not.toContain(leadsId);
  });

  it("EX-5 (hidden): a tile for a view the caller cannot read is never shown or listed", async () => {
    expect((await pin(priya, leadsId, "nest")).status).toBe(201);
    const res = await pins(vic);
    expect(res.status).toBe(200);
    const ids = res.data.editorial.map((x: any) => x.node_id);
    expect(ids).toContain(pipelineId);
    expect(ids).not.toContain(leadsId);
    expect(JSON.stringify(res.data)).not.toContain("Leads app");

    const r = await call(vic.apiKey, "context_app_pins", { nest: nestId });
    expect(r.isError).toBe(false);
    expect(r.data.apps.map((a: any) => a.node_id)).toEqual([pipelineId]);
    expect(r.text).not.toContain("Leads app");

    // The curator sees both app tiles, and the plain view as a view tile (PO-1634).
    const own = await call(priya.apiKey, "context_app_pins", { nest: nestId });
    expect(own.data.apps.filter((a: any) => a.kind === "app").map((a: any) => a.node_id).sort()).toEqual([leadsId, pipelineId].sort());
    expect(own.data.apps.find((a: any) => a.node_id === notesId)).toMatchObject({ kind: "view" });
  });

  it("EX-3: pin for me puts the app on my Home with its nest; nobody else's Home changes", async () => {
    expect((await pin(dana, pipelineId, "user")).status).toBe(201);
    const res = await homeApps(dana);
    expect(res.status).toBe(200);
    expect(res.data.apps).toEqual([
      expect.objectContaining({ nest_id: nestId, nest_name: "Fernhill", node_id: pipelineId, title: "Pipeline board", kind: "app" }),
    ]);
    expect((await homeApps(alex)).data.apps).toEqual([]);
  });

  it("EX-9: unpinning removes the Home tile", async () => {
    expect((await unpin(dana, pipelineId, "user")).status).toBe(200);
    expect((await homeApps(dana)).data.apps).toEqual([]);
  });

  it("EX-8 (agent): an agent with Dana's key pins to Home, lists it, and unpins it over MCP", async () => {
    const listed = await mcp(dana.apiKey, "tools/list");
    const names = listed.result.tools.map((t: any) => t.name);
    expect(names).toContain("context_app_pin");
    expect(names).toContain("context_app_pins");

    const r = await call(dana.apiKey, "context_app_pin", { nest: "Fernhill", node: pipelineId, target: "home" });
    expect(r.isError, r.text).toBe(false);
    const home = await call(dana.apiKey, "context_app_pins");
    expect(home.isError).toBe(false);
    expect(home.data.home).toEqual([
      expect.objectContaining({ nest_id: nestId, nest_name: "Fernhill", node_id: pipelineId, title: "Pipeline board" }),
    ]);
    expect((await homeApps(dana)).data.apps.map((a: any) => a.node_id)).toEqual([pipelineId]);

    const off = await call(dana.apiKey, "context_app_pin", { nest: nestId, node: pipelineId, target: "home", pinned: false });
    expect(off.isError).toBe(false);
    expect((await homeApps(dana)).data.apps).toEqual([]);

    const bad = await call(dana.apiKey, "context_app_pin", { nest: nestId, node: pipelineId, target: "desk" });
    expect(bad.isError).toBe(true);
  });

  it("a read-only key may list app pins but not pin", async () => {
    const ro = await jsonRequest(app, "POST", "/auth/keys", { label: "ro-app", nest_id: nestId, capability: "read" }, dana.apiKey);
    expect(ro.status).toBeLessThan(300);
    const names = (await mcp(ro.data.api_key, "tools/list")).result.tools.map((t: any) => t.name);
    expect(names).toContain("context_app_pins");
    expect(names).not.toContain("context_app_pin");
    const w = await call(ro.data.api_key, "context_app_pin", { nest: nestId, node: pipelineId, target: "home" });
    expect(w.isError).toBe(true);
  });

  it("a nest-scoped key lists only the Home apps of its own nest", async () => {
    const other = (await jsonRequest(app, "POST", "/nests", { name: "Oakridge" }, priya.apiKey)).data.nest.id as string;
    const mkIn = async (body: Record<string, unknown>) => {
      const r = await jsonRequest(app, "POST", `/nests/${other}/nodes`, body, priya.apiKey);
      expect(r.status, JSON.stringify(r.data)).toBe(201);
      return r.data.node.id as string;
    };
    const art = await mkIn({ title: "Oak app", type: "artifact", content: ART_HTML });
    const oakId = await mkIn({ title: "Oak board", type: "view", content: "Oak.", view: { blocks: [{ id: "h", html: { ref: art } }] } });
    expect((await pin(priya, leadsId, "user")).status).toBe(201);
    const oakPin = await jsonRequest(app, "POST", `/nests/${other}/pins`, { node_id: oakId, scope: "user" }, priya.apiKey);
    expect(oakPin.status).toBe(201);
    try {
      const all = await call(priya.apiKey, "context_app_pins");
      expect(all.data.home.map((a: any) => a.node_id).sort()).toEqual([leadsId, oakId].sort());

      const scoped = await jsonRequest(app, "POST", "/auth/keys", { label: "fernhill-only", nest_id: nestId, capability: "read" }, priya.apiKey);
      expect(scoped.status).toBeLessThan(300);
      const mine = await call(scoped.data.api_key, "context_app_pins");
      expect(mine.data.home.map((a: any) => a.node_id)).toEqual([leadsId]);
      expect(mine.text).not.toContain("Oak board");
    } finally {
      await unpin(priya, leadsId, "user");
      await jsonRequest(app, "DELETE", `/nests/${other}/pins?node_id=${encodeURIComponent(oakId)}&scope=user`, undefined, priya.apiKey);
    }
  });

  it("editing a view's layout flips its app flag for listing and pinning alike", async () => {
    const art = await mk({ title: "Flip app", type: "artifact", content: ART_HTML });
    const withHtml = { blocks: [{ id: "h", html: { ref: art } }] };
    const flipId = await mk({ title: "Flip board", type: "view", content: "Flip.", view: withHtml });
    const flag = async () => (await pins(priya)).data.editorial.find((x: any) => x.node_id === flipId)?.app;
    const patch = (view: unknown) => jsonRequest(app, "PATCH", `/nests/${nestId}/nodes/${flipId}`, { view }, priya.apiKey);
    expect((await pin(priya, flipId, "nest")).status).toBe(201);
    try {
      expect(await flag()).toBe(true);

      expect((await patch({ blocks: [{ callout: { text: "no app now" } }] })).status).toBeLessThan(300);
      expect(await flag()).toBe(false);
      // PO-1634: anything pins now, so a view that lost its html block pins as a plain view.
      const asView = await call(priya.apiKey, "context_app_pin", { nest: nestId, node: flipId, target: "home" });
      expect(asView.isError, asView.text).toBe(false);
      expect(asView.data.kind).toBe("view");

      expect((await patch(withHtml)).status).toBeLessThan(300);
      expect(await flag()).toBe(true);
      const ok = await call(priya.apiKey, "context_app_pin", { nest: nestId, node: flipId, target: "home" });
      expect(ok.isError, ok.text).toBe(false);
      expect(ok.data.kind).toBe("app");
    } finally {
      await unpin(priya, flipId, "nest");
      await unpin(priya, flipId, "user");
    }
  });

  it("EX-11 (hidden): someone with no access gets nothing from the nest", async () => {
    expect((await homeApps(sal)).data.apps).toEqual([]);
    const r = await call(sal.apiKey, "context_app_pin", { nest: nestId, node: pipelineId, target: "home" });
    expect(r.isError).toBe(true);
    expect(r.data.code).toBe("NOT_FOUND");
    const list = await call(sal.apiKey, "context_app_pins", { nest: nestId });
    expect(list.isError).toBe(true);
    expect(list.text).not.toContain("Pipeline board");
  });

  it("EX-6 (hidden): losing read access takes the app off Home", async () => {
    expect((await pin(vic, pipelineId, "user")).status).toBe(201);
    expect((await homeApps(vic)).data.apps.map((a: any) => a.node_id)).toEqual([pipelineId]);
    const del = await jsonRequest(app, "DELETE", `/nests/${nestId}/grants/${vicGrantId}`, undefined, priya.apiKey);
    expect(del.status).toBeLessThan(300);
    expect((await homeApps(vic)).data.apps).toEqual([]);
  });

  it("EX-10: with the doc pins switch off, Home apps 404 and the MCP tools say the feature is off", async () => {
    delete process.env.EXPERIMENTAL_DOC_PINS;
    try {
      expect((await homeApps(priya)).status).toBe(404);
      const r = await call(priya.apiKey, "context_app_pins");
      expect(r.isError).toBe(true);
      expect(r.text).toMatch(/EXPERIMENTAL_DOC_PINS/);
      const w = await call(priya.apiKey, "context_app_pin", { nest: nestId, node: pipelineId, target: "home" });
      expect(w.isError).toBe(true);
    } finally {
      process.env.EXPERIMENTAL_DOC_PINS = "true";
    }
  });
});
