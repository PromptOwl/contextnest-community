/**
 * Tracker 0 — MCP parity (EX-82..EX-86): an agent binds a task selector in a
 * view, compares-and-sets with base_version, moves by stage, and ranks with
 * the same merge the bridge uses. The gesture rule does not apply to MCP.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  boot, buildNest, mcp, callTool, readWriteKey, boardRanks,
  T1, A,
  type Ctx, type Nest,
} from "./fixture.js";

let ctx: Ctx;

beforeAll(async () => {
  ctx = await boot();
}, 120_000);

afterAll(() => ctx?.env.cleanup());

describe("MCP parity", () => {
  it('EX-82 agent with a read-write key of ed over MCP: context_create a view with view:{blocks:[{id:"t", data:{select:"type:task + #tracker", board:"b-1"}}, {id:"h", html:{ref:"nodes/tracker/app", data_from:["t"], write_to:["t"]}}]}, and read the tools/list descriptions → created; the context_create description contains TASK_APP_RECIPE, which is exported from src/views/app-recipe.ts beside APP_RECIPE, is at most 400 characters and contains the literal strings data.select, gesture, two-step and no rollback', async () => {
    const f = await buildNest(ctx);
    const key = await readWriteKey(f, ctx.u.ed);
    const view = {
      blocks: [
        { id: "t", data: { select: "type:task + #tracker", board: f.boardId } },
        { id: "h", html: { ref: A, data_from: ["t"], write_to: ["t"] } },
      ],
    };
    const made = await callTool(f, key, "context_create", { title: "Agent Board", content: "Made by an agent.", type: "view", view });
    expect(made.isError, made.text).toBe(false);

    const tools = (await mcp(f, key, "tools/list", {})).result.tools as any[];
    const create = tools.find((t) => t.name === "context_create");
    const mod = (await import("../../src/views/app-recipe.js")) as any;
    expect(typeof mod.APP_RECIPE, "APP_RECIPE lives in the same module").toBe("string");
    const recipe = mod.TASK_APP_RECIPE;
    expect(typeof recipe, "TASK_APP_RECIPE is exported from src/views/app-recipe.ts").toBe("string");
    expect(recipe.length).toBeLessThanOrEqual(400);
    expect(create.description).toContain(recipe);
    for (const literal of ["data.select", "gesture", "two-step", "no rollback"]) expect(recipe).toContain(literal);
  });

  it('EX-83 agent with a key of ed; T1 head 5: context_update {id:"nodes/tracker/fix-login", due:"2027-01-05", base_version:4} → tool error VALIDATION_FAILED with {conflict:true, current_version:5} at the top of structuredContent, and T1 is unchanged', async () => {
    const f = await buildNest(ctx);
    expect((await f.rest(ctx.u.o, "PATCH", `/nodes/${T1}`, { priority: "medium" })).status).toBe(200);
    const key = await readWriteKey(f, ctx.u.ed);
    const r = await callTool(f, key, "context_update", { id: T1, due: "2027-01-05", base_version: 4 });
    expect(r.isError).toBe(true);
    expect(r.data?.code).toBe("VALIDATION_FAILED");
    expect(typeof r.data?.message).toBe("string");
    expect(r.data?.conflict).toBe(true);
    expect(r.data?.current_version).toBe(5);
    const now = await f.node(T1);
    expect(now.version).toBe(5);
    expect(now.due).toBe("2026-12-20");
  });

  it('EX-84 agent with a key of ed; T1 v4: context_update {id:"nodes/tracker/fix-login", stage:"doing", base_version:4} → T1 tags become ["#tracker","#stage:doing","#ticket:trk-1"]', async () => {
    const f = await buildNest(ctx);
    const key = await readWriteKey(f, ctx.u.ed);
    const r = await callTool(f, key, "context_update", { id: T1, stage: "doing", base_version: 4 });
    expect(r.isError, r.text).toBe(false);
    expect((await f.node(T1)).tags).toEqual(["#tracker", "#stage:doing", "#ticket:trk-1"]);
  });

  it('EX-85 agent with a key of ed: context_board_rank {board:"b-1", key:"tag:stage::todo", order:["nodes/tracker/fix-login"]} → board b-1\'s tag:stage::todo order equals EX-34\'s merge rule applied to that order', async () => {
    const f = await buildNest(ctx);
    const key = await readWriteKey(f, ctx.u.ed);
    const { mergeRank } = (await import("../../src/nests/board-service.js")) as any;
    expect(typeof mergeRank).toBe("function");
    const stored = (await boardRanks(f))["tag:stage::todo"];
    const readable = new Set<string>([T1, "nodes/tracker/write-docs", "nodes/hr/review-salaries", "nodes/ops/rotate-keys"]); // ed reads every task
    const expected = mergeRank(stored, [T1], readable);
    const r = await callTool(f, key, "context_board_rank", { board: f.boardId, key: "tag:stage::todo", order: [T1] });
    expect(r.isError, r.text).toBe(false);
    expect((await boardRanks(f))["tag:stage::todo"]).toEqual(expected);
  });

  it('EX-86 agent with a key of rd: context_board_rank {board:"b-1", key:"tag:stage::todo", order:["nodes/tracker/fix-login"]} → tool error UNAUTHORIZED_ACTION "You need write access to rank this board.", and the ranks are unchanged', async () => {
    const f = await buildNest(ctx, { rankTodo: [T1, "nodes/tracker/write-docs"] });
    const key = await readWriteKey(f, ctx.u.rd);
    const before = await boardRanks(f);
    const r = await callTool(f, key, "context_board_rank", { board: f.boardId, key: "tag:stage::todo", order: [T1] });
    expect(r.isError).toBe(true);
    expect(r.data?.code).toBe("UNAUTHORIZED_ACTION");
    expect(r.text).toContain("You need write access to rank this board.");
    expect(await boardRanks(f)).toEqual(before);
  });
});
