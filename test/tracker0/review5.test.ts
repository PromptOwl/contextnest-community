/**
 * Tracker 0 — review round 5 (2026-12-25): what the PR #811 review found.
 *
 *   B1 a view-only member is shown the approved version, not the draft
 *   B2 an archived task is not a row
 *   B3 a folder grantee is not given the nest's people
 *   B4 a board's saved order drops cards that left the column
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { boot, buildNest, boardRanks, loadApp, asSession, withGrant, T1, T2, T3, T4, type Ctx } from "./fixture.js";

let ctx: Ctx;
beforeAll(async () => {
  ctx = await boot();
}, 120_000);
afterAll(() => ctx?.env.cleanup());

const rowOf = (data: any, id: string) => data.t.rows.find((r: any) => r.id === id);

describe("PR #811 review", () => {
  it("B1 T1 is approved at v4 (severity low) with a draft v5 (severity high): reader rd's row is v4, low, published; editor ed's row is v5, high", async () => {
    const g = await buildNest(ctx, { t1Severity: "low" });
    const d = await g.rest(ctx.u.o, "PATCH", `/nodes/${T1}`, { prime: true, title: "Draft title", fields: { severity: "high" } });
    expect(d.status, JSON.stringify(d.data)).toBe(200);
    const reader = (await loadApp(g, asSession(ctx.u.rd))).frame;
    expect(rowOf(reader.data, T1)).toMatchObject({ title: "Fix login", version: 4, status: "published", fields: { severity: "low" } });
    expect(reader.raw).not.toContain("Draft title");
    const editor = (await loadApp(g, asSession(ctx.u.ed))).frame;
    expect(rowOf(editor.data, T1)).toMatchObject({ title: "Draft title", version: 5, fields: { severity: "high" } });
  });

  it("B2 T2 is archived: it is no longer a row for editor ed, and T1 still is", async () => {
    const g = await buildNest(ctx);
    const a = await g.rest(ctx.u.o, "POST", `/nodes/${T2}/archive`, {});
    expect(a.status, JSON.stringify(a.data)).toBeLessThan(300);
    const { frame } = await loadApp(g, asSession(ctx.u.ed));
    expect(rowOf(frame.data, T1)).toBeTruthy();
    expect(rowOf(frame.data, T2)).toBeUndefined();
  });

  it("B3 folder grantee gr: the rows load, and assignees is []", async () => {
    const g = await buildNest(ctx);
    await withGrant(g, ctx.u.gr, "read", async () => {
      const { frame } = await loadApp(g, asSession(ctx.u.gr));
      expect(rowOf(frame.data, T1)).toBeTruthy();
      expect(frame.data.t.assignees).toEqual([]);
    });
  });

  it("B4 todo is ranked [T3, T1, T4]: once T1 moves to doing, ranking [T4] stores [T3, T4]; once T3 is archived, it stores [T4]", async () => {
    const key = "tag:stage::todo";
    const g = await buildNest(ctx, { rankTodo: [T3, T1, T4] });
    const rank = async () => {
      const r = await g.rest(ctx.u.ed, "POST", `/boards/${g.boardId}/rank`, { key, order: [T4] });
      expect(r.status, JSON.stringify(r.data)).toBe(200);
      return (await boardRanks(g))[key];
    };
    expect(await rank(), "cards still in the column keep their places").toEqual([T3, T1, T4]);
    expect((await g.rest(ctx.u.ed, "PATCH", `/nodes/${T1}`, { stage: "doing" })).status).toBe(200);
    expect(await rank()).toEqual([T3, T4]);
    expect((await g.rest(ctx.u.o, "POST", `/nodes/${T3}/archive`, {})).status).toBeLessThan(300);
    expect(await rank()).toEqual([T4]);
  });
});
