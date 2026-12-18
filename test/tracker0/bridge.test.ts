/**
 * Tracker 0 — the write bridge for task targets, run for real: the shipped
 * WRITE_BRIDGE_JS with the page's own cn-write-config, posting through a fake
 * window, and (unless a row needs canned answers) its fetch forwarded to the
 * app with the viewer's session cookie. Rows EX-23..EX-69 and EX-77..EX-80 of
 * PRD v3.1 (2026-12-17).
 *
 * Defaults (examples.md): every message is posted inside a user gesture
 * (`userActivation.isActive` true) unless the row says "no gesture"; the frame
 * token is the page's token for block `h`.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import {
  boot, buildNest, openApp, loadApp, loadPage, asSession, cannedFetch, write, update, open, headerMap,
  comments, versions, boardRanks, APP_HTML,
  T1, T2, T4, D, A, VIA, T1_BODY,
  type Ctx, type Nest,
} from "./fixture.js";

let ctx: Ctx;
let f: Nest; // n1 as described; not modified by refusal rows
let fb: Nest; // n1 with board:"b-1" on the layout; not modified

const last = (b: { results: (id: string) => any[] }, id = "h") => b.results(id).at(-1);
const json = (init: any) => JSON.parse(init.body);
const rankMove = (token: string, order: string[], key = "tag:stage::todo", task = T1, extra: Record<string, unknown> = {}) =>
  write(token, [{ op: "move", task, rank: { key, order } }], { base_version: 4, ...extra });
const stageMove = (token: string, stage: string, task = T1, extra: Record<string, unknown> = {}) =>
  write(token, [{ op: "move", task, stage }], { base_version: 4, ...extra });
const create = (token: string, set: Record<string, unknown>) => write(token, [{ op: "create", set }]);
const comment = (token: string, body: string, task = T1) => write(token, [{ op: "comment", task, body }]);

let fixtureError: unknown = null;
beforeAll(async () => {
  ctx = await boot();
  try {
    f = await buildNest(ctx);
    fb = await buildNest(ctx, { layout: { board: "b-1" } });
  } catch (e) {
    fixtureError = e; // reported by every test, not as a skip
  }
}, 180_000);
beforeEach(() => {
  if (fixtureError) throw fixtureError;
});

afterAll(() => ctx?.env.cleanup());

describe("gesture, busy, token", () => {
  it("EX-23 editor ed; no gesture since load: the frame posts a valid update of T1 with base_version:4 → {ok:false, error:\"no_gesture\"}, no fetch, T1 unchanged", async () => {
    const { bridge, token } = await openApp(f, ctx.u.ed);
    bridge.gesture.active = false;
    await bridge.post("h", update(token(), { due: "2026-12-31" }));
    expect(last(bridge)).toMatchObject({ type: "nest-write-result", ok: false, error: "no_gesture" });
    expect(bridge.calls).toHaveLength(0);
    expect((await f.node(T1)).version).toBe(4);
  });

  it('EX-24 owner o; no gesture: the frame posts nest-open for T1 on load → {ok:false, node:"nodes/tracker/fix-login", error:"no_gesture"}, no navigation', async () => {
    const { bridge, token } = await openApp(f, ctx.u.o);
    bridge.gesture.active = false;
    await bridge.post("h", open(token(), T1));
    expect(last(bridge)).toMatchObject({ type: "nest-open-result", ok: false, node: T1, error: "no_gesture" });
    expect(bridge.navigations).toEqual([]);
  });

  it('EX-25 editor ed; an update of T1 is in flight: the frame posts a second nest-write → {ok:false, error:"busy"}, no second fetch', async () => {
    const { bridge, token } = await openApp(f, ctx.u.ed, { fetch: cannedFetch([{ status: 200, body: { version: 5, state: "published" } }]) });
    const release = bridge.hold();
    bridge.postNow("h", update(token(), { due: "2026-12-31" }));
    bridge.postNow("h", update(token(), { due: "2027-01-01" }));
    expect(bridge.calls).toHaveLength(1);
    expect(last(bridge)).toMatchObject({ ok: false, error: "busy" });
    release();
    await bridge.settle();
    expect(bridge.calls).toHaveLength(1);
  });

  it('EX-61 editor ed: the frame posts an update with token:"wrong…" → {ok:false, error:"bad_token"}, no fetch', async () => {
    const { bridge } = await openApp(f, ctx.u.ed);
    await bridge.post("h", update("wrong-token-wrong-token-xx", { due: "2026-12-31" }));
    expect(last(bridge)).toMatchObject({ ok: false, error: "bad_token" });
    expect(bridge.calls).toHaveLength(0);
  });
});

describe("update", () => {
  it('EX-26 editor ed: the frame posts {block:"t", base_version:4, ops:[{op:"update", task:"nodes/tracker/fix-login", set:{due:"2026-12-31"}}]} → PATCH /nests/n1/nodes/nodes/tracker/fix-login, credentials same-origin, body {due:"2026-12-31", base_version:4, submit_review:true}; result {ok:true, op:"update", status:200, task:"nodes/tracker/fix-login", version:5, state:"published"}', async () => {
    const g = await buildNest(ctx);
    const { bridge, token } = await openApp(g, ctx.u.ed);
    await bridge.post("h", update(token(), { due: "2026-12-31" }));
    expect(bridge.calls).toHaveLength(1);
    const { url, init } = bridge.calls[0];
    expect(url).toBe(`/nests/${g.nestId}/nodes/${T1}`);
    expect(init.method).toBe("PATCH");
    expect(init.credentials).toBe("same-origin");
    expect(json(init)).toEqual({ due: "2026-12-31", base_version: 4, submit_review: true });
    expect(last(bridge)).toMatchObject({
      type: "nest-write-result",
      block: "t",
      ok: true,
      op: "update",
      status: 200,
      task: T1,
      version: 5,
      state: "published",
    });
  });

  it("EX-27 editor ed: EX-26's update succeeds → the result also carries row: T1's projected TaskRow with version:5 and due:\"2026-12-31\"", async () => {
    const g = await buildNest(ctx);
    const { bridge, token } = await openApp(g, ctx.u.ed);
    await bridge.post("h", update(token(), { due: "2026-12-31" }));
    expect(last(bridge).row).toMatchObject({ id: T1, title: "Fix login", version: 5, due: "2026-12-31" });
  });

  it("EX-28 editor ed: EX-26's update succeeds → the PATCH carried X-CN-Via-View: nodes/tracker/board-view@2;nodes/tracker/app@1;h;t, and the version:5 entry of GET /nests/n1/nodes/nodes/tracker/fix-login/versions (as ed) has client.via_view equal to that string", async () => {
    const g = await buildNest(ctx);
    const { bridge, token, page } = await openApp(g, ctx.u.ed);
    expect(page.config.frames.h.targets.t.via).toBe(VIA);
    await bridge.post("h", update(token(), { due: "2026-12-31" }));
    expect(last(bridge)).toMatchObject({ ok: true, version: 5 });
    expect(headerMap(bridge.calls[0].init.headers)["x-cn-via-view"]).toBe(VIA);
    const v5 = (await versions(g, T1, ctx.u.ed)).find((v: any) => v.version === 5);
    expect(v5, "the version:5 entry").toBeTruthy();
    expect(v5.client?.via_view).toBe(VIA);
  });

  it('EX-31 editor ed; T1 v4: the frame posts an update set:{tags:["#tracker","#stage:todo","#urgent-fix"]}, base_version:4 → ok true, and row.tags is ["#tracker","#stage:todo","#urgent-fix","#ticket:trk-1"] in stored order', async () => {
    const g = await buildNest(ctx);
    const { bridge, token } = await openApp(g, ctx.u.ed);
    await bridge.post("h", update(token(), { tags: ["#tracker", "#stage:todo", "#urgent-fix"] }));
    expect(last(bridge)).toMatchObject({ ok: true });
    expect(last(bridge).row.tags).toEqual(["#tracker", "#stage:todo", "#urgent-fix", "#ticket:trk-1"]);
  });

  it('EX-41 editor ed: the frame posts {op:"update", task:T1, set:{assignee:"ghost@else.test"}}, base_version:4 → {ok:false, status:400}, and error contains "isn\'t on this nest"', async () => {
    const { bridge, token } = await openApp(f, ctx.u.ed);
    await bridge.post("h", update(token(), { assignee: "ghost@else.test" }));
    expect(last(bridge)).toMatchObject({ ok: false, status: 400 });
    expect(last(bridge).error).toContain("isn't on this nest");
    expect((await f.node(T1)).assignee).toBe("ana@t.test");
  });

  it('EX-43 editor ed: the frame posts updates set:{parent:"nodes/ops/rotate-keys"} (T4, readable but not a row), then set:{parent:"nodes/none"}, each base_version:4 → both {ok:false, error:"not_writable"}, no fetch', async () => {
    expect((await f.rest(ctx.u.ed, "GET", `/nodes/${T4}`)).status, "T4 is readable by ed").toBe(200);
    const { bridge, token } = await openApp(f, ctx.u.ed);
    await bridge.post("h", update(token(), { parent: T4 }));
    await bridge.post("h", update(token(), { parent: "nodes/none" }));
    expect(bridge.results("h").map((r) => [r.ok, r.error])).toEqual([
      [false, "not_writable"],
      [false, "not_writable"],
    ]);
    expect(bridge.calls).toHaveLength(0);
  });

  it('EX-45 editor ed: the frame posts {op:"update", task:T1, set:{due:"2026-12-31"}} with no base_version → {ok:false, error:"bad_request"}, no fetch', async () => {
    const { bridge, token } = await openApp(f, ctx.u.ed);
    await bridge.post("h", write(token(), [{ op: "update", task: T1, set: { due: "2026-12-31" } }]));
    expect(last(bridge)).toMatchObject({ ok: false, error: "bad_request" });
    expect(bridge.calls).toHaveLength(0);
  });

  it('EX-46 editor ed; T1 head 5: the frame posts an update with base_version:4 → {ok:false, status:409, error:"Version conflict", current_version:5}, and T1 stays at v5', async () => {
    const g = await buildNest(ctx);
    const { bridge, token } = await openApp(g, ctx.u.ed);
    const other = await g.rest(ctx.u.o, "PATCH", `/nodes/${T1}`, { priority: "medium" });
    expect(other.status).toBe(200);
    expect((await g.node(T1)).version).toBe(5);
    await bridge.post("h", update(token(), { due: "2026-12-31" }));
    expect(last(bridge)).toMatchObject({ ok: false, status: 409, error: "Version conflict", current_version: 5 });
    const now = await g.node(T1);
    expect(now.version).toBe(5);
    expect(now.due).toBe("2026-12-20");
  });

  it('EX-48 editor ed; the binding has no body field: the frame posts an update set:{body:"x"}, base_version:4 → {ok:false, error:"bad_request"}, no fetch, and T1\'s body is still 400 code points', async () => {
    const { bridge, token, page } = await openApp(f, ctx.u.ed);
    expect(page.config.frames.h.targets.t.body_editable).toBe(false);
    await bridge.post("h", update(token(), { body: "x" }));
    expect(last(bridge)).toMatchObject({ ok: false, error: "bad_request" });
    expect(bridge.calls).toHaveLength(0);
    const node = await f.node(T1);
    expect(String(node.content ?? node.body).trim()).toBe(T1_BODY);
  });

  it('EX-49 editor ed; the binding fields include body: the frame posts an update set:{body:"New text"}, base_version:4 → the PATCH body has content:"New text", and row.body is "New text"', async () => {
    const g = await buildNest(ctx, { layout: { fields: ["title", "body"] } });
    const { bridge, token } = await openApp(g, ctx.u.ed);
    await bridge.post("h", update(token(), { body: "New text" }));
    expect(json(bridge.calls[0].init)).toMatchObject({ content: "New text", base_version: 4 });
    expect(json(bridge.calls[0].init)).not.toHaveProperty("body");
    expect(last(bridge)).toMatchObject({ ok: true });
    expect(last(bridge).row.body).toBe("New text");
  });

  it("EX-53 editor ed: the frame posts updates with task:\"length\", task:\"0\" and task:\"__proto__\" (each base_version:1) → each {ok:false, error:\"not_writable\"}, no fetch", async () => {
    const { bridge, token } = await openApp(f, ctx.u.ed);
    for (const task of ["length", "0", "__proto__"]) {
      await bridge.post("h", update(token(), { due: "2026-12-31" }, { base_version: 1 }, task));
    }
    expect(bridge.results("h").map((r) => r.error)).toEqual(["not_writable", "not_writable", "not_writable"]);
    expect(bridge.calls).toHaveLength(0);
  });

  it('EX-54 editor ed: the frame posts an update of task:"nodes/strategy/plan", which is not in ids → {ok:false, error:"not_writable"}, no fetch', async () => {
    const { bridge, token, page } = await openApp(f, ctx.u.ed);
    expect(page.config.frames.h.targets.t.ids).not.toContain("nodes/strategy/plan");
    await bridge.post("h", update(token(), { due: "2026-12-31" }, {}, "nodes/strategy/plan"));
    expect(last(bridge)).toMatchObject({ ok: false, error: "not_writable" });
    expect(bridge.calls).toHaveLength(0);
  });

  it('EX-55 editor ed: the frame posts an update with extra keys url:"https://evil.test", method:"DELETE", headers:{X:1} and set.type:"document", set.prime:false → the fetch goes to EX-26\'s URL and method with only the bridge\'s headers, and the body has no type or prime key', async () => {
    const { bridge, token } = await openApp(f, ctx.u.ed, { fetch: cannedFetch() });
    await bridge.post(
      "h",
      update(token(), { due: "2026-12-31", type: "document", prime: false }, { url: "https://evil.test", method: "DELETE", headers: { X: 1 } }),
    );
    expect(bridge.calls).toHaveLength(1);
    const { url, init } = bridge.calls[0];
    expect(url).toBe(`/nests/${f.nestId}/nodes/${T1}`);
    expect(init.method).toBe("PATCH");
    expect(headerMap(init.headers)).toEqual({ "content-type": "application/json", "x-cn-via-view": VIA });
    const body = json(init);
    expect(body).not.toHaveProperty("type");
    expect(body).not.toHaveProperty("prime");
    expect(body).toMatchObject({ due: "2026-12-31", base_version: 4 });
  });

  it('EX-56 editor ed: the frame posts {op:"delete", task:T1} → {ok:false, error:"bad_request"}, no fetch', async () => {
    const { bridge, token } = await openApp(f, ctx.u.ed);
    await bridge.post("h", write(token(), [{ op: "delete", task: T1 }], { base_version: 4 }));
    expect(last(bridge)).toMatchObject({ ok: false, error: "bad_request" });
    expect(bridge.calls).toHaveLength(0);
  });

  it('EX-57 editor ed: the frame posts ops with 2 task ops → {ok:false, error:"too_many_ops"}, no fetch', async () => {
    const { bridge, token } = await openApp(f, ctx.u.ed);
    await bridge.post(
      "h",
      write(token(), [{ op: "update", task: T1, set: { due: "2026-12-31" } }, { op: "comment", task: T1, body: "x" }], { base_version: 4 }),
    );
    expect(last(bridge)).toMatchObject({ ok: false, error: "too_many_ops" });
    expect(bridge.calls).toHaveLength(0);
  });
});

describe("create", () => {
  it('EX-29 editor ed: the frame posts {op:"create", set:{title:"Add SSO", body:"Okta first", tags:["tracker"], priority:"urgent"}} → POST /nests/n1/nodes with {title:"Add SSO", content:"Okta first", type:"task", tags:["tracker"], priority:"urgent"}; result {ok:true, status:201, state:"published", task:<returned id>}, row.tags holds "#tracker"; a later update naming the returned id is sent, not refused', async () => {
    const g = await buildNest(ctx);
    const { bridge, token } = await openApp(g, ctx.u.ed);
    await bridge.post("h", create(token(), { title: "Add SSO", body: "Okta first", tags: ["tracker"], priority: "urgent" }));
    expect(bridge.calls).toHaveLength(1);
    expect(bridge.calls[0].url).toBe(`/nests/${g.nestId}/nodes`);
    expect(bridge.calls[0].init.method).toBe("POST");
    expect(json(bridge.calls[0].init)).toEqual({ title: "Add SSO", content: "Okta first", type: "task", tags: ["tracker"], priority: "urgent" });
    const res = last(bridge);
    expect(res).toMatchObject({ ok: true, status: 201, state: "published" });
    expect(typeof res.task).toBe("string");
    expect(res.row.tags).toContain("#tracker");
    await bridge.post("h", update(token(), { due: "2027-01-05" }, { base_version: res.version }, res.task));
    expect(bridge.calls).toHaveLength(2);
    expect(bridge.calls[1].url).toBe(`/nests/${g.nestId}/nodes/${res.task}`);
    expect(last(bridge).error).not.toBe("not_writable");
  });

  it('EX-30 editor ed: the frame posts a create with set.tags:["#tracker","#ticket:trk-9"] → {ok:false, error:"bad_request"}, no fetch', async () => {
    const { bridge, token } = await openApp(f, ctx.u.ed);
    await bridge.post("h", create(token(), { title: "Sneaky", body: "x", tags: ["#tracker", "#ticket:trk-9"] }));
    expect(last(bridge)).toMatchObject({ ok: false, error: "bad_request" });
    expect(bridge.calls).toHaveLength(0);
  });

  it('EX-32 editor ed: the frame posts a create with set:{title:"Empty"} and no body → the server answers 400, and the result is {ok:false, status:400, error:"title and content are required"}', async () => {
    const { bridge, token } = await openApp(f, ctx.u.ed);
    await bridge.post("h", create(token(), { title: "Empty" }));
    expect(bridge.calls).toHaveLength(1);
    expect(last(bridge)).toMatchObject({ ok: false, status: 400, error: "title and content are required" });
  });
});

describe("move", () => {
  it('EX-33 editor ed; T1 v4: the frame posts {op:"move", task:T1, stage:"doing"}, base_version:4 → the PATCH body is {stage:"doing", base_version:4, submit_review:true}; row has stage:"doing" and tags ["#tracker","#stage:doing","#ticket:trk-1"]', async () => {
    const g = await buildNest(ctx);
    const { bridge, token } = await openApp(g, ctx.u.ed);
    await bridge.post("h", stageMove(token(), "doing"));
    expect(bridge.calls[0].init.method).toBe("PATCH");
    expect(bridge.calls[0].url).toBe(`/nests/${g.nestId}/nodes/${T1}`);
    expect(json(bridge.calls[0].init)).toEqual({ stage: "doing", base_version: 4, submit_review: true });
    expect(last(bridge)).toMatchObject({ ok: true });
    expect(last(bridge).row).toMatchObject({ stage: "doing", tags: ["#tracker", "#stage:doing", "#ticket:trk-1"] });
  });

  it('EX-34 editor ed; the layout has board:"b-1"; T1 v4: the frame posts {op:"move", task:T1, rank:{key:"tag:stage::todo", order:["nodes/tracker/fix-login","nodes/tracker/write-docs"]}}, base_version:4 → the bridge sends POST /nests/n1/boards/b-1/rank with {key:"tag:stage::todo", order:["nodes/tracker/fix-login","nodes/tracker/write-docs"], task:"nodes/tracker/fix-login", base_version:4}; the result has ok true, status 200 and row.rank:0', async () => {
    const g = await buildNest(ctx, { layout: { board: "b-1" } });
    const { bridge, token } = await openApp(g, ctx.u.ed);
    await bridge.post("h", rankMove(token(), [T1, T2]));
    expect(bridge.calls).toHaveLength(1);
    expect(bridge.calls[0].url).toBe(`/nests/${g.nestId}/boards/${g.boardId}/rank`);
    expect(bridge.calls[0].init.method).toBe("POST");
    expect(json(bridge.calls[0].init)).toEqual({ key: "tag:stage::todo", order: [T1, T2], task: T1, base_version: 4 });
    expect(headerMap(bridge.calls[0].init.headers)).toEqual({ "content-type": "application/json", "x-cn-via-view": VIA });
    expect(last(bridge)).toMatchObject({ ok: true, status: 200 });
    expect(last(bridge).row.rank).toBe(0);
  });

  it('EX-35 editor ed; the layout has no board: the frame posts a rank move with base_version:4 → {ok:false, error:"no_board"}, no fetch', async () => {
    const { bridge, token } = await openApp(f, ctx.u.ed);
    await bridge.post("h", rankMove(token(), [T1]));
    expect(last(bridge)).toMatchObject({ ok: false, error: "no_board" });
    expect(bridge.calls).toHaveLength(0);
  });

  it('EX-36 editor ed; board b-1: the frame posts a rank move for T1 with order:["nodes/tracker/fix-login","nodes/ops/rotate-keys"] (T4 is readable but is not a row) → {ok:false, error:"not_writable"}, no fetch', async () => {
    expect((await fb.rest(ctx.u.ed, "GET", `/nodes/${T4}`)).status, "T4 is readable by ed").toBe(200);
    const { bridge, token } = await openApp(fb, ctx.u.ed);
    await bridge.post("h", rankMove(token(), [T1, T4]));
    expect(last(bridge)).toMatchObject({ ok: false, error: "not_writable" });
    expect(bridge.calls).toHaveLength(0);
  });

  it("EX-37 editor ed; b-1 ranks tag:stage::todo = [T4, T1]; created task X is in ids: the frame posts a rank move order:[T1, X] → the stored order becomes [T4, T1, X]; T4, which the view never showed, keeps its place", async () => {
    const g = await buildNest(ctx, { layout: { board: "b-1" }, rankTodo: [T4, T1] });
    const { bridge, token } = await openApp(g, ctx.u.ed);
    await bridge.post("h", create(token(), { title: "Add SSO", body: "Okta first", tags: ["tracker"] }));
    const X = last(bridge).task as string;
    expect(last(bridge)).toMatchObject({ ok: true });
    await bridge.post("h", rankMove(token(), [T1, X]));
    expect(last(bridge)).toMatchObject({ ok: true });
    expect((await boardRanks(g))["tag:stage::todo"]).toEqual([T4, T1, X]);
  });

  it('EX-38 editor ed; board b-1: the frame posts a rank move for T1 with key:"tag:stage::done" → {ok:false, error:"not_writable"}, no fetch', async () => {
    const { bridge, token } = await openApp(fb, ctx.u.ed);
    await bridge.post("h", rankMove(token(), [T1], "tag:stage::done"));
    expect(last(bridge)).toMatchObject({ ok: false, error: "not_writable" });
    expect(bridge.calls).toHaveLength(0);
  });

  it('EX-39 editor ed: the frame posts a move carrying both stage and rank → {ok:false, error:"bad_request"}, no fetch', async () => {
    const { bridge, token } = await openApp(fb, ctx.u.ed);
    await bridge.post("h", write(token(), [{ op: "move", task: T1, stage: "doing", rank: { key: "tag:stage::todo", order: [T1] } }], { base_version: 4 }));
    expect(last(bridge)).toMatchObject({ ok: false, error: "bad_request" });
    expect(bridge.calls).toHaveLength(0);
  });

  it('EX-40 editor ed; board b-1; T1 v4 in todo: inside one gesture the frame posts {op:"move", task:T1, stage:"doing"} with base_version:4, then, after that result, {op:"move", task:T1, rank:{key:"tag:stage::doing", order:["nodes/tracker/fix-login"]}} with base_version:4 → the first result is ok with row.stage:"doing", row.version:5 and row.rank_key:"tag:stage::doing"; the bridge took the new key from that row, so the second message is sent; the server answers 409, and the result is {ok:false, status:409, current_version:5}; T1 stays in "doing" at v5, with no rollback', async () => {
    const g = await buildNest(ctx, { layout: { board: "b-1" } });
    const { bridge, token } = await openApp(g, ctx.u.ed);
    await bridge.post("h", stageMove(token(), "doing"));
    const first = last(bridge);
    expect(first).toMatchObject({ ok: true });
    expect(first.row).toMatchObject({ stage: "doing", version: 5, rank_key: "tag:stage::doing" });
    await bridge.post("h", rankMove(token(), [T1], "tag:stage::doing"));
    expect(bridge.calls, "the second message is sent").toHaveLength(2);
    expect(bridge.calls[1].url).toBe(`/nests/${g.nestId}/boards/${g.boardId}/rank`);
    const second = last(bridge);
    expect(second).toMatchObject({ ok: false, status: 409, current_version: 5 });
    const now = await g.node(T1);
    expect(now.tags).toContain("#stage:doing");
    expect(now.version).toBe(5);
  });
});

describe("comment", () => {
  it('EX-42 editor ed: the frame posts {op:"comment", task:T1, body:"Repro on iOS 18"} → the bridge sends POST /nests/n1/nodes/nodes/tracker/fix-login/annotations with {body:"Repro on iOS 18"}; the result is {ok:true, status:201, comment_id:<id>}, and GET …/fix-login/annotations has the comment in threads[].comments[], whose opening message carries client.via_view equal to the via header (TD-6, W-B2)', async () => {
    const { bridge, token } = await openApp(f, ctx.u.ed);
    await bridge.post("h", comment(token(), "Repro on iOS 18"));
    expect(bridge.calls).toHaveLength(1);
    expect(bridge.calls[0].url).toBe(`/nests/${f.nestId}/nodes/${T1}/annotations`);
    expect(bridge.calls[0].init.method).toBe("POST");
    expect(json(bridge.calls[0].init)).toEqual({ body: "Repro on iOS 18" });
    const res = last(bridge);
    expect(res).toMatchObject({ ok: true, status: 201 });
    expect(typeof res.comment_id).toBe("string");
    const list = await f.rest(ctx.u.o, "GET", `/nodes/${T1}/annotations`);
    expect(list.status, JSON.stringify(list.data)).toBe(200);
    const thread = (list.data.threads ?? []).find((t: any) => (t.comments ?? []).some((c: any) => c.id === res.comment_id));
    expect(thread, `a thread holding comment ${res.comment_id}: ${JSON.stringify(list.data)}`).toBeTruthy();
    const opening = thread.comments[0];
    expect(opening.id).toBe(res.comment_id);
    expect(opening.body).toBe("Repro on iOS 18");
    expect(opening.client?.via_view, JSON.stringify(thread)).toBe(VIA);
  });
});

describe("review rules", () => {
  it('EX-50 editor ed; T1 prime; ad saved a draft of T1 (head v5) and sent it to review with POST /nests/n1/nodes/nodes/tracker/fix-login/submit-review: the frame posts an update set:{priority:"low"}, base_version:5 → {ok:false, status:423}; T1\'s head stays v5, and ad\'s review stays open; with base_version:4 the answer would be 409, because the version is checked before the review lock', async () => {
    const g = await buildNest(ctx, { t1Prime: "flag" });
    // answers Q5: as ad, PATCH T1 {priority:"medium"} (prime, so a draft at v5), then submit-review {note:"x"}.
    const draft = await g.rest(ctx.u.ad, "PATCH", `/nodes/${T1}`, { priority: "medium" });
    expect(draft.status, JSON.stringify(draft.data)).toBe(200);
    expect((await g.node(T1, ctx.u.ad)).version, "ad's draft is head v5").toBe(5);
    const opened = await g.rest(ctx.u.ad, "POST", `/nodes/${T1}/submit-review`, { note: "x" });
    expect(opened.status, JSON.stringify(opened.data)).toBeLessThan(300);
    const { bridge, token } = await openApp(g, ctx.u.ed);
    await bridge.post("h", update(token(), { priority: "low" }, { base_version: 5 }));
    expect(last(bridge)).toMatchObject({ ok: false, status: 423 });
    expect((await g.node(T1, ctx.u.ad)).version).toBe(5);
    await bridge.post("h", update(token(), { priority: "low" }, { base_version: 4 }));
    expect(last(bridge)).toMatchObject({ ok: false, status: 409 });
    const after = await g.node(T1, ctx.u.ad);
    expect(after.version).toBe(5);
    expect(after.priority).toBe("medium");
    // R2-2: the head staying v5 (ad's draft, priority "medium") and base_version:4 giving 409 are the
    // observable stand-in for "ad's review stays open".
  });

  it('EX-51 editor ed; T1 prime by tag #prime; T1 v4: the frame posts an update set:{tags:["#tracker","#stage:todo"]} (removing #prime), base_version:4 → {ok:true, state:"draft", review_id:<id>}; or still sees approved T1 v4 with #prime', async () => {
    const g = await buildNest(ctx, { t1Prime: "tag", visibility: "org" });
    const { bridge, token } = await openApp(g, ctx.u.ed);
    await bridge.post("h", update(token(), { tags: ["#tracker", "#stage:todo"] }));
    const res = last(bridge);
    expect(res).toMatchObject({ ok: true, state: "draft" });
    expect(typeof res.review_id).toBe("string");
    const { frame } = await loadApp(g, asSession(ctx.u.or));
    const r = frame.data.t.rows.find((x: any) => x.id === T1);
    expect(r.version).toBe(4);
    expect(r.tags).toContain("#prime");
  });

  it('EX-52 editor ed; T1 prime by metadata flag; no open review: the frame posts an update set:{priority:"low"}, base_version:4 → {ok:true, state:"draft", version:5, review_id:<id>}; or sees priority high, and ed\'s row has status:"pending_review"', async () => {
    const g = await buildNest(ctx, { t1Prime: "flag", visibility: "org" });
    const { bridge, token } = await openApp(g, ctx.u.ed);
    await bridge.post("h", update(token(), { priority: "low" }));
    const res = last(bridge);
    expect(res).toMatchObject({ ok: true, state: "draft", version: 5 });
    expect(typeof res.review_id).toBe("string");
    expect(res.row.status).toBe("pending_review");
    const { frame } = await loadApp(g, asSession(ctx.u.or));
    expect(frame.data.t.rows.find((x: any) => x.id === T1).priority).toBe("high");
  });
});

describe("budgets", () => {
  it('EX-58 editor ed; 20 requests sent in the last 60 s, one of which got 403: the frame posts a 21st → {ok:false, error:"rate_limited"}, no fetch', async () => {
    const answers = Array.from({ length: 20 }, (_, i) =>
      i === 7 ? { status: 403, body: { error: "view_write_refused", reason: "kill_switch" } } : { status: 200, body: { version: 5 + i, state: "published" } },
    );
    const { bridge, token } = await openApp(f, ctx.u.ed, { fetch: cannedFetch(answers) });
    for (let i = 0; i < 20; i++) {
      await bridge.post("h", comment(token(), `note ${i}`));
      bridge.now.t += 1000;
    }
    expect(bridge.calls).toHaveLength(20);
    await bridge.post("h", comment(token(), "the 21st"));
    expect(last(bridge)).toMatchObject({ ok: false, error: "rate_limited" });
    expect(bridge.calls).toHaveLength(20);
  });

  it('EX-59 editor ed; V has html blocks h1 and h2, both write_to:["t"]; h1 sent 20 requests in 60 s: h2 posts a write → {ok:false, error:"rate_limited"}, no fetch', async () => {
    const g = await buildNest(ctx, { twoWriters: true });
    const page = await loadPage(g, asSession(ctx.u.ed), undefined, "");
    expect(page.config, "the full page carries cn-write-config").not.toBeNull();
    expect(Object.keys(page.config.frames).sort()).toEqual(["h1", "h2"]);
    const { loadBridge } = await import("./fixture.js");
    const bridge = await loadBridge(page.config, cannedFetch(), ["h1", "h2"]);
    for (let i = 0; i < 20; i++) {
      await bridge.post("h1", comment(page.config.frames.h1.token, `note ${i}`));
      bridge.now.t += 1000;
    }
    expect(bridge.calls).toHaveLength(20);
    await bridge.post("h2", comment(page.config.frames.h2.token, "from h2"));
    expect(last(bridge, "h2")).toMatchObject({ ok: false, error: "rate_limited" });
    expect(bridge.calls).toHaveLength(20);
  });
});

describe("trust re-checked per request", () => {
  it('EX-62 editor ed, page open on A v1; then a new version of A is approved (A v2): the frame posts an update of T1, base_version:4 → {ok:false, status:403, error:"view_write_refused", reason:"artifact_changed"}, and T1 is unchanged', async () => {
    const g = await buildNest(ctx);
    const { bridge, token, page } = await openApp(g, ctx.u.ed);
    expect(page.config.frames.h.targets.t.via).toBe(VIA);
    // answers Q6: o PATCHes A's content, and the draft is approved the way the fixture approves T1's prime draft.
    // TD-2: allow_self_approve may auto-publish the edit, so no version number is hard-coded.
    const before = await g.rest(ctx.u.o, "GET", `/nodes/${A}/versions`);
    const approvedBefore = before.data?.approvedVersion;
    expect(typeof approvedBefore, JSON.stringify(before.data)).toBe("number");
    const edit = await g.rest(ctx.u.o, "PATCH", `/nodes/${A}`, { content: APP_HTML.replace("<pre id=\"result\"></pre>", "<pre id=\"result\"></pre><p>v2</p>") });
    expect(edit.status, JSON.stringify(edit.data)).toBe(200);
    const draftVersion = edit.data.version ?? edit.data.node?.version;
    expect(draftVersion, "the draft version").toBeGreaterThan(1);
    await g.rest(ctx.u.o, "POST", `/nodes/${A}/submit-review`, {});
    const ok = await g.rest(ctx.u.o, "POST", `/nodes/${A}/approve`, { baseVersion: draftVersion, note: "ok" });
    expect(ok.status, JSON.stringify(ok.data)).toBeLessThan(300);
    // R2-5: GET …/app/versions has a top-level approvedVersion; after the approval it moved past the
    // version the page was opened on and is A's current version.
    const av = await g.rest(ctx.u.o, "GET", `/nodes/${A}/versions`);
    expect(av.data?.approvedVersion, JSON.stringify(av.data)).toBeGreaterThan(approvedBefore);
    expect(av.data?.approvedVersion, JSON.stringify(av.data)).toBe(av.data?.currentVersion);
    await bridge.post("h", update(token(), { due: "2026-12-31" }));
    expect(last(bridge)).toMatchObject({ ok: false, status: 403, error: "view_write_refused", reason: "artifact_changed" });
    const now = await g.node(T1);
    expect(now.version).toBe(4);
    expect(now.due).toBe("2026-12-20");
  });

  it('EX-63 editor ed, page open; CN_VIEW_WRITES is then set off: the frame posts an update of T1, base_version:4 → {ok:false, status:403, error:"view_write_refused", reason:"kill_switch"}, and T1 is unchanged', async () => {
    const { bridge, token } = await openApp(f, ctx.u.ed);
    process.env.CN_VIEW_WRITES = "off";
    try {
      await bridge.post("h", update(token(), { due: "2026-12-31" }));
    } finally {
      delete process.env.CN_VIEW_WRITES;
    }
    expect(last(bridge)).toMatchObject({ ok: false, status: 403, error: "view_write_refused", reason: "kill_switch" });
    expect((await f.node(T1)).version).toBe(4);
  });
});

describe("reader and removed member", () => {
  it('EX-64 reader rd: the frame posts an update of T1, base_version:4 → {ok:false, status:403}, error begins "You don\'t have edit access here.", and T1 is unchanged', async () => {
    const { bridge, token } = await openApp(f, ctx.u.rd);
    await bridge.post("h", update(token(), { due: "2026-12-31" }));
    expect(last(bridge)).toMatchObject({ ok: false, status: 403 });
    expect(String(last(bridge).error).startsWith("You don't have edit access here.")).toBe(true);
    expect((await f.node(T1)).version).toBe(4);
  });

  it("EX-65 reader rd: the frame posts a create → {ok:false, status:403}, and no task is created", async () => {
    const { bridge, token } = await openApp(f, ctx.u.rd);
    await bridge.post("h", create(token(), { title: "Reader task", body: "nope", tags: ["tracker"] }));
    expect(bridge.calls).toHaveLength(1);
    expect(last(bridge)).toMatchObject({ ok: false, status: 403 });
    expect((await f.rest(ctx.u.o, "GET", "/nodes/nodes/reader-task")).status).toBe(404);
  });

  it("EX-66 reader rd; board b-1: the frame posts move {stage}, then move {rank} → both {ok:false, status:403}", async () => {
    const { bridge, token } = await openApp(fb, ctx.u.rd);
    await bridge.post("h", stageMove(token(), "doing"));
    await bridge.post("h", rankMove(token(), [T1]));
    expect(bridge.calls).toHaveLength(2);
    expect(bridge.results("h").map((r) => [r.ok, r.status])).toEqual([
      [false, 403],
      [false, 403],
    ]);
    expect((await fb.node(T1)).tags).toContain("#stage:todo");
  });

  it('EX-67 reader rd: the frame posts an update set:{assignee:"rd@t.test"}, base_version:4 → {ok:false, status:403}, and T1\'s assignee is still ana@t.test', async () => {
    const { bridge, token } = await openApp(f, ctx.u.rd);
    await bridge.post("h", update(token(), { assignee: "rd@t.test" }));
    expect(last(bridge)).toMatchObject({ ok: false, status: 403 });
    expect((await f.node(T1)).assignee).toBe("ana@t.test");
  });

  it("EX-68 reader rd: the frame posts a comment on T1 → {ok:true, status:201, comment_id:<id>}", async () => {
    const { bridge, token } = await openApp(f, ctx.u.rd);
    await bridge.post("h", comment(token(), "Seen it too"));
    expect(last(bridge)).toMatchObject({ ok: true, status: 201 });
    expect(typeof last(bridge).comment_id).toBe("string");
  });

  it("EX-69 rm had the app open, then was removed from n1: the frame posts an update of T1, base_version:4 → {ok:false, status:404}; a reload of the view page answers 404, and GET /nests/n1/nodes/nodes/tracker/fix-login with rm's session answers 404", async () => {
    const g = await buildNest(ctx, { withRm: true });
    const { bridge, token } = await openApp(g, ctx.u.rm);
    const del = await g.rest(ctx.u.o, "DELETE", `/collaborators/${g.collab[ctx.u.rm.email]}`);
    expect(del.status).toBeLessThan(300);
    await bridge.post("h", update(token(), { due: "2026-12-31" }));
    expect(last(bridge)).toMatchObject({ ok: false, status: 404 });
    expect((await loadPage(g, asSession(ctx.u.rm))).status).toBe(404);
    const res = await ctx.app.request(`/nests/${g.nestId}/nodes/${T1}`, { headers: { Cookie: ctx.u.rm.cookie } });
    expect(res.status).toBe(404);
    expect((await g.node(T1)).version).toBe(4);
  });
});

describe("nest-open", () => {
  it('EX-77 bridge: editor ed; a click in the frame posts {type:"nest-open", token, node:"nodes/tracker/fix-login"} → {type:"nest-open-result", ok:true, node:"nodes/tracker/fix-login"}, and the top window goes to /nest/n1?doc=nodes%2Ftracker%2Ffix-login', async () => {
    const { bridge, token, page } = await openApp(f, ctx.u.ed);
    expect(page.config.frames.h.open).toMatchObject({ base: `/nest/${f.nestId}?doc=` });
    expect(page.config.frames.h.open.ids).toContain(T1);
    await bridge.post("h", open(token(), T1));
    expect(last(bridge)).toMatchObject({ type: "nest-open-result", ok: true, node: T1 });
    expect(bridge.navigations).toHaveLength(1);
    expect(bridge.navigations[0]).toContain(`/nest/${f.nestId}?doc=nodes%2Ftracker%2Ffix-login`);
    expect(bridge.navigations[0].startsWith("replace:")).toBe(false);
  });

  it('EX-78 reader rd: the frame posts nest-open node:"nodes/tracker/ghost" (no such document) → {ok:false, node:"nodes/tracker/ghost", error:"not_openable"}, no navigation; the same answer EX-79 gives for a readable document', async () => {
    const ghost = "nodes/tracker/ghost";
    expect((await f.rest(ctx.u.o, "GET", `/nodes/${ghost}`)).status, "no such document").toBe(404);
    const { bridge, token } = await openApp(f, ctx.u.rd);
    await bridge.post("h", open(token(), ghost));
    await bridge.post("h", open(token(), D));
    const [g1, d1] = bridge.results("h");
    expect(g1).toMatchObject({ type: "nest-open-result", ok: false, node: ghost, error: "not_openable" });
    const strip = (r: any) => ({ ...r, node: undefined });
    expect(strip(g1), "same answer as for a readable non-row (EX-79)").toEqual(strip(d1));
    expect(bridge.navigations).toEqual([]);
  });

  it('EX-79 editor ed; doc D is readable but is not a row: the frame posts nest-open node:"nodes/tracker/notes" → {ok:false, node:"nodes/tracker/notes", error:"not_openable"}, no navigation', async () => {
    expect((await f.rest(ctx.u.ed, "GET", `/nodes/${D}`)).status).toBe(200);
    const { bridge, token } = await openApp(f, ctx.u.ed);
    await bridge.post("h", open(token(), D));
    expect(last(bridge)).toMatchObject({ type: "nest-open-result", ok: false, node: D, error: "not_openable" });
    expect(bridge.navigations).toEqual([]);
  });

  it('EX-80 editor ed: the frame posts nest-open node:"https://evil.test/x" → {ok:false, node:"https://evil.test/x", error:"not_openable"}, no navigation', async () => {
    const { bridge, token } = await openApp(f, ctx.u.ed);
    await bridge.post("h", open(token(), "https://evil.test/x"));
    expect(last(bridge)).toMatchObject({ type: "nest-open-result", ok: false, node: "https://evil.test/x", error: "not_openable" });
    expect(bridge.navigations).toEqual([]);
  });
});

// APP_HTML is the artifact every frame serves; imported so a change to it shows up in this suite's diff.
void APP_HTML;
