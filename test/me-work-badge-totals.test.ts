/**
 * PO-1679: the My Work count reads `/me/work?limit=1`, and an explicit limit
 * caps every section (AC-AX-02). So the count must come from totals the
 * server works out before the cap, not from the length of one-row lists.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: any, ann: any;
let nestId: string;
let hiddenNest: string;

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  owner = await registerUser(app, "owner@fernhill.test", "Owner");
  ann = await registerUser(app, "ann@fernhill.test", "Ann");
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, owner.apiKey)).data.nest.id;
  await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: ann.email, permission: "write" }, owner.apiKey);
  // Three open tasks for Ann: three "assigned you" notices come with them.
  for (const t of ["one", "two", "three"]) {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: `Task ${t}`, content: "x", type: "task", assignee: ann.email }, owner.apiKey);
    expect(r.status).toBe(201);
  }
  // Notices not about an assigned task: being added to Fernhill (above) and to Partner.
  const other = (await jsonRequest(app, "POST", "/nests", { name: "Partner" }, owner.apiKey)).data.nest.id;
  await jsonRequest(app, "POST", `/nests/${other}/collaborators`, { email: ann.email, permission: "read" }, owner.apiKey);
  // A nest Ann cannot read, with a task naming her (EX-5).
  hiddenNest = (await jsonRequest(app, "POST", "/nests", { name: "Private" }, owner.apiKey)).data.nest.id;
  await jsonRequest(app, "POST", `/nests/${hiddenNest}/nodes`, { title: "Secret task", content: "x", type: "task", assignee: ann.email }, owner.apiKey);
}, 60_000);

afterAll(() => env.cleanup());

describe("PO-1679 the My Work totals the count is made of", () => {
  it("EX-1 counts every open assigned task, not just the one row a limit=1 read returns", async () => {
    const { status, data } = await jsonRequest(app, "GET", "/me/work?limit=1", undefined, ann.apiKey);
    expect(status).toBe(200);
    expect(data.assigned.length).toBe(1);
    expect(data.assigned_open_total).toBe(3);
  });

  it("EX-2 counts unread notices once: an 'assigned you' notice for a task already counted is not counted again", async () => {
    const full = (await jsonRequest(app, "GET", "/me/work", undefined, ann.apiKey)).data;
    const kinds = full.notifications.map((n: any) => n.kind).sort();
    // Added to Fernhill and to Partner: two invite notices, plus one per task.
    expect(kinds).toEqual(["assigned", "assigned", "assigned", "nest_invite", "nest_invite"]);
    const { data } = await jsonRequest(app, "GET", "/me/work?limit=1", undefined, ann.apiKey);
    expect(data.notifications.length).toBe(1);
    expect(data.notifications_unread_total).toBe(2);
  });

  it("EX-5 (hidden) a task in a nest Ann cannot read is in no total", async () => {
    const full = (await jsonRequest(app, "GET", "/me/work", undefined, ann.apiKey)).data;
    expect(full.assigned.some((a: any) => a.nest_id === hiddenNest)).toBe(false);
    expect(full.notifications.some((n: any) => n.nest_id === hiddenNest)).toBe(false);
    expect(full.assigned_open_total).toBe(3);
  });

  it("the totals stay with the full answer only: a sections read leaves them out", async () => {
    const { data } = await jsonRequest(app, "GET", "/me/work?sections=mentions", undefined, ann.apiKey);
    expect(data.assigned_open_total).toBeUndefined();
    expect(data.notifications_unread_total).toBeUndefined();
  });
});
