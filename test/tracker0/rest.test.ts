/**
 * Tracker 0 — the REST routes the bridge calls, hit directly (EX-44, EX-47,
 * EX-60, EX-72), and the access rows EX-87..EX-90 of PRD v3.1 (adopted from
 * the test writer's AT-* cells; the AT-* names are kept in the test names).
 *
 * Rows that never load the view (EX-44, EX-47, EX-72, EX-90) run on a copy of
 * n1 built without V (`view:false`), so they don't depend on the engine's
 * data {select} arm.
 *
 * The bridge sends the viewer's cookie, `Content-Type: application/json` and
 * `X-CN-Via-View: <via>`; so do these requests where the row says "via the
 * view".
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import {
  boot, buildNest, readOnlyKey, withGrant, comments, boardRanks, loadApp, asSession,
  T1, T3, T4, VIA,
  type Ctx, type Nest, type User,
} from "./fixture.js";

let ctx: Ctx;
let f: Nest; // n1 with V
let plain: Nest; // n1 without V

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
let viewError: unknown = null;
beforeAll(async () => {
  ctx = await boot();
  try {
    plain = await buildNest(ctx, { view: false });
  } catch (e) {
    fixtureError = e; // reported by every test, not as a skip
  }
  try {
    f = await buildNest(ctx);
  } catch (e) {
    viewError = e; // reported by every test that needs V
  }
}, 180_000);
beforeEach(() => {
  if (fixtureError) throw fixtureError;
});
const needsView = () => {
  if (viewError) throw viewError;
};

afterAll(() => ctx?.env.cleanup());

/** What "nothing changes" checks: T1's version, stage, assignee, comment count, and b-1's ranks. */
async function snapshot(g: Nest) {
  const t1 = await g.node(T1);
  return {
    version: t1.version,
    tags: t1.tags,
    assignee: t1.assignee,
    due: t1.due,
    comments: (await comments(g)).length,
    ranks: await boardRanks(g),
  };
}

describe("REST rules any caller meets", () => {
  it('EX-44 folder write grantee gw via REST, without the header: PATCH T1 with {parent:"nodes/hr/review-salaries"}, then with {parent:"nodes/none"} → both answer 400 with error:"parent not found", and T1\'s parent is unchanged', async () => {
    const g = await buildNest(ctx, { view: false }); // its own copy: a wrong 200 here must not move the shared T1
    await withGrant(g, ctx.u.gw, "write", async () => {
      for (const parent of [T3, "nodes/none"]) {
        const r = await call(g, session(ctx.u.gw), "PATCH", `/nodes/${T1}`, { parent });
        expect(r.status, parent).toBe(400);
        expect(r.data.error, parent).toBe("parent not found");
      }
    });
    const now = await g.node(T1);
    expect(now.parent ?? null).toBeNull();
    expect(now.version).toBe(4);
  });

  it("EX-47 editor ed; T1 head 4: PATCH T1 with header X-Base-Version: 3 and body base_version:4 → 400 base_version mismatch, and T1 is unchanged", async () => {
    const r = await call(plain, { key: ctx.u.ed.apiKey }, "PATCH", `/nodes/${T1}`, { due: "2026-12-31", base_version: 4 }, { "X-Base-Version": "3" });
    expect(r.status).toBe(400);
    expect(String(r.data.error)).toContain("base_version mismatch");
    const now = await plain.node(T1);
    expect(now.version).toBe(4);
    expect(now.due).toBe("2026-12-20");
  });

  it('EX-60 editor ed; 60 requests with the same X-CN-Via-View in 60 s from two open pages: a 61st arrives → 429 {error:"rate_limited"}, and nothing is written', async () => {
    needsView();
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
    const key = await readOnlyKey(plain, ctx.u.ed);
    const before = (await comments(plain)).length;
    const p = await call(plain, { key }, "PATCH", `/nodes/${T1}`, { due: "2026-12-31", base_version: 4 });
    const c = await call(plain, { key }, "POST", `/nodes/${T1}/comments`, { body: "x" });
    for (const r of [p, c]) {
      expect(r.status).toBe(403);
      expect(String(r.data.error).startsWith("This API key is read-only")).toBe(true);
    }
    expect((await plain.node(T1)).version).toBe(4);
    expect((await comments(plain)).length).toBe(before);
  });
});

describe("IF-R2-3 the X-CN-Via-View header only restricts, never grants", () => {
  beforeEach(needsView);

  it("IF-R2-3 header never grants: gw PATCH T1 with X-CN-Via-View answers the same status as the same PATCH without the header", async () => {
    const g = await buildNest(ctx);
    await withGrant(g, ctx.u.gw, "write", async () => {
      const v1 = (await g.node(T1)).version;
      const withHeader = await call(g, session(ctx.u.gw), "PATCH", `/nodes/${T1}`, { due: "2026-12-31", base_version: v1 }, viaView);
      const v2 = (await g.node(T1)).version;
      const without = await call(g, session(ctx.u.gw), "PATCH", `/nodes/${T1}`, { due: "2027-01-02", base_version: v2 });
      expect(withHeader.status, `with header ${JSON.stringify(withHeader.data)}; without ${JSON.stringify(without.data)}`).toBe(without.status);
    });
  });

  it("IF-R2-3 gw PATCH T3 with the header: 404, and T3 is unchanged", async () => {
    const g = await buildNest(ctx);
    const before = await g.node(T3);
    await withGrant(g, ctx.u.gw, "write", async () => {
      const r = await call(g, session(ctx.u.gw), "PATCH", `/nodes/${T3}`, { due: "2026-12-31", base_version: before.version }, viaView);
      expect(r.status).toBe(404);
    });
    const after = await g.node(T3);
    expect(after.version).toBe(before.version);
    expect(after.due ?? null).toBe(before.due ?? null);
  });
});

describe("EX-87 removed member (AT-removed-*)", () => {
  let g: Nest;
  let removedError: unknown = null;
  beforeAll(async () => {
    if (viewError) return;
    try {
      g = await buildNest(ctx, { withRm: true });
      // rm loads the app, then is removed (as EX-69).
      await loadApp(g, asSession(ctx.u.rm));
      const del = await g.rest(ctx.u.o, "DELETE", `/collaborators/${g.collab[ctx.u.rm.email]}`);
      expect(del.status).toBeLessThan(300);
    } catch (e) {
      removedError = e;
    }
  }, 120_000);
  beforeEach(() => {
    needsView();
    if (removedError) throw removedError;
  });

  it("EX-87 AT-removed-create rm, removed after loading the app: POST /nests/n1/nodes (create) via the view → 404, and no task is created", async () => {
    const r = await call(g, session(ctx.u.rm), "POST", "/nodes", { title: "Removed task", content: "x", type: "task", tags: ["tracker"] }, viaView);
    expect(r.status).toBe(404);
    expect((await g.rest(ctx.u.o, "GET", "/nodes/nodes/removed-task")).status).toBe(404);
  });

  it('EX-87 AT-removed-move rm, removed after loading the app: PATCH T1 {stage:"doing", base_version:4} (move) via the view → 404, and T1 stays in todo', async () => {
    const r = await call(g, session(ctx.u.rm), "PATCH", `/nodes/${T1}`, { stage: "doing", base_version: 4 }, viaView);
    expect(r.status).toBe(404);
    expect((await g.node(T1)).tags).toContain("#stage:todo");
  });

  it('EX-87 AT-removed-assign rm, removed after loading the app: PATCH T1 {assignee:"rm@t.test", base_version:4} (assign) via the view → 404, and T1 stays assigned to ana', async () => {
    const r = await call(g, session(ctx.u.rm), "PATCH", `/nodes/${T1}`, { assignee: "rm@t.test", base_version: 4 }, viaView);
    expect(r.status).toBe(404);
    expect((await g.node(T1)).assignee).toBe("ana@t.test");
  });

  it("EX-87 AT-removed-comment rm, removed after loading the app: POST …/fix-login/comments (comment) via the view → 404, and no comment is added", async () => {
    const before = (await comments(g)).length;
    const r = await call(g, session(ctx.u.rm), "POST", `/nodes/${T1}/comments`, { body: "x" }, viaView);
    expect(r.status).toBe(404);
    expect((await comments(g)).length).toBe(before);
  });

  it("EX-87 AT-removed-open rm, removed after loading the app: GET T1 (where an open lands) → 404", async () => {
    const r = await call(g, session(ctx.u.rm), "GET", `/nodes/${T1}`, undefined, viaView);
    expect(r.status).toBe(404);
    const res = await ctx.app.request(`/nests/${g.nestId}/nodes/${T1}`, { headers: { Cookie: ctx.u.rm.cookie } });
    expect(res.status).toBe(404);
  });
});

/** EX-88 / EX-89: create, update, move, assign and comment as in EX-87, plus the b-1 rank. */
const viewWrites = (g: Nest) =>
  [
    ["create", "POST", "/nodes", { title: "Outsider task", content: "x", type: "task", tags: ["tracker"] }],
    ["update", "PATCH", `/nodes/${T1}`, { due: "2026-12-31", base_version: 4 }],
    ["move", "PATCH", `/nodes/${T1}`, { stage: "doing", base_version: 4 }],
    ["assign", "PATCH", `/nodes/${T1}`, { assignee: "rm@t.test", base_version: 4 }],
    ["comment", "POST", `/nodes/${T1}/comments`, { body: "x" }],
  ] as const;
const rankWrite = (g: Nest) =>
  ["rank", "POST", `/boards/${g.boardId}/rank`, { key: "tag:stage::todo", order: [T1], task: T1, base_version: 4 }] as const;

describe("EX-88 anonymous (AT-anon-*)", () => {
  beforeEach(needsView);

  it("EX-88 AT-anon-write anonymous, no session, with the X-CN-Via-View header: create, update, move, assign and comment as in EX-87 → each answers 401, and nothing changes", async () => {
    const before = await snapshot(f);
    for (const [what, method, path, body] of viewWrites(f)) {
      const r = await call(f, null, method, path, body, viaView);
      expect(r.status, what).toBe(401);
    }
    expect(await snapshot(f)).toEqual(before);
    expect((await f.rest(ctx.u.o, "GET", "/nodes/nodes/outsider-task")).status).toBe(404);
  });

  it('EX-88 AT-anon-rank anonymous, no session, with the X-CN-Via-View header: POST /nests/n1/boards/b-1/rank {key:"tag:stage::todo", order:[T1], task:T1, base_version:4} → 401, and nothing changes', async () => {
    const before = await snapshot(f);
    const [, method, path, body] = rankWrite(f);
    const r = await call(f, null, method, path, body, viaView);
    expect(r.status).toBe(401);
    expect(await snapshot(f)).toEqual(before);
  });
});

describe("EX-89 superadmin, not a member (AT-superadmin-write)", () => {
  beforeEach(needsView);

  it('EX-89 AT-superadmin-write superadmin sa, not a member, with the X-CN-Via-View header: create, update, move, assign, comment and rank as in EX-88 → each answers 404 {error:"Not found"}, and nothing changes', async () => {
    const before = await snapshot(f);
    for (const [what, method, path, body] of [...viewWrites(f), rankWrite(f)]) {
      const r = await call(f, session(ctx.u.sa), method, path, body, viaView);
      expect(r.status, what).toBe(404);
      expect(r.data, what).toEqual({ error: "Not found" });
    }
    expect(await snapshot(f)).toEqual(before);
    expect((await f.rest(ctx.u.o, "GET", "/nodes/nodes/outsider-task")).status).toBe(404);
  });
});

describe("EX-90 read-only key (AT-rokey-*)", () => {
  it('EX-90 AT-rokey-create read-only key of ed: POST /nests/n1/nodes (create) with the key → 403, error begins "This API key is read-only", and no task is created', async () => {
    const key = await readOnlyKey(plain, ctx.u.ed);
    const r = await call(plain, { key }, "POST", "/nodes", { title: "Key task", content: "x", type: "task", tags: ["tracker"] });
    expect(r.status).toBe(403);
    expect(String(r.data.error).startsWith("This API key is read-only")).toBe(true);
    expect((await plain.rest(ctx.u.o, "GET", "/nodes/nodes/key-task")).status).toBe(404);
  });

  it('EX-90 AT-rokey-move read-only key of ed: PATCH T1 {stage:"doing"} and the b-1 rank (move) with the key → each 403, error begins "This API key is read-only", and nothing changes', async () => {
    const key = await readOnlyKey(plain, ctx.u.ed);
    const before = await snapshot(plain);
    const s = await call(plain, { key }, "PATCH", `/nodes/${T1}`, { stage: "doing" });
    const k = await call(plain, { key }, "POST", `/boards/${plain.boardId}/rank`, { key: "tag:stage::todo", order: [T1] });
    for (const r of [s, k]) {
      expect(r.status).toBe(403);
      expect(String(r.data.error).startsWith("This API key is read-only")).toBe(true);
    }
    expect(await snapshot(plain)).toEqual(before);
  });

  it('EX-90 AT-rokey-assign read-only key of ed: PATCH T1 {assignee:"rd@t.test"} (assign) with the key → 403, error begins "This API key is read-only", and nothing changes', async () => {
    const key = await readOnlyKey(plain, ctx.u.ed);
    const before = await snapshot(plain);
    const r = await call(plain, { key }, "PATCH", `/nodes/${T1}`, { assignee: "rd@t.test" });
    expect(r.status).toBe(403);
    expect(String(r.data.error).startsWith("This API key is read-only")).toBe(true);
    expect(await snapshot(plain)).toEqual(before);
  });
});

describe("PO-1894 review fixes (PR #811)", () => {
  it("REV-1 editor ed PATCH T4 (readable, never a row) with X-CN-Via-View → 403 not_a_row, and T4 is unchanged", async () => {
    needsView();
    const g = await buildNest(ctx);
    const before = await g.node(T4);
    const r = await call(g, session(ctx.u.ed), "PATCH", `/nodes/${T4}`, { due: "2026-12-31", base_version: before.version }, viaView);
    expect(r.status).toBe(403);
    expect(r.data).toEqual({ error: "view_write_refused", reason: "not_a_row" });
    expect((await g.node(T4)).version).toBe(before.version);
  });

  it('REV-2 editor ed PATCH T1 with header X-Base-Version: "abc" → 400 "X-Base-Version must be a whole number", and T1 is unchanged', async () => {
    const r = await call(plain, { key: ctx.u.ed.apiKey }, "PATCH", `/nodes/${T1}`, { due: "2026-12-31" }, { "X-Base-Version": "abc" });
    expect(r.status).toBe(400);
    expect(String(r.data.error)).toContain("X-Base-Version must be a whole number");
    expect((await plain.node(T1)).version).toBe(4);
  });

  it('REV-3 editor ed PATCH T1 with stage:"doign" in a nest whose stages are todo, doing, done → 400 naming the stages, and T1 is unchanged', async () => {
    const r = await call(plain, { key: ctx.u.ed.apiKey }, "PATCH", `/nodes/${T1}`, { stage: "doign", base_version: 4 });
    expect(r.status).toBe(400);
    expect(String(r.data.error)).toContain("stage must be one of: todo, doing, done");
    expect((await plain.node(T1)).version).toBe(4);
  });
});
