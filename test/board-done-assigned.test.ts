/**
 * Board follow-ups (CU-wdqcq03xn2): "done" columns stamp completed_at,
 * assignment notifies the assignee and lands in My Work, and board configs
 * accept the assignee/priority groupings and swimlanes.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: any, ann: any;
let nestId: string;

const create = (u: any, body: Record<string, unknown>) =>
  jsonRequest(app, "POST", `/nests/${nestId}/nodes`, body, u.apiKey);
const patch = (u: any, slug: string, body: Record<string, unknown>) =>
  jsonRequest(app, "PATCH", `/nests/${nestId}/nodes/nodes/${slug}`, body, u.apiKey);
const get = async (slug: string) =>
  (await jsonRequest(app, "GET", `/nests/${nestId}/nodes/nodes/${slug}`, undefined, owner.apiKey)).data.node;

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  owner = await registerUser(app, "owner@acme.com", "Owner");
  ann = await registerUser(app, "ann@acme.com", "Ann");
  const { data } = await jsonRequest(app, "POST", "/nests", { name: "Launch" }, owner.apiKey);
  nestId = data.nest.id;
  await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: ann.email, permission: "write" }, owner.apiKey);
}, 60_000);

afterAll(() => env.cleanup());

describe("done columns", () => {
  it("default done tag is 'done'", async () => {
    const { data } = await jsonRequest(app, "GET", `/nests/${nestId}/settings`, undefined, owner.apiKey);
    expect(data.done_tags).toEqual(["done"]);
  });

  it("moving a task into a done column stamps completed_at; out of it clears it", async () => {
    await create(owner, { title: "ship", content: "x", type: "task", tags: ["doing"] });
    expect((await get("ship")).completed_at).toBeUndefined();
    await patch(owner, "ship", { tags: ["done"] });
    const done = await get("ship");
    expect(Date.parse(done.completed_at)).not.toBeNaN();
    await patch(owner, "ship", { tags: ["doing"] });
    expect((await get("ship")).completed_at).toBeUndefined();
  });

  it("a task created straight into a done column is completed", async () => {
    await create(owner, { title: "already", content: "x", type: "task", tags: ["done"] });
    expect(Date.parse((await get("already")).completed_at)).not.toBeNaN();
  });

  it("an admin can choose the done tags", async () => {
    const r = await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { done_tags: ["shipped", "#Wontfix"] }, owner.apiKey);
    expect(r.data.done_tags).toEqual(["shipped", "wontfix"]);
    await create(owner, { title: "won", content: "x", type: "task", tags: ["doing"] });
    await patch(owner, "won", { tags: ["shipped"] });
    expect(Date.parse((await get("won")).completed_at)).not.toBeNaN();
    // A writer can't change nest settings.
    expect((await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { done_tags: ["x"] }, ann.apiKey)).status).toBe(403);
  });
});

describe("done columns on a board grouped by a tag namespace", () => {
  let sid: string;
  const inNest = (method: string, path: string, body?: Record<string, unknown>) =>
    jsonRequest(app, method, `/nests/${sid}${path}`, body, owner.apiKey);
  const assignedTo = async () =>
    (await jsonRequest(app, "GET", "/me/work", undefined, ann.apiKey)).data.assigned
      .filter((a: any) => a.nest_id === sid)
      .map((a: any) => a.node_id);
  const task = (title: string, tags: string[]) =>
    inNest("POST", "/nodes", { title, content: "x", type: "task", tags, assignee: ann.email });
  const node = async (slug: string) => (await inNest("GET", `/nodes/nodes/${slug}`)).data.node;

  beforeAll(async () => {
    const { data } = await jsonRequest(app, "POST", "/nests", { name: "Staged" }, owner.apiKey);
    sid = data.nest.id;
    await inNest("POST", "/collaborators", { email: ann.email, permission: "write" });
    await inNest("POST", "/boards", { name: "Board", config: { dimension: "tag", tagNamespace: "stage" } });
  });

  it("moving into stage:done stamps completed_at; out of it clears it", async () => {
    await task("move-me", ["stage:backlog"]);
    await inNest("PATCH", "/nodes/nodes/move-me", { tags: ["stage:done"] });
    expect(Date.parse((await node("move-me")).completed_at)).not.toBeNaN();
    expect(await assignedTo()).not.toContain("nodes/move-me");
    await inNest("PATCH", "/nodes/nodes/move-me", { tags: ["stage:backlog"] });
    expect((await node("move-me")).completed_at).toBeUndefined();
    expect(await assignedTo()).toContain("nodes/move-me");
  });

  it("a task created straight into stage:done is completed", async () => {
    await task("born-done", ["stage:done"]);
    expect(Date.parse((await node("born-done")).completed_at)).not.toBeNaN();
  });

  it("a done task that was never stamped (import, sync) still leaves My Work", async () => {
    await task("imported", ["stage:done"]);
    const { getDb } = await import("../src/db/client.js");
    const db = getDb();
    const row = (await db.get(
      "SELECT frontmatter_json FROM node_index WHERE nest_id = ? AND node_id = ?",
      [sid, "nodes/imported"],
    )) as { frontmatter_json: string };
    const fm = JSON.parse(row.frontmatter_json);
    delete fm.metadata.completed_at;
    await db.run(
      "UPDATE node_index SET frontmatter_json = ? WHERE nest_id = ? AND node_id = ?",
      [JSON.stringify(fm), sid, "nodes/imported"],
    );
    expect(await assignedTo()).not.toContain("nodes/imported");
  });

  it("a done-looking tag outside the board's namespace doesn't complete a task", async () => {
    await task("qa-label", ["stage:backlog", "qa:done"]);
    expect((await node("qa-label")).completed_at).toBeUndefined();
    expect(await assignedTo()).toContain("nodes/qa-label");
  });

  it("a stage:done blocker no longer counts as open", async () => {
    await task("blocker", ["stage:backlog"]);
    await task("blocked", ["stage:backlog"]);
    await inNest("POST", "/nodes/nodes/blocked/relations", { type: "blocked_by", node: "nodes/blocker" });
    expect((await node("blocked")).open_blockers).toBe(1);
    await inNest("PATCH", "/nodes/nodes/blocker", { tags: ["stage:done"] });
    expect((await node("blocked")).open_blockers).toBeUndefined();
  });
});

describe("assignment → inbox + My Work", () => {
  it("assigning Ann notifies her, links the card, and lists it under assigned", async () => {
    await create(owner, { title: "write-copy", content: "x", type: "task", tags: ["doing"], due: "2026-10-31" });
    await patch(owner, "write-copy", { assignee: ann.email });
    const { data } = await jsonRequest(app, "GET", "/me/work", undefined, ann.apiKey);
    const n = data.notifications.find((x: any) => x.kind === "assigned");
    expect(n.message).toMatch(/assigned you "write-copy"/);
    expect(n.node_id).toBe("nodes/write-copy");
    const a = data.assigned.find((x: any) => x.node_id === "nodes/write-copy");
    expect(a).toMatchObject({ nest_id: nestId, title: "write-copy", due: "2026-10-31", type: "task" });
  });

  it("self-assignment is silent; completed cards drop out of assigned", async () => {
    await create(ann, { title: "mine", content: "x", type: "task", tags: ["doing"], assignee: ann.email });
    let { data } = await jsonRequest(app, "GET", "/me/work", undefined, ann.apiKey);
    expect(data.notifications.filter((x: any) => x.node_id === "nodes/mine")).toHaveLength(0);
    expect(data.assigned.some((x: any) => x.node_id === "nodes/mine")).toBe(true);
    await patch(ann, "mine", { tags: ["shipped"] });
    ({ data } = await jsonRequest(app, "GET", "/me/work", undefined, ann.apiKey));
    expect(data.assigned.some((x: any) => x.node_id === "nodes/mine")).toBe(false);
  });

  it("matches an assignee written with different casing (file sync, import)", async () => {
    await create(owner, { title: "cased", content: "x", type: "task", tags: ["doing"], assignee: ann.email });
    // A write path that skips the API (file sync, git push, import) can leave
    // the stored email as typed. Simulate it on the index mirror My Work reads.
    const { getDb } = await import("../src/db/client.js");
    const db = getDb();
    const row = (await db.get(
      "SELECT frontmatter_json FROM node_index WHERE nest_id = ? AND node_id = ?",
      [nestId, "nodes/cased"],
    )) as { frontmatter_json: string };
    const cased = row.frontmatter_json.replace(ann.email, "Ann@Acme.com");
    expect(cased).not.toBe(row.frontmatter_json); // the rewrite actually landed
    await db.run(
      "UPDATE node_index SET frontmatter_json = ? WHERE nest_id = ? AND node_id = ?",
      [cased, nestId, "nodes/cased"],
    );
    const { data } = await jsonRequest(app, "GET", "/me/work", undefined, ann.apiKey);
    expect(data.assigned.some((x: any) => x.node_id === "nodes/cased")).toBe(true);
  });

  it("someone else's assignments don't show up", async () => {
    const { data } = await jsonRequest(app, "GET", "/me/work", undefined, owner.apiKey);
    expect(data.assigned.some((x: any) => x.node_id === "nodes/write-copy")).toBe(false);
  });
});

describe("My Work tasks: finished by tag, and the done filter", () => {
  it("a task in a done tag leaves assigned even without a completion stamp; assigned_done=1 brings it back marked done", async () => {
    // Open when it is made, so no completed_at is ever written …
    await create(owner, { title: "parked-task", content: "x", type: "task", tags: ["parked", "stage:review"], assignee: ann.email });
    let { data } = await jsonRequest(app, "GET", "/me/work", undefined, ann.apiKey);
    expect(data.assigned.find((x: any) => x.node_id === "nodes/parked-task").tags).toEqual(
      expect.arrayContaining(["parked", "stage:review"]),
    );
    // … then the nest decides "parked" means done.
    await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { done_tags: ["parked"] }, owner.apiKey);
    ({ data } = await jsonRequest(app, "GET", "/me/work", undefined, ann.apiKey));
    expect(data.assigned.some((x: any) => x.node_id === "nodes/parked-task")).toBe(false);
    ({ data } = await jsonRequest(app, "GET", "/me/work?assigned_done=1", undefined, ann.apiKey));
    const done = data.assigned.find((x: any) => x.node_id === "nodes/parked-task");
    expect(done).toMatchObject({ done: true });
    // Open work still comes first.
    const firstDone = data.assigned.findIndex((x: any) => x.done);
    expect(data.assigned.slice(firstDone).every((x: any) => x.done)).toBe(true);
  });

  it("open tasks carry tags and no done flag", async () => {
    const { data } = await jsonRequest(app, "GET", "/me/work", undefined, ann.apiKey);
    const open = data.assigned.find((x: any) => x.node_id === "nodes/write-copy");
    expect(open.tags).toContain("doing");
    expect(open.done).toBeUndefined();
  });
});

describe("board config: groupings and swimlanes", () => {
  it("accepts assignee/priority columns, swimlanes and hide-done; rejects junk", async () => {
    const ok = await jsonRequest(app, "POST", `/nests/${nestId}/boards`, {
      name: "By person",
      config: { dimension: "assignee", swimlane: "priority", hideDoneAfterDays: 14 },
    }, owner.apiKey);
    expect(ok.status).toBe(201);
    expect(ok.data.board.config).toMatchObject({ dimension: "assignee", swimlane: "priority", hideDoneAfterDays: 14 });
    const bad = await jsonRequest(app, "POST", `/nests/${nestId}/boards`, {
      name: "Bad", config: { dimension: "tag", swimlane: "mood" },
    }, owner.apiKey);
    expect(bad.status).toBe(400);
  });
});

describe("assignment on a governed document", () => {
  it("doesn't notify while the assignment is only a draft", async () => {
    const { mkdirSync, writeFileSync } = await import("fs");
    const { join } = await import("path");
    const ed = await registerUser(app, "ed@acme.com", "Ed");
    const { data } = await jsonRequest(app, "POST", "/nests", { name: "Policies" }, owner.apiKey);
    const gid = data.nest.id;
    for (const u of [ann, ed]) {
      await jsonRequest(app, "POST", `/nests/${gid}/collaborators`, { email: u.email, permission: "write" }, owner.apiKey);
    }
    await jsonRequest(app, "PATCH", `/nests/${gid}/settings`, { stewardship_enabled: true, allow_self_approve: false }, owner.apiKey);
    mkdirSync(join(env.dataDir, "nests", gid), { recursive: true });
    writeFileSync(join(env.dataDir, "nests", gid, "stewards.yaml"), `version: 1\nnest:\n  - email: ${ed.email}, role: editor\n`);
    await jsonRequest(app, "POST", `/nests/${gid}/stewards/sync`, {}, owner.apiKey);

    // Assigned on create and on edit — both land as drafts for review.
    await jsonRequest(app, "POST", `/nests/${gid}/nodes`, { title: "policy", content: "x", assignee: ann.email }, ed.apiKey);
    await jsonRequest(app, "POST", `/nests/${gid}/nodes`, { title: "rules", content: "y" }, owner.apiKey);
    await jsonRequest(app, "PATCH", `/nests/${gid}/nodes/nodes/rules`, { assignee: ann.email }, ed.apiKey);

    const work = (await jsonRequest(app, "GET", "/me/work", undefined, ann.apiKey)).data;
    expect(work.notifications.filter((x: any) => x.kind === "assigned" && x.nest_id === gid)).toHaveLength(0);
  });
});

describe("assigned list past the cap", () => {
  it("keeps the soonest-due cards when there are more than 100", async () => {
    const { data } = await jsonRequest(app, "POST", "/nests", { name: "Backlog" }, owner.apiKey);
    const bid = data.nest.id;
    await jsonRequest(app, "POST", `/nests/${bid}/collaborators`, { email: ann.email, permission: "write" }, owner.apiKey);
    const add = (title: string, due: string) =>
      jsonRequest(app, "POST", `/nests/${bid}/nodes`, { title, content: "x", type: "task", assignee: ann.email, due }, owner.apiKey);
    for (let i = 0; i < 100; i++) await add(`later-${i}`, "2027-12-31");
    // Indexed last, so a cap applied before sorting would drop it.
    await add("urgent", "2020-01-01");
    const work = (await jsonRequest(app, "GET", "/me/work", undefined, ann.apiKey)).data;
    expect(work.assigned).toHaveLength(100);
    expect(work.assigned[0].title).toBe("urgent");
  }, 60_000);

  it("the Done filter adds at most 50 finished tasks, without pushing open ones off", async () => {
    const { data } = await jsonRequest(app, "POST", "/nests", { name: "Finished" }, owner.apiKey);
    const fid = data.nest.id;
    await jsonRequest(app, "POST", `/nests/${fid}/collaborators`, { email: ann.email, permission: "write" }, owner.apiKey);
    for (let i = 0; i < 50; i++) {
      await jsonRequest(app, "POST", `/nests/${fid}/nodes`, { title: `shipped-${i}`, content: "x", type: "task", tags: ["done"], assignee: ann.email }, owner.apiKey);
    }
    const work = (await jsonRequest(app, "GET", "/me/work?assigned_done=1", undefined, ann.apiKey)).data;
    expect(work.assigned.filter((x: any) => x.done)).toHaveLength(50);
    expect(work.assigned.filter((x: any) => !x.done)).toHaveLength(100);
  }, 60_000);
});
