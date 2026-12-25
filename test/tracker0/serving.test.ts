/**
 * Tracker 0 — serving tasks into a live view (`nest-data` of a `data {select}`
 * block) and the page that carries the bridge. Rows EX-1..EX-22, EX-70, EX-71,
 * EX-73..EX-76 and EX-81 of PRD v3.1 (2026-12-17), and the access-table row
 * "folder grantee (not a member)".
 *
 * Defaults (examples.md): the viewer loads
 * /nests/n1/nodes/nodes/tracker/board-view/view/hosted?mode=app with a session,
 * then the html block's frame from the page's own markup.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import {
  boot, buildNest, extraView, loadApp, loadPage, loadFrame, framePath, pagePath, at, asSession, asKey,
  readOnlyKey, withGrant, layoutData,
  T1, T2, T3, T4, D, A, V, SELECT, T1_UPDATED, T2_UPDATED, T1_BODY, T1_EXCERPT, T2_BODY, TASK_FIELDS,
  type Ctx, type Nest,
} from "./fixture.js";

let ctx: Ctx;
let f: Nest; // the shared, unmodified n1

const sameInstant = (a: unknown, b: string) => expect(new Date(String(a)).toISOString()).toBe(new Date(b).toISOString());
const rowOf = (data: any, id: string) => data.t.rows.find((r: any) => r.id === id);
const htmlBlock = { id: "h", html: { ref: A, data_from: ["t"], write_to: ["t"] } };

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

describe("rows, columns and pickers", () => {
  it('EX-1 editor ed: the frame loads; nest-data.t is {ok:true, kind:"data", source:"tasks"} with rows T1, T2 and T3 only (T4 lacks #tracker; D is not a task); columns are every VIEW_TASK_FIELDS name except body, columns, rank_key and rank; field_defs name estimate, severity, qa_url and age with their types', async () => {
    expect((await f.rest(ctx.u.ed, "GET", `/nodes/${T4}`)).status, "T4 is readable by ed").toBe(200);
    const { frame } = await loadApp(f, asSession(ctx.u.ed));
    expect(frame.status).toBe(200);
    const t = frame.data.t;
    expect(t).toMatchObject({ ok: true, kind: "data", source: "tasks" });
    expect(t.rows.map((r: any) => r.id).sort()).toEqual([T1, T2, T3].sort());
    expect(frame.raw).not.toContain(T4);
    expect(frame.raw).not.toContain(D);
    const expected = TASK_FIELDS.filter((x) => !["body", "columns", "rank_key", "rank"].includes(x));
    expect([...t.columns].sort()).toEqual([...expected].sort());
    const defs = Object.fromEntries(t.field_defs.map((d: any) => [d.key, d.type]));
    expect(defs).toEqual({ estimate: "number", severity: "select", qa_url: "url", age: "time_in_status" });
    for (const d of t.field_defs) expect(Object.keys(d).sort()).toEqual(["key", "label", "options", "required", "type", "unit"]);
  });

  it('EX-2 editor ed: T1\'s row is {id:"nodes/tracker/fix-login", title:"Fix login", status:"published", stage:"todo", assignee:"ana@t.test", due:"2026-12-20", priority:"high", parent:null, tags:["#tracker","#stage:todo","#ticket:trk-1"], ticket:"TRK-1", version:4, updated_at:"2026-12-15T10:00:00Z"} and has no author, collaborators or last_edit key', async () => {
    const { frame } = await loadApp(f, asSession(ctx.u.ed));
    const r = rowOf(frame.data, T1);
    expect(r).toMatchObject({
      id: T1,
      title: "Fix login",
      status: "published",
      stage: "todo",
      assignee: "ana@t.test",
      due: "2026-12-20",
      priority: "high",
      parent: null,
      tags: ["#tracker", "#stage:todo", "#ticket:trk-1"],
      ticket: "TRK-1",
      version: 4,
    });
    sameInstant(r.updated_at, T1_UPDATED);
    for (const k of ["author", "collaborators", "last_edit"]) expect(r).not.toHaveProperty(k);
  });

  it("EX-3 editor ed: T1 excerpt is its first 280 code points with excerpt_truncated:true; T2 has its full 40-code-point body and excerpt_truncated:false; neither row has body", async () => {
    const { frame } = await loadApp(f, asSession(ctx.u.ed));
    const one = rowOf(frame.data, T1);
    const two = rowOf(frame.data, T2);
    expect(one.excerpt).toBe(T1_EXCERPT);
    expect([...one.excerpt]).toHaveLength(280);
    expect(one.excerpt_truncated).toBe(true);
    expect(two.excerpt).toBe(T2_BODY);
    expect(two.excerpt_truncated).toBe(false);
    expect(one).not.toHaveProperty("body");
    expect(two).not.toHaveProperty("body");
  });

  it('EX-4 editor ed; the layout sets fields:["title","body"]: T1\'s row is {id, title:"Fix login", body:<all 400 code points>}, and config targets.t.body_editable is true', async () => {
    const vid = await extraView(f, "Body View", [{ id: "t", data: layoutData({ fields: ["title", "body"] }, f.boardId) }, htmlBlock]);
    const { page, frame } = await loadApp(f, asSession(ctx.u.ed), { viewId: vid });
    expect(rowOf(frame.data, T1)).toEqual({ id: T1, title: "Fix login", body: T1_BODY });
    expect(page.config.frames.h.targets.t.body_editable).toBe(true);
  });

  it("EX-5 editor ed; T2 has no field values and age 7200 s: T2 fields is {estimate:null, severity:null, qa_url:null, age:7200}", async () => {
    // T2 was created at 2026-12-14T09:00:00Z and has not moved; the frame loads two hours later.
    const later = new Date(Date.parse(T2_UPDATED) + 7200_000).toISOString();
    const { frame } = await at(later, () => loadApp(f, asSession(ctx.u.ed)));
    expect(rowOf(frame.data, T2).fields).toEqual({ estimate: null, severity: null, qa_url: null, age: 7200 });
  });

  it('EX-6 editor ed; the layout sets fields:["title","due"]: each row is exactly {id, title, due} and columns is ["title","due"]', async () => {
    const vid = await extraView(f, "Due View", [{ id: "t", data: layoutData({ fields: ["title", "due"] }, f.boardId) }, htmlBlock]);
    const { frame } = await loadApp(f, asSession(ctx.u.ed), { viewId: vid });
    expect(frame.data.t.columns).toEqual(["title", "due"]);
    expect(frame.data.t.rows.length).toBe(3);
    for (const r of frame.data.t.rows) expect(Object.keys(r).sort()).toEqual(["due", "id", "title"]);
    expect(rowOf(frame.data, T1)).toEqual({ id: T1, title: "Fix login", due: "2026-12-20" });
  });

  it('EX-7 editor ed; the layout\'s select is "type:task + #nothing": nest-data.t is {ok:true, kind:"data", source:"tasks", rows:[]} with all picker keys present', async () => {
    const vid = await extraView(f, "Empty View", [{ id: "t", data: layoutData({ select: "type:task + #nothing" }, f.boardId) }, htmlBlock]);
    const { frame } = await loadApp(f, asSession(ctx.u.ed), { viewId: vid });
    const t = frame.data.t;
    expect(t).toMatchObject({ ok: true, kind: "data", source: "tasks", rows: [] });
    for (const k of ["columns", "field_defs", "priorities", "stages", "assignees", "viewer"]) expect(t, k).toHaveProperty(k);
  });

  it("EX-20 reader rd: nest-data.t has viewer:{can_write:false}, the four priorities, stages todo/doing/done, and assignees o, ad, ed and rd with display names", async () => {
    const { frame } = await loadApp(f, asSession(ctx.u.rd));
    const t = frame.data.t;
    expect(t.viewer).toEqual({ can_write: false });
    expect(t.priorities).toEqual([
      { key: "urgent", label: "Urgent" },
      { key: "high", label: "High" },
      { key: "medium", label: "Medium" },
      { key: "low", label: "Low" },
    ]);
    expect(t.stages).toEqual(["todo", "doing", "done"]);
    const people = [...t.assignees].sort((a: any, b: any) => a.email.localeCompare(b.email));
    expect(people).toEqual([
      { email: "ad@t.test", name: "Admin" },
      { email: "ed@t.test", name: "Editor" },
      { email: "o@t.test", name: "Owner" },
      { email: "rd@t.test", name: "Reader" },
    ]);
  });

  it("EX-21 editor ed: nest-data.t.viewer is {can_write:true}", async () => {
    const { frame } = await loadApp(f, asSession(ctx.u.ed));
    expect(frame.data.t.viewer).toEqual({ can_write: true });
  });
});

describe("read is viewer ∩ authors", () => {
  it("EX-8 folder grantee gr: the frame loads; rows are T1 and T2; the string nodes/hr/review-salaries appears nowhere in nest-data, and the page has no cn-write-config, because a grantee is not a member", async () => {
    await withGrant(f, ctx.u.gr, "read", async () => {
      const { page, frame } = await loadApp(f, asSession(ctx.u.gr));
      expect(page.status).toBe(200);
      expect(frame.status).toBe(200);
      expect(frame.data.t.rows.map((r: any) => r.id).sort()).toEqual([T1, T2].sort());
      expect(frame.raw).not.toContain(T3);
      expect(page.config).toBeNull();
      expect(page.body).not.toContain("cn-write-config");
    });
  });

  it("EX-9 folder grantee gr; o has set T2's parent to T3: the frame loads; T2 parent is null", async () => {
    const g = await buildNest(ctx);
    const p = await g.rest(ctx.u.o, "PATCH", `/nodes/${T2}`, { parent: T3 });
    expect(p.status, JSON.stringify(p.data)).toBe(200);
    await withGrant(g, ctx.u.gr, "read", async () => {
      const { frame } = await loadApp(g, asSession(ctx.u.gr));
      expect(rowOf(frame.data, T2).parent).toBeNull();
      expect(frame.raw).not.toContain(T3);
    });
  });

  it('EX-15 folder grantee gr; the layout sets board:"b-1"; b-1 ranks tag:stage::todo = [T3, T1]: the frame loads; T1 rank is 0, and nothing in nest-data names T3', async () => {
    const g = await buildNest(ctx, { rankTodo: [T3, T1], layout: { board: "b-1" } });
    await withGrant(g, ctx.u.gr, "read", async () => {
      const { frame } = await loadApp(g, asSession(ctx.u.gr));
      expect(rowOf(frame.data, T1).rank).toBe(0);
      expect(frame.raw).not.toContain(T3);
    });
  });

  it('EX-10 org reader or; T1\'s severity is "low" in approved v4 and "high" in draft v5: T1 fields.severity is "low", version is 4 and status is "published"', async () => {
    const g = await buildNest(ctx, { t1Severity: "low", visibility: "org" });
    const d = await g.rest(ctx.u.o, "PATCH", `/nodes/${T1}`, { prime: true, fields: { severity: "high" } });
    expect(d.status, JSON.stringify(d.data)).toBe(200);
    expect((await g.node(T1)).version).toBe(5);
    const { frame } = await loadApp(g, asSession(ctx.u.or));
    const r = rowOf(frame.data, T1);
    expect(r.fields.severity).toBe("low");
    expect(r.version).toBe(4);
    expect(r.status).toBe("published");
  });

  it('EX-11 org reader or (n1 visibility org): T1 assignee is "ana@t.test", T2 assignee is null, and assignees is []', async () => {
    const g = await buildNest(ctx, { visibility: "org" });
    const { frame } = await loadApp(g, asSession(ctx.u.or));
    expect(rowOf(frame.data, T1).assignee).toBe("ana@t.test");
    expect(rowOf(frame.data, T2).assignee).toBeNull();
    expect(frame.data.t.assignees).toEqual([]);
  });

  it("EX-12 public reader pu; n1 visibility set to public: T1 assignee is null, assignees is [], and no @t.test address appears in nest-data", async () => {
    const g = await buildNest(ctx, { visibility: "public" });
    const { frame } = await loadApp(g, asSession(ctx.u.pu));
    expect(frame.data.t.ok).toBe(true);
    expect(rowOf(frame.data, T1).assignee).toBeNull();
    expect(frame.data.t.assignees).toEqual([]);
    expect(frame.raw).not.toContain("@t.test");
  });

  it('EX-13 org reader or; D carries region:"EMEA": no region key appears in field_defs or in any row\'s fields', async () => {
    const g = await buildNest(ctx, { visibility: "org" });
    expect((await g.node(D)).fields).toMatchObject({ region: "EMEA" });
    const { frame } = await loadApp(g, asSession(ctx.u.or));
    expect(frame.data.t.ok).toBe(true);
    expect(frame.data.t.field_defs.map((d: any) => d.key)).not.toContain("region");
    for (const r of frame.data.t.rows) expect(r.fields ?? {}).not.toHaveProperty("region");
  });
});

describe("boards and limits", () => {
  it('EX-14 editor ed; the layout sets board:"b-1": T1 has columns:["todo"], rank_key:"tag:stage::todo", rank:0; T2 has columns:["doing"] and rank:null; board is {id:"b-1", name:"Tracker board", dimension:"tag", tag_namespace:"stage"}', async () => {
    const vid = await extraView(f, "Board Rows", [{ id: "t", data: layoutData({ board: "b-1" }, f.boardId) }, htmlBlock]);
    const { frame } = await loadApp(f, asSession(ctx.u.ed), { viewId: vid });
    expect(rowOf(frame.data, T1)).toMatchObject({ columns: ["todo"], rank_key: "tag:stage::todo", rank: 0 });
    expect(rowOf(frame.data, T2)).toMatchObject({ columns: ["doing"], rank: null });
    expect(frame.data.t.board).toEqual({ id: f.boardId, name: "Tracker board", dimension: "tag", tag_namespace: "stage" });
  });

  it('EX-16 editor ed; the layout\'s board is a private board created by o: nest-data.t is {ok:false, kind:"data", error:"not_found"}', async () => {
    const g = await buildNest(ctx, { layout: { board: "private" } });
    const { frame } = await loadApp(g, asSession(ctx.u.ed));
    expect(frame.data.t).toEqual({ ok: false, kind: "data", error: "not_found" });
  });

  it("EX-17 editor ed; 3 matching tasks (the fixture's T1, T2 and T3); limit:2: 2 rows, truncated:true", async () => {
    const g = await buildNest(ctx, { layout: { limit: 2 } });
    const { frame } = await loadApp(g, asSession(ctx.u.ed));
    expect(frame.data.t.rows).toHaveLength(2);
    expect(frame.data.t.truncated).toBe(true);
  });

  it("EX-18 editor ed; 600 tasks; no board; no limit: the 500 with the newest updated_at, in that order (ties broken by id ascending), and truncated:true", async () => {
    const g = await buildNest(ctx);
    const made: { id: string; at: string }[] = [];
    for (let i = 0; i < 600; i++) {
      // Two tasks per minute, so every minute is a tie broken by id.
      const ts = new Date(Date.parse("2026-12-01T00:00:00Z") + Math.floor(i / 2) * 60_000).toISOString();
      const r = await at(ts, () =>
        g.rest(ctx.u.o, "POST", "/nodes", { title: `Bulk ${600 - i}`, content: "b", type: "task", folder: "bulk", tags: ["bulk"] }),
      );
      expect(r.status).toBe(201);
      made.push({ id: r.data.node.id, at: ts });
    }
    const vid = await extraView(g, "Bulk View", [{ id: "t", data: { select: "type:task + #bulk" } }, htmlBlock]);
    const expected = [...made]
      .sort((a, b) => (a.at === b.at ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.at < b.at ? 1 : -1))
      .slice(0, 500)
      .map((x) => x.id);
    const { frame } = await loadApp(g, asSession(ctx.u.ed), { viewId: vid });
    expect(frame.data.t.rows.map((r: any) => r.id)).toEqual(expected);
    expect(frame.data.t.truncated).toBe(true);
  }, 600_000);

  it('EX-19 editor ed; a list block {select:"#tracker", fields:["title","assignee","due"]}: T1\'s item is {title:"Fix login", assignee:"ana@t.test", due:"2026-12-20"} and D\'s item is {title:"Notes"}', async () => {
    const vid = await extraView(f, "List View", [
      { id: "l", list: { select: "#tracker", fields: ["title", "assignee", "due"] } },
      { id: "h", html: { ref: A, data_from: ["l"] } },
    ]);
    const { frame } = await loadApp(f, asSession(ctx.u.ed), { viewId: vid });
    const items = frame.data.l.items as any[];
    expect(items).toContainEqual({ title: "Fix login", assignee: "ana@t.test", due: "2026-12-20" });
    expect(items).toContainEqual({ title: "Notes" });
  });
});

describe("who gets a page at all", () => {
  it('EX-22 superadmin sa, not a member of n1 (serverAdmin-only access): GET the view page, then the frame — both answer 404 {error:"Not found"}, the same as for a non-member; neither body contains "Fix login", and there is no cn-write-config', async () => {
    // Negative space (answers Q1): the general rule admits sa to T1 today, so the view path does its own membership check.
    expect((await ctx.app.request(`/nests/${f.nestId}/nodes/${T1}`, { headers: { Cookie: ctx.u.sa.cookie } })).status, "GET T1 as sa").toBe(200);
    for (const path of [pagePath(f), framePath(f)]) {
      const res = await ctx.app.request(path, { headers: { Cookie: ctx.u.sa.cookie } });
      expect(res.status, path).toBe(404);
      const text = await res.text();
      expect(JSON.parse(text)).toEqual({ error: "Not found" });
      expect(text).not.toContain("Fix login");
      expect(text).not.toContain("cn-write-config");
    }
  });

  it('EX-70 anonymous, no session: GET the view page and the frame — both answer 401, and neither body contains "Fix login"', async () => {
    for (const path of [pagePath(f), framePath(f)]) {
      const res = await ctx.app.request(path);
      expect(res.status, path).toBe(401);
      expect(await res.text()).not.toContain("Fix login");
    }
  });

  it("EX-71 read-only key of ed: GET the view page with the key — 200, T1 appears in the frame's nest-data, the page has no cn-write-config, and its CSP has script-src 'none'", async () => {
    const key = await readOnlyKey(f, ctx.u.ed);
    const page = await loadPage(f, asKey(key));
    expect(page.status).toBe(200);
    expect(page.config).toBeNull();
    expect(page.body).not.toContain("cn-write-config");
    expect(page.csp).toContain("script-src 'none'");
    const frame = await loadFrame(f, asKey(key), page.frameSrc("h") ?? framePath(f));
    expect(frame.status).toBe(200);
    expect(frame.data.t.rows.map((r: any) => r.id)).toContain(T1);
  });
});

describe("access table: folder grantee (not a member)", () => {
  it("EX-8 AT-grantee-nobridge folder grantees gr (read) and gw (write): the page has no cn-write-config and the frame no nest-write-token, so create, update, move, assign, comment and open have no bridge", async () => {
    for (const [who, role] of [[ctx.u.gr, "read"], [ctx.u.gw, "write"]] as const) {
      await withGrant(f, who, role, async () => {
        const { page, frame } = await loadApp(f, asSession(who));
        expect(page.status, who.email).toBe(200);
        expect(frame.data.t.rows.map((r: any) => r.id).sort(), who.email).toEqual([T1, T2].sort());
        expect(page.config, who.email).toBeNull();
        expect(page.body, who.email).not.toContain("cn-write-config");
        expect(frame.token, who.email).toBeNull();
      });
    }
  });
});

describe("kill switches, drafts and trust", () => {
  it("EX-73 CN_VIEW_WRITES=off; editor ed: the page loads with no cn-write-config and CSP script-src 'none', nest-data.t still holds rows, and the frame's nest-write / nest-open get no result (no bridge runs)", async () => {
    process.env.CN_VIEW_WRITES = "off";
    try {
      const { page, frame } = await loadApp(f, asSession(ctx.u.ed));
      expect(page.status).toBe(200);
      expect(page.config).toBeNull();
      expect(page.csp).toContain("script-src 'none'");
      expect((page.body.match(/<script>/g) ?? []).length).toBe(0);
      expect(frame.data.t.rows.map((r: any) => r.id)).toContain(T1);
      expect(frame.token).toBeNull();
    } finally {
      delete process.env.CN_VIEW_WRITES;
    }
    // Control: with the switch back on, the same page has a bridge.
    expect((await loadPage(f, asSession(ctx.u.ed))).config).not.toBeNull();
  });

  it('EX-74 CN_VIEW_DATA=off; editor ed: nest-data.t is {ok:false, kind:"data", error:"withheld"}, and there is no bridge', async () => {
    process.env.CN_VIEW_DATA = "off";
    try {
      const { page, frame } = await loadApp(f, asSession(ctx.u.ed));
      expect(frame.data.t).toEqual({ ok: false, kind: "data", error: "withheld" });
      expect(page.config).toBeNull();
      expect(page.csp).toContain("script-src 'none'");
    } finally {
      delete process.env.CN_VIEW_DATA;
    }
    expect((await loadApp(f, asSession(ctx.u.ed))).frame.data.t.ok).toBe(true);
  });

  it('EX-75 editor ed opens V at ?v=3, an unapproved draft: no bridge, and nest-data.t.error is "withheld"', async () => {
    const g = await buildNest(ctx);
    const r = await g.rest(ctx.u.ed, "PATCH", `/nodes/${V}`, { content: "Tracker board, edited." });
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.version).toBe(3);
    expect(r.data.node.status).toBe("draft");
    const { page, frame } = await loadApp(g, asSession(ctx.u.ed), { q: "?mode=app&v=3" });
    expect(page.status).toBe(200);
    expect(page.config).toBeNull();
    expect(frame.data.t.error).toBe("withheld");
  });

  it("EX-76 artifact author ed is downgraded to read; viewer o: nest-data.t holds rows, there is no cn-write-config, and there is no nest-write-token", async () => {
    const g = await buildNest(ctx);
    const down = await g.rest(ctx.u.o, "PATCH", `/collaborators/${g.collab[ctx.u.ed.email]}`, { permission: "read" });
    expect(down.status, JSON.stringify(down.data)).toBe(200);
    const { page, frame } = await loadApp(g, asSession(ctx.u.o));
    expect(frame.data.t.ok).toBe(true);
    expect(frame.data.t.rows.map((r: any) => r.id)).toContain(T1);
    expect(page.config).toBeNull();
    expect(frame.token).toBeNull();
  });

  it('EX-81 viewer ed; artifact A\'s v1 was written by superadmin sa, who is not a member of n1: nest-data.t is {ok:false, kind:"data", error:"withheld"}, and the page has no cn-write-config (author_cannot_write)', async () => {
    const g = await buildNest(ctx);
    const { getDb } = await import("../../src/db/client.js");
    await getDb().run("UPDATE node_versions SET author = ? WHERE nest_id = ? AND node_id = ? AND version = 1", [
      "sa@t.test",
      g.nestId,
      A,
    ]);
    const { page, frame } = await loadApp(g, asSession(ctx.u.ed));
    expect(frame.data.t).toEqual({ ok: false, kind: "data", error: "withheld" });
    expect(page.config).toBeNull();
    expect(frame.token).toBeNull();
  });
});
