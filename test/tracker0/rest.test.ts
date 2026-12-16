/**
 * Tracker 0 — the REST routes the bridge calls, hit directly (EX-44, EX-47,
 * EX-60, EX-72), and the access-table cells whose example covers only part of
 * the row (AT-*, listed in missing-examples.md).
 *
 * The bridge sends the viewer's cookie, `Content-Type: application/json` and
 * `X-CN-Via-View: <via>`; so do these requests where the row says "via the
 * view".
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import {
  boot, buildNest, readOnlyKey, expectHidden, comments,
  T1, T3, VIA,
  type Ctx, type Nest, type User,
} from "./fixture.js";

let ctx: Ctx;
let f: Nest;

type Who = { cookie?: string; key?: string } | null;
async function call(g: Nest, who: Who, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const h: Record<string, string> = { "Content-Type": "application/json", ...headers };
  if (who?.cookie) h.Cookie = who.cookie;
  if (who?.key) h.Authorization = `Bearer ${who.key}`;
  const res = await ctx.app.request(`/nests/${g.nestId}${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let data: any = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data };
}
const viaView = { "X-CN-Via-View": VIA };
const session = (u: User): Who => ({ cookie: u.cookie });

let fixtureError: unknown = null;
beforeAll(async () => {
  ctx = await boot();
  try {
    f = await buildNest(ctx);
  } catch (e) {
    fixtureError = e; // reported by every test, not as a skip
  }
}, 120_000);
beforeEach(() => {
  if (fixtureError) throw fixtureError;
});

afterAll(() => ctx?.env.cleanup());

describe("REST rules any caller meets", () => {
  it('EX-44 editor ed via REST without the header: PATCH T1 with {parent:"nodes/hr/review-salaries"} and then {parent:"nodes/none"} → both answer 400 with error:"parent not found"', async () => {
    await expectHidden(f, ctx.u.ed);
    for (const parent of [T3, "nodes/none"]) {
      const r = await call(f, { key: ctx.u.ed.apiKey }, "PATCH", `/nodes/${T1}`, { parent });
      expect(r.status, parent).toBe(400);
      expect(r.data.error, parent).toBe("parent not found");
    }
    expect((await f.node(T1)).version).toBe(4);
  });

  it("EX-47 editor ed; T1 head 4: PATCH T1 with header X-Base-Version: 3 and body base_version:4 → 400 base_version mismatch, and T1 is unchanged", async () => {
    const r = await call(f, { key: ctx.u.ed.apiKey }, "PATCH", `/nodes/${T1}`, { due: "2026-12-31", base_version: 4 }, { "X-Base-Version": "3" });
    expect(r.status).toBe(400);
    expect(String(r.data.error)).toContain("base_version mismatch");
    const now = await f.node(T1);
    expect(now.version).toBe(4);
    expect(now.due).toBe("2026-12-20");
  });

  it('EX-60 editor ed; 60 requests with the same X-CN-Via-View in 60 s from two open pages: a 61st arrives → 429 {error:"rate_limited"}, and nothing is written', async () => {
    const g = await buildNest(ctx);
    for (let i = 0; i < 60; i++) {
      const r = await call(g, session(ctx.u.ed), "POST", `/nodes/${T1}/comments`, { body: `note ${i}` }, viaView);
      expect(r.status, `request ${i + 1}`).toBe(201);
    }
    const before = (await comments(g)).length;
    const r = await call(g, session(ctx.u.ed), "POST", `/nodes/${T1}/comments`, { body: "the 61st" }, viaView);
    expect(r.status).toBe(429);
    expect(r.data).toEqual({ error: "rate_limited" });
    expect((await comments(g)).length).toBe(before);
  }, 120_000);

  it('EX-72 read-only key of ed: PATCH T1, then POST …/fix-login/comments {body:"x"}, with the key → both answer 403, error begins "This API key is read-only", and there is no change or comment', async () => {
    const key = await readOnlyKey(f, ctx.u.ed);
    const before = (await comments(f)).length;
    const p = await call(f, { key }, "PATCH", `/nodes/${T1}`, { due: "2026-12-31", base_version: 4 });
    const c = await call(f, { key }, "POST", `/nodes/${T1}/comments`, { body: "x" });
    for (const r of [p, c]) {
      expect(r.status).toBe(403);
      expect(String(r.data.error).startsWith("This API key is read-only")).toBe(true);
    }
    expect((await f.node(T1)).version).toBe(4);
    expect((await comments(f)).length).toBe(before);
  });
});

describe("access table: removed member (hidden, EX-69 covers update)", () => {
  let g: Nest;
  let removedError: unknown = null;
  beforeAll(async () => {
    try {
      g = await buildNest(ctx, { withRm: true });
      const del = await g.rest(ctx.u.o, "DELETE", `/collaborators/${g.collab[ctx.u.rm.email]}`);
      expect(del.status).toBeLessThan(300);
    } catch (e) {
      removedError = e;
    }
  }, 120_000);
  beforeEach(() => {
    if (removedError) throw removedError;
  });

  it("AT-removed-create removed member rm: POST /nests/n1/nodes via the view → 404, and no task is created", async () => {
    const r = await call(g, session(ctx.u.rm), "POST", "/nodes", { title: "Removed task", content: "x", type: "task", tags: ["tracker"] }, viaView);
    expect(r.status).toBe(404);
    expect((await g.rest(ctx.u.o, "GET", "/nodes/nodes/removed-task")).status).toBe(404);
  });

  it('AT-removed-move removed member rm: PATCH T1 {stage:"doing", base_version:4} via the view → 404, and T1 stays in todo', async () => {
    const r = await call(g, session(ctx.u.rm), "PATCH", `/nodes/${T1}`, { stage: "doing", base_version: 4, submit_review: true }, viaView);
    expect(r.status).toBe(404);
    expect((await g.node(T1)).tags).toContain("#stage:todo");
  });

  it('AT-removed-assign removed member rm: PATCH T1 {assignee:"rm@t.test", base_version:4} via the view → 404, and the assignee is still ana@t.test', async () => {
    const r = await call(g, session(ctx.u.rm), "PATCH", `/nodes/${T1}`, { assignee: "rm@t.test", base_version: 4, submit_review: true }, viaView);
    expect(r.status).toBe(404);
    expect((await g.node(T1)).assignee).toBe("ana@t.test");
  });

  it("AT-removed-comment removed member rm: POST T1 comments via the view → 404, and no comment is added", async () => {
    const before = (await comments(g)).length;
    const r = await call(g, session(ctx.u.rm), "POST", `/nodes/${T1}/comments`, { body: "x" }, viaView);
    expect(r.status).toBe(404);
    expect((await comments(g)).length).toBe(before);
  });

  it("AT-removed-open removed member rm: the page an open would land on (GET T1) answers 404", async () => {
    const res = await ctx.app.request(`/nests/${g.nestId}/nodes/${T1}`, { headers: { Cookie: ctx.u.rm.cookie } });
    expect(res.status).toBe(404);
  });
});

describe("access table: anonymous (hidden, EX-70 covers read)", () => {
  it("AT-anon-write anonymous, no session: create, update, move, assign and comment via the view all answer 401, and nothing changes", async () => {
    const before = (await comments(f)).length;
    const tries = [
      ["POST", "/nodes", { title: "Anon task", content: "x", type: "task" }],
      ["PATCH", `/nodes/${T1}`, { due: "2026-12-31", base_version: 4 }],
      ["PATCH", `/nodes/${T1}`, { stage: "doing", base_version: 4 }],
      ["PATCH", `/nodes/${T1}`, { assignee: "o@t.test", base_version: 4 }],
      ["POST", `/nodes/${T1}/comments`, { body: "x" }],
    ] as const;
    for (const [method, path, body] of tries) {
      const r = await call(f, null, method, path, body, viaView);
      expect(r.status, `${method} ${path}`).toBe(401);
    }
    expect((await f.node(T1)).version).toBe(4);
    expect((await comments(f)).length).toBe(before);
  });

  it(`AT-anon-rank anonymous, no session: POST the b-1 rank via the view answers 401`, async () => {
    const r = await call(f, null, "POST", `/boards/${f.boardId}/rank`, { key: "tag:stage::todo", order: [T1], base_version: 4 }, viaView);
    expect(r.status).toBe(401);
  });
});

describe("access table: superadmin, not a member (hidden, EX-22 covers read)", () => {
  it("AT-superadmin-write superadmin sa, not a member: create, update, move, assign and comment via the view all answer 404, and nothing changes", async () => {
    const before = (await comments(f)).length;
    const tries = [
      ["POST", "/nodes", { title: "Sa task", content: "x", type: "task" }],
      ["PATCH", `/nodes/${T1}`, { due: "2026-12-31", base_version: 4 }],
      ["PATCH", `/nodes/${T1}`, { stage: "doing", base_version: 4 }],
      ["PATCH", `/nodes/${T1}`, { assignee: "o@t.test", base_version: 4 }],
      ["POST", `/nodes/${T1}/comments`, { body: "x" }],
      ["POST", `/boards/${f.boardId}/rank`, { key: "tag:stage::todo", order: [T1], base_version: 4 }],
    ] as const;
    for (const [method, path, body] of tries) {
      const r = await call(f, session(ctx.u.sa), method, path, body, viaView);
      expect(r.status, `${method} ${path}`).toBe(404);
    }
    expect((await f.node(T1)).version).toBe(4);
    expect((await comments(f)).length).toBe(before);
  });
});

describe("access table: read-only key (deny, EX-72 covers update and comment)", () => {
  it('AT-rokey-create read-only key of ed: POST /nests/n1/nodes a task → 403, error begins "This API key is read-only", and no task is created', async () => {
    const key = await readOnlyKey(f, ctx.u.ed);
    const r = await call(f, { key }, "POST", "/nodes", { title: "Key task", content: "x", type: "task", tags: ["tracker"] });
    expect(r.status).toBe(403);
    expect(String(r.data.error).startsWith("This API key is read-only")).toBe(true);
    expect((await f.rest(ctx.u.o, "GET", "/nodes/nodes/key-task")).status).toBe(404);
  });

  it('AT-rokey-move read-only key of ed: PATCH T1 {stage:"doing", base_version:4} and POST the b-1 rank → both 403 "This API key is read-only…", nothing moves', async () => {
    const key = await readOnlyKey(f, ctx.u.ed);
    const s = await call(f, { key }, "PATCH", `/nodes/${T1}`, { stage: "doing", base_version: 4 });
    const k = await call(f, { key }, "POST", `/boards/${f.boardId}/rank`, { key: "tag:stage::todo", order: [T1], base_version: 4 });
    for (const r of [s, k]) {
      expect(r.status).toBe(403);
      expect(String(r.data.error).startsWith("This API key is read-only")).toBe(true);
    }
    expect((await f.node(T1)).tags).toContain("#stage:todo");
  });

  it('AT-rokey-assign read-only key of ed: PATCH T1 {assignee:"ed@t.test", base_version:4} → 403 "This API key is read-only…", and the assignee is still ana@t.test', async () => {
    const key = await readOnlyKey(f, ctx.u.ed);
    const r = await call(f, { key }, "PATCH", `/nodes/${T1}`, { assignee: "ed@t.test", base_version: 4 });
    expect(r.status).toBe(403);
    expect(String(r.data.error).startsWith("This API key is read-only")).toBe(true);
    expect((await f.node(T1)).assignee).toBe("ana@t.test");
  });
});
