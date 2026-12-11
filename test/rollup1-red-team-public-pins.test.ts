/**
 * Red-team probes (rollup 1, 9d2c2229): what a visibility-only (public)
 * reader learns from a nest's Stream, and pin input validation / oracles.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

type User = { apiKey: string; userId: string; email: string };
let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User; // owner
let dana: User; // editor
let sal: User; // public reader (no membership)
let atlas: string; // public, governed
let task: string;
let draftDoc: string;
let boardId: string;
let privBoard: string;
let otherBoard: string;
let otherNest: string;
const DRAFT_DUE = "2031-06-06";
const DRAFT_PRIORITY = "urgent";

const get = (p: string, u: User) => jsonRequest(app, "GET", p, undefined, u.apiKey);
const pin = (u: User, nest: string, node_id: string, scope: "user" | "nest") =>
  jsonRequest(app, "POST", `/nests/${nest}/pins`, { node_id, scope }, u.apiKey);

beforeAll(async () => {
  env = setupTestEnv();
  process.env.EXPERIMENTAL_DOC_PINS = "true";
  app = await createTestApp("key", { ownerEmail: "priya@rt.test" });
  priya = await registerUser(app, "priya@rt.test", "Priya");
  dana = await registerUser(app, "dana@rt.test", "Dana");
  await resetAuthRateLimit();
  sal = await registerUser(app, "sal@else.test", "Sal");
  atlas = (await jsonRequest(app, "POST", "/nests", { name: "Atlas" }, priya.apiKey)).data.nest.id;
  otherNest = (await jsonRequest(app, "POST", "/nests", { name: "Elsewhere" }, priya.apiKey)).data.nest.id;
  expect((await jsonRequest(app, "POST", `/nests/${atlas}/collaborators`, { email: dana.email, permission: "write" }, priya.apiKey)).status).toBeLessThan(300);
  // v1: a task, approved, due Jan 1.
  task = (await jsonRequest(app, "POST", `/nests/${atlas}/nodes`, { title: "Ship the launch", type: "task", content: "# Ship the launch\n\nSteps.", due: "2031-01-01" }, priya.apiKey)).data.node.id;
  expect((await jsonRequest(app, "PATCH", `/nests/${atlas}/settings`, { stewardship_enabled: true, allow_self_approve: true }, priya.apiKey)).status).toBe(200);
  // v2: Dana's unreviewed field-only edit (a draft a public reader must never see).
  const d = await jsonRequest(app, "PATCH", `/nests/${atlas}/nodes/${task}`, { content: "# Ship the launch\n\nSteps, revised.", due: DRAFT_DUE, priority: DRAFT_PRIORITY }, dana.apiKey);
  // v3: Priya's field-only edit, published.
  const p = await jsonRequest(app, "PATCH", `/nests/${atlas}/nodes/${task}`, { due: "2031-12-31", priority: "low" }, priya.apiKey);
  const sub = await jsonRequest(app, "POST", `/nests/${atlas}/nodes/${task}/submit-review`, {}, priya.apiKey);
  const ap = await jsonRequest(app, "POST", `/nests/${atlas}/nodes/${task}/approve`, {}, priya.apiKey);
  const vs = await get(`/nests/${atlas}/nodes/${task}/versions`, priya);

  // Variant: Dana's task is a draft (v1, never reviewed); Priya then changes only its fields (v2, published).
  const y = await jsonRequest(app, "POST", `/nests/${atlas}/nodes`, { title: "Prepare the board deck", type: "task", content: "# Prepare the board deck\n\nOutline.", due: DRAFT_DUE, priority: DRAFT_PRIORITY }, dana.apiKey);
  const yid = y.data.node.id;
  const y2 = await jsonRequest(app, "PATCH", `/nests/${atlas}/nodes/${yid}`, { due: "2031-12-31", priority: "low" }, priya.apiKey);
  const yv = await get(`/nests/${atlas}/nodes/${yid}/versions`, priya);

  // A draft document only members should know of.
  draftDoc = (await jsonRequest(app, "POST", `/nests/${atlas}/nodes`, { title: "Unannounced acquisition of Bluewater", content: "# Unannounced acquisition of Bluewater\n\nsecret" }, dana.apiKey)).data.node.id;
  await jsonRequest(app, "POST", `/nests/${atlas}/nodes/${draftDoc}/submit-review`, { note: "please" }, dana.apiKey);

  expect((await jsonRequest(app, "PATCH", `/nests/${atlas}/visibility`, { visibility: "public", acknowledge_public: true }, priya.apiKey)).status).toBe(200);

  boardId = (await jsonRequest(app, "POST", `/nests/${atlas}/boards`, { name: "Shared board", config: { dimension: "status" } }, priya.apiKey)).data.board.id;
  privBoard = (await jsonRequest(app, "POST", `/nests/${atlas}/boards`, { name: "Dana private board", private: true, config: { dimension: "status" } }, dana.apiKey)).data.board.id;
  otherBoard = (await jsonRequest(app, "POST", `/nests/${otherNest}/boards`, { name: "Elsewhere board", config: { dimension: "status" } }, priya.apiKey)).data.board.id;
}, 180_000);

afterAll(async () => {
  delete process.env.EXPERIMENTAL_DOC_PINS;
  await env.cleanup();
});

describe("RT: a public reader's nest Stream", () => {
  it("never carries a draft document's title, its requester, or the review note", async () => {
    for (const f of ["everything", "needs", "documents", "people", "agents", "outside"]) {
      const s = await get(`/nests/${atlas}/stream?filter=${f}`, sal);
      expect(s.status, JSON.stringify(s.data)).toBe(200);
      const body = JSON.stringify(s.data);
      expect(body).not.toContain("Unannounced acquisition");
      expect(body).not.toContain(dana.email);
      expect(body).not.toContain("please");
    }
  });

});

describe("RT: pins — oracles and validation", () => {
  it("someone else's private board answers like a made-up board and like a board in another nest", async () => {
    const a = await pin(priya, atlas, `board:${privBoard}`, "user");
    const b = await pin(priya, atlas, "board:does-not-exist", "user");
    const c = await pin(priya, atlas, `board:${otherBoard}`, "user");
    expect(a.status).toBe(404);
    expect(a.status).toBe(b.status);
    expect(b.status).toBe(c.status);
    expect(JSON.stringify(a.data)).toBe(JSON.stringify(b.data));
    expect(JSON.stringify(a.data)).not.toContain("Dana private board");
  });

  it("a public reader pins a shared board to Home but cannot pin anything for everyone", async () => {
    const n = await pin(sal, atlas, `board:${boardId}`, "nest");
    expect(n.status).toBe(403);
    const d = await pin(sal, atlas, draftDoc, "user");
    expect(d.status).toBe(404);
    expect(JSON.stringify(d.data)).not.toContain("Unannounced");
  });

  it("a public reader's Home pins never list the draft document even if pinned earlier as a member path", async () => {
    const h = await get("/me/apps", sal);
    expect(JSON.stringify(h.data)).not.toContain("Unannounced");
  });

  it("bad node ids are refused", async () => {
    for (const id of ["board:", "board:../x", "../../etc/passwd", "nodes/../../x", "", "   ", 5, null, ["a"]]) {
      const r = await jsonRequest(app, "POST", `/nests/${atlas}/pins`, { node_id: id, scope: "user" }, priya.apiKey);
      expect([400, 404], `${JSON.stringify(id)} → ${r.status} ${JSON.stringify(r.data)}`).toContain(r.status);
    }
  });

  it("bad scope values are refused (never silently a pin for everyone)", async () => {
    for (const scope of ["NEST", "everyone", "", null, 1, ["nest"]]) {
      const r = await jsonRequest(app, "POST", `/nests/${atlas}/pins`, { node_id: `board:${boardId}`, scope }, dana.apiKey);
      expect(r.status, `${JSON.stringify(scope)} → ${r.status} ${JSON.stringify(r.data)}`).toBeGreaterThanOrEqual(400);
    }
    const pins = await get(`/nests/${atlas}/pins`, priya);
    expect(JSON.stringify(pins.data.editorial)).not.toContain(boardId);
  });

  it("an editor can't unpin a pin for everyone", async () => {
    expect((await pin(priya, atlas, `board:${boardId}`, "nest")).status).toBeLessThan(300);
    const r = await jsonRequest(app, "DELETE", `/nests/${atlas}/pins?node_id=${encodeURIComponent(`board:${boardId}`)}&scope=nest`, undefined, dana.apiKey);
    const pins = await get(`/nests/${atlas}/pins`, priya);
    expect(JSON.stringify(pins.data.editorial)).toContain(boardId);
  });
});
