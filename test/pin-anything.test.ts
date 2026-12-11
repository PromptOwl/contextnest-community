/**
 * Pin anything you open (PO-1634, One nest shape story 5; Misha D4
 * 2026-12-04: pinning covers boards and views, not only apps).
 *
 * The PO-1613 pins store (node_pins, src/nodes/doc-pins.ts) holds every kind:
 * apps, other views, tables, artifacts (dashboards and decks) and saved boards
 * are TILES; every other document is a LIST ROW. A board pin is a row whose
 * node_id is `board:<board id>`. Home reads GET /me/apps (`apps` = tiles,
 * `documents` = rows). MCP: context_app_pins / context_app_pin, every kind.
 *
 * EX-26..EX-29 from the epic `nodes/projects/epics/one-nest-shape`. Fernhill:
 * Priya owner, Dana editor (write collaborator), Vic a document grant on
 * Strategic Priorities only, Sal no access.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

type User = { apiKey: string; userId: string; email: string };

const ART_HTML = "<!doctype html><html><body><h1>Rollout</h1></body></html>";
const T_CSV = "id:key,label,amount:number\nr1,Alpha,10\nr2,Beta,20";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User;
let dana: User;
let vic: User;
let sal: User;
let nestId: string;
let boardId: string;
let privateBoardId: string;
let viewId: string;
let tableId: string;
let artifactId: string;
let docId: string;
let icpId: string;
let vicGrantId: string;

const board = (id: string) => `board:${id}`;
const pins = (u: User) => jsonRequest(app, "GET", `/nests/${nestId}/pins`, undefined, u.apiKey);
const pin = (u: User, nodeId: string, scope: "nest" | "user") =>
  jsonRequest(app, "POST", `/nests/${nestId}/pins`, { node_id: nodeId, scope }, u.apiKey);
const unpin = (u: User, nodeId: string, scope: "nest" | "user") =>
  jsonRequest(app, "DELETE", `/nests/${nestId}/pins?node_id=${encodeURIComponent(nodeId)}&scope=${scope}`, undefined, u.apiKey);
const home = (u: User) => jsonRequest(app, "GET", "/me/apps", undefined, u.apiKey);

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
  dana = await registerUser(app, "dana@fernhill.test", "Dana");
  await resetAuthRateLimit();
  vic = await registerUser(app, "vic@fernhill.test", "Vic");
  sal = await registerUser(app, "sal@fernhill.test", "Sal");
  await resetAuthRateLimit();

  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, priya.apiKey)).data.nest.id;
  const c = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: dana.email, permission: "write" }, priya.apiKey);
  expect(c.status).toBeLessThan(300);

  tableId = await mk({ title: "Renewals", type: "table", content: T_CSV });
  artifactId = await mk({ title: "Rollout plan", type: "artifact", content: ART_HTML });
  viewId = await mk({
    title: "Weekly review",
    type: "view",
    content: "A plain view.",
    view: { blocks: [{ callout: { text: "no app here" } }] },
  });
  docId = await mk({ title: "Strategic Priorities", type: "document", content: "# Priorities" });
  icpId = await mk({ title: "ICP", type: "document", content: "# ICP" });

  const b = await jsonRequest(app, "POST", `/nests/${nestId}/boards`, { name: "Pipeline board", config: { dimension: "status" } }, priya.apiKey);
  expect(b.status, JSON.stringify(b.data)).toBe(201);
  boardId = b.data.board.id;
  const pb = await jsonRequest(app, "POST", `/nests/${nestId}/boards`, { name: "Dana's scratch", private: true, config: { dimension: "status" } }, dana.apiKey);
  expect(pb.status, JSON.stringify(pb.data)).toBe(201);
  privateBoardId = pb.data.board.id;

  // Vic reads Strategic Priorities only (a document grant): no nest membership.
  const g = await jsonRequest(
    app,
    "POST",
    `/nests/${nestId}/grants`,
    { target_type: "document", target: docId, email: vic.email, role: "read" },
    priya.apiKey,
  );
  expect(g.status, JSON.stringify(g.data)).toBeLessThan(300);
  vicGrantId = g.data.grant.id;
}, 90000);

afterAll(() => {
  delete process.env.EXPERIMENTAL_DOC_PINS;
  return env.cleanup();
});

describe("PO-1634 pin anything you open", () => {
  it("EX-26: a board pinned to Home shows as a tile in Apps with the nest name", async () => {
    const r = await pin(dana, board(boardId), "user");
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect(r.data.pin).toMatchObject({ node_id: board(boardId), title: "Pipeline board", kind: "board", tile: true });
    const res = await home(dana);
    expect(res.status).toBe(200);
    expect(res.data.apps).toEqual([
      expect.objectContaining({ nest_id: nestId, nest_name: "Fernhill", node_id: board(boardId), title: "Pipeline board", kind: "board" }),
    ]);
    expect(res.data.documents).toEqual([]);
    // Nobody else's Home changes.
    expect((await home(priya)).data.apps).toEqual([]);
  });

  it("EX-26: a table and a plain view pinned to Home are tiles too, each with its kind", async () => {
    expect((await pin(dana, tableId, "user")).status).toBe(201);
    expect((await pin(dana, viewId, "user")).status).toBe(201);
    const apps = (await home(dana)).data.apps;
    expect(apps.map((a: any) => [a.node_id, a.kind])).toEqual([
      [board(boardId), "board"],
      [tableId, "table"],
      [viewId, "view"],
    ]);
  });

  it("EX-27: a non-app view and a dashboard (artifact) pinned to the nest are tiles for every member", async () => {
    expect((await pin(priya, viewId, "nest")).status).toBe(201);
    expect((await pin(priya, artifactId, "nest")).status).toBe(201);
    expect((await pin(priya, board(boardId), "nest")).status).toBe(201);
    const res = await pins(dana);
    expect(res.status).toBe(200);
    const byId = Object.fromEntries(res.data.editorial.map((p: any) => [p.node_id, p]));
    expect(byId[viewId]).toMatchObject({ kind: "view", tile: true, app: false, title: "Weekly review" });
    expect(byId[artifactId]).toMatchObject({ kind: "artifact", tile: true, title: "Rollout plan" });
    expect(byId[board(boardId)]).toMatchObject({ kind: "board", tile: true, title: "Pipeline board", type: "board" });
  });

  it("EX-28: a document pins as a list row (tile false), in the nest and on Home's Pinned", async () => {
    expect((await pin(priya, docId, "nest")).status).toBe(201);
    expect((await pin(dana, icpId, "user")).status).toBe(201);
    const res = await pins(dana);
    expect(res.data.editorial.find((p: any) => p.node_id === docId)).toMatchObject({ kind: "document", tile: false });
    expect(res.data.personal.find((p: any) => p.node_id === icpId)).toMatchObject({ kind: "document", tile: false });
    const h = (await home(dana)).data;
    expect(h.documents).toEqual([
      expect.objectContaining({ nest_id: nestId, nest_name: "Fernhill", node_id: icpId, title: "ICP", type: "document" }),
    ]);
    expect(h.apps.map((a: any) => a.node_id)).not.toContain(icpId);
  });

  it("a board pin survives the prune that runs on the next personal pin", async () => {
    // pinDocument prunes the caller's own hidden pins first; a board is not a
    // node_index row, so it must not look "gone".
    expect((await pin(dana, docId, "user")).status).toBe(201);
    expect((await home(dana)).data.apps.map((a: any) => a.node_id)).toContain(board(boardId));
    expect((await pin(priya, icpId, "nest")).status).toBe(201);
    expect((await pins(dana)).data.editorial.map((p: any) => p.node_id)).toContain(board(boardId));
    expect((await unpin(dana, docId, "user")).status).toBe(200);
    expect((await unpin(priya, icpId, "nest")).status).toBe(200);
  });

  it("access: an editor cannot pin a board for everyone; a private board is never pinned for everyone", async () => {
    expect((await pin(dana, board(boardId), "nest")).status).toBe(403);
    expect((await pin(dana, board(privateBoardId), "nest")).status).toBe(403);
    // Its creator may pin it to their own Home.
    expect((await pin(dana, board(privateBoardId), "user")).status).toBe(201);
    // Someone else cannot pin, or learn of, a private board: the same 404 as a missing one.
    const r = await pin(priya, board(privateBoardId), "user");
    expect(r.status).toBe(404);
    expect(JSON.stringify(r.data)).not.toContain("scratch");
    expect((await pin(priya, board("no-such-board"), "user")).status).toBe(404);
    expect((await unpin(dana, board(privateBoardId), "user")).status).toBe(200);
  });

  it("EX-29 (denied): a board that turns private to someone else vanishes from their Home and the nest, with no placeholder", async () => {
    // Dana's own shared board, pinned by Priya both ways; then Dana makes it private.
    const b = await jsonRequest(app, "POST", `/nests/${nestId}/boards`, { name: "Renewals board", config: { dimension: "status" } }, dana.apiKey);
    expect(b.status).toBe(201);
    const id = b.data.board.id as string;
    expect((await pin(priya, board(id), "user")).status).toBe(201);
    expect((await pin(priya, board(id), "nest")).status).toBe(201);
    expect((await home(priya)).data.apps.map((a: any) => a.node_id)).toContain(board(id));

    const p = await jsonRequest(app, "PATCH", `/nests/${nestId}/boards/${id}`, { private: true }, dana.apiKey);
    expect(p.status, JSON.stringify(p.data)).toBe(200);
    const h = await home(priya);
    expect(h.data.apps.map((a: any) => a.node_id)).not.toContain(board(id));
    expect(JSON.stringify(h.data)).not.toContain("Renewals board");
    const n = await pins(priya);
    expect(JSON.stringify(n.data)).not.toContain("Renewals board");
    expect(JSON.stringify(n.data)).not.toContain(id);
    // A private board is never a pin for everyone, not even in its creator's view.
    const nd = await pins(dana);
    expect(nd.data.editorial.map((x: any) => x.node_id)).not.toContain(board(id));
  });

  it("EX-29 (denied): losing the document grant takes the pin off Home; a non-member never sees board tiles", async () => {
    expect((await pin(vic, docId, "user")).status).toBe(201);
    // Vic is a document grantee, not a member: the nest's board tile is not his to see.
    const before = await pins(vic);
    expect(before.status).toBe(200);
    expect(before.data.editorial.map((p: any) => p.node_id)).not.toContain(board(boardId));
    expect(before.data.editorial.map((p: any) => p.node_id)).not.toContain(viewId);
    expect(JSON.stringify(before.data)).not.toContain("Pipeline board");
    expect((await pin(vic, board(boardId), "user")).status).toBe(404);
    expect((await home(vic)).data.documents.map((d: any) => d.node_id)).toEqual([docId]);

    const del = await jsonRequest(app, "DELETE", `/nests/${nestId}/grants/${vicGrantId}`, undefined, priya.apiKey);
    expect(del.status).toBeLessThan(300);
    const h = await home(vic);
    expect(h.data.apps).toEqual([]);
    expect(h.data.documents).toEqual([]);
    expect(JSON.stringify(h.data)).not.toContain("Fernhill");
  });

  it("EX-29 (denied): someone with no access gets nothing, by REST or MCP", async () => {
    const h = await home(sal);
    expect(h.data).toEqual({ apps: [], documents: [] });
    expect((await pin(sal, board(boardId), "user")).status).toBe(404);
    const r = await call(sal.apiKey, "context_app_pin", { nest: nestId, node: board(boardId), target: "home" });
    expect(r.isError).toBe(true);
    expect(r.text).not.toContain("Pipeline board");
  });

  it("a deleted board takes its pins with it", async () => {
    const b = await jsonRequest(app, "POST", `/nests/${nestId}/boards`, { name: "Doomed board", config: { dimension: "status" } }, priya.apiKey);
    const id = b.data.board.id as string;
    expect((await pin(priya, board(id), "user")).status).toBe(201);
    expect((await jsonRequest(app, "DELETE", `/nests/${nestId}/boards/${id}`, undefined, priya.apiKey)).status).toBe(200);
    expect((await home(priya)).data.apps.map((a: any) => a.node_id)).not.toContain(board(id));
  });

  it("MCP parity: an agent pins a board, a table and a document, lists them with their kind, and unpins", async () => {
    const pb = await call(priya.apiKey, "context_app_pin", { nest: "Fernhill", node: board(boardId), target: "home" });
    expect(pb.isError, pb.text).toBe(false);
    expect(pb.data).toMatchObject({ node_id: board(boardId), kind: "board", tile: true, pinned: true });
    const pt = await call(priya.apiKey, "context_app_pin", { nest: nestId, node: tableId, target: "home" });
    expect(pt.isError, pt.text).toBe(false);
    const pd = await call(priya.apiKey, "context_app_pin", { nest: nestId, node: icpId, target: "home" });
    expect(pd.isError, pd.text).toBe(false);
    expect(pd.data).toMatchObject({ kind: "document", tile: false });

    const h = await call(priya.apiKey, "context_app_pins");
    expect(h.isError).toBe(false);
    expect(h.data.home.map((a: any) => [a.node_id, a.kind])).toEqual(
      expect.arrayContaining([[board(boardId), "board"], [tableId, "table"]]),
    );
    expect(h.data.documents.map((d: any) => d.node_id)).toEqual([icpId]);
    // Same answer as the REST read the UI uses.
    const rest = (await home(priya)).data;
    expect(h.data.home.map((a: any) => a.node_id)).toEqual(rest.apps.map((a: any) => a.node_id));

    const n = await call(priya.apiKey, "context_app_pins", { nest: nestId });
    expect(n.isError).toBe(false);
    const kinds = Object.fromEntries(n.data.apps.map((a: any) => [a.node_id, a.kind]));
    expect(kinds[board(boardId)]).toBe("board");
    expect(kinds[viewId]).toBe("view");
    expect(kinds[artifactId]).toBe("artifact");
    expect(n.data.documents.map((d: any) => d.node_id)).toContain(docId);

    const off = await call(priya.apiKey, "context_app_pin", { nest: nestId, node: board(boardId), target: "home", pinned: false });
    expect(off.isError).toBe(false);
    expect((await home(priya)).data.apps.map((a: any) => a.node_id)).not.toContain(board(boardId));
  });
});
