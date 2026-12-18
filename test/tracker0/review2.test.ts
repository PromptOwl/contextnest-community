/**
 * Tracker 0 — review round 2 (2026-12-17). Failing tests for the reviewer's
 * findings, written from the stated behaviour:
 *
 *   R2-B3 a document with no recorded version history can still be saved with
 *         X-Base-Version (200, as before this branch); with history, a stale
 *         X-Base-Version still gets 409 with your_version, current_version and
 *         rejected_content
 *   R2-F  a bridge create that names `folder` creates the task in that folder
 *   R2-O  a rank move whose `task` is not in `order` is refused with 400 and
 *         nothing changes, through the bridge and over REST with X-CN-Via-View
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { jsonRequest } from "../helpers.js";
import {
  boot, buildNest, openApp, write, boardRanks,
  T1, T3, VIA,
  type Ctx, type Nest,
} from "./fixture.js";

let ctx: Ctx;
beforeAll(async () => {
  ctx = await boot();
}, 120_000);
afterAll(() => ctx?.env.cleanup());

const last = (b: { results: (id: string) => any[] }) => b.results("h").at(-1);

describe("R2-B3 X-Base-Version and documents with no recorded history", () => {
  async function plainNest(name: string) {
    const r = await jsonRequest(ctx.app, "POST", "/nests", { name }, ctx.u.o.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
    return r.data.nest.id as string;
  }
  const patch = (nestId: string, nodeId: string, base: string, body: unknown) =>
    ctx.app.request(`/nests/${nestId}/nodes/${nodeId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${ctx.u.o.apiKey}`, "X-Base-Version": base },
      body: JSON.stringify(body),
    });

  it("R2-B3 a document with no recorded version history (its node_versions rows deleted) is saved by PATCH with X-Base-Version: 1 → 200, as before this branch", async () => {
    const nestId = await plainNest("No history");
    const made = await jsonRequest(ctx.app, "POST", `/nests/${nestId}/nodes`, { title: "Synced", content: "from disk" }, ctx.u.o.apiKey);
    expect(made.status, JSON.stringify(made.data)).toBe(201);
    const nodeId = made.data.node.id as string;
    const { getDb } = await import("../../src/db/client.js");
    await getDb().run("DELETE FROM node_versions WHERE nest_id = ? AND node_id = ?", [nestId, nodeId]);
    const res = await patch(nestId, nodeId, "1", { content: "edited" });
    const body = await res.json();
    expect(res.status, `X-Base-Version 1: ${JSON.stringify(body)}`).toBe(200);
  });

  it("R2-B3 control: a document WITH history and a stale X-Base-Version still gets 409 with your_version, current_version and rejected_content", async () => {
    const nestId = await plainNest("With history");
    const made = await jsonRequest(ctx.app, "POST", `/nests/${nestId}/nodes`, { title: "Kept", content: "one" }, ctx.u.o.apiKey);
    const nodeId = made.data.node.id as string;
    const v2 = await patch(nestId, nodeId, "1", { content: "two" });
    expect(v2.status).toBe(200);
    const res = await patch(nestId, nodeId, "1", { content: "stale" });
    const body = await res.json();
    expect(res.status, JSON.stringify(body)).toBe(409);
    for (const k of ["your_version", "current_version", "rejected_content"]) expect(body, k).toHaveProperty(k);
  });
});

describe("R2-F bridge create with a folder", () => {
  it('R2-F editor ed: the frame posts {op:"create", set:{title:"Add SSO", body:"Okta first", tags:["tracker"], folder:"ops"}} → the POST carries folder:"ops", the result is ok, and the task is created in nodes/ops/', async () => {
    const g = await buildNest(ctx);
    const { bridge, token } = await openApp(g, ctx.u.ed);
    await bridge.post("h", write(token(), [{ op: "create", set: { title: "Add SSO", body: "Okta first", tags: ["tracker"], folder: "ops" } }]));
    expect(bridge.calls, JSON.stringify(bridge.results("h"))).toHaveLength(1);
    expect(JSON.parse(bridge.calls[0].init.body)).toMatchObject({ title: "Add SSO", content: "Okta first", type: "task", folder: "ops" });
    const res = last(bridge);
    expect(res).toMatchObject({ ok: true, status: 201 });
    expect(String(res.task).startsWith("nodes/ops/"), `task id ${res.task}`).toBe(true);
    expect((await g.rest(ctx.u.o, "GET", `/nodes/${res.task}`)).status).toBe(200);
  });
});

describe("R2-O a rank move whose task is not in order", () => {
  let fb: Nest;
  beforeAll(async () => {
    fb = await buildNest(ctx, { layout: { board: "b-1" } });
  }, 120_000);

  it('R2-O editor ed; board b-1: the frame posts {op:"move", task:T1, rank:{key:"tag:stage::todo", order:["nodes/hr/review-salaries"]}} (T1 not in order) → refused with 400, and b-1\'s ranks are unchanged', async () => {
    const before = await boardRanks(fb);
    const { bridge, token } = await openApp(fb, ctx.u.ed);
    await bridge.post("h", write(token(), [{ op: "move", task: T1, rank: { key: "tag:stage::todo", order: [T3] } }], { base_version: 4 }));
    expect(last(bridge)).toMatchObject({ ok: false, status: 400 });
    expect(await boardRanks(fb)).toEqual(before);
  });

  it('R2-O over REST: POST /nests/n1/boards/b-1/rank with X-CN-Via-View and {key:"tag:stage::todo", order:["nodes/hr/review-salaries"], task:T1, base_version:4} → 400, and b-1\'s ranks are unchanged', async () => {
    const before = await boardRanks(fb);
    const res = await ctx.app.request(`/nests/${fb.nestId}/boards/${fb.boardId}/rank`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: ctx.u.ed.cookie, "X-CN-Via-View": VIA },
      body: JSON.stringify({ key: "tag:stage::todo", order: [T3], task: T1, base_version: 4 }),
    });
    const text = await res.text();
    expect(res.status, text).toBe(400);
    expect(await boardRanks(fb)).toEqual(before);
  });
});
