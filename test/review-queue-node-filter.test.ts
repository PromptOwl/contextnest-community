/**
 * GET /nests/:id/review-queue?node=<id> — one document's pending request.
 *
 * My Work's review pane used to load the nest's first page of 50 (priority
 * order) and look for the clicked document in it; past the first 50 it said
 * "This change is no longer waiting for review" for a change that was waiting.
 * The pane now asks the same route for its one document (PO-1686).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: { apiKey: string };
let author: { apiKey: string };
let outsider: { apiKey: string };
let nestId: string;
const ids: string[] = [];

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  owner = await registerUser(app, "owner@nodefilter.test", "Owner");
  author = await registerUser(app, "author@nodefilter.test", "Author");
  outsider = await registerUser(app, "outsider@nodefilter.test", "Outsider");
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Busy queue" }, owner.apiKey)).data.nest.id;
  for (let i = 0; i < 60; i++) {
    const res = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: `Doc ${i}`, content: `# Doc ${i}\n` }, owner.apiKey);
    ids.push(res.data.node.id);
  }
  await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: "author@nodefilter.test", permission: "write" }, owner.apiKey);
  await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { stewardship_enabled: true, allow_self_approve: true }, owner.apiKey);
  const vis = await jsonRequest(app, "PATCH", `/nests/${nestId}/visibility`, { visibility: "public", acknowledge_public: true }, owner.apiKey);
  expect(vis.status).toBe(200);
  // The first 55 are urgent, the last five normal: a normal one sorts past the first page of 50.
  for (let i = 0; i < 60; i++) {
    await jsonRequest(app, "PATCH", `/nests/${nestId}/nodes/${ids[i]}`, { content: `# Doc ${i}\n\nedited\n` }, author.apiKey);
    const sub = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${ids[i]}/submit-review`, { priority: i < 55 ? "urgent" : "normal" }, author.apiKey);
    expect(sub.status).toBeLessThan(300);
  }
}, 180_000);

afterAll(() => env.cleanup());

describe("review-queue ?node=", () => {
  it("EX-4: without node, the first page is the urgent 50 (the clicked one is not on it)", async () => {
    const { data } = await jsonRequest(app, "GET", `/nests/${nestId}/review-queue`, undefined, owner.apiKey);
    expect(data.total).toBe(60);
    expect(data.requests).toHaveLength(50);
    expect(data.requests.some((r: any) => r.nodeId === ids[57])).toBe(false);
  });

  it("EX-1: with node, it returns that document's pending request, reviewable", async () => {
    const { status, data } = await jsonRequest(app, "GET", `/nests/${nestId}/review-queue?node=${encodeURIComponent(ids[57])}`, undefined, owner.apiKey);
    expect(status).toBe(200);
    expect(data.total).toBe(1);
    expect(data.requests).toHaveLength(1);
    expect(data.requests[0].nodeId).toBe(ids[57]);
    expect(data.requests[0].canReview).toBe(true);
    expect(data.requests[0].title).toBe("Doc 57");
  });

  it("EX-2: a document with no pending review returns nothing", async () => {
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${ids[58]}/approve`, {}, owner.apiKey);
    const { data } = await jsonRequest(app, "GET", `/nests/${nestId}/review-queue?node=${encodeURIComponent(ids[58])}`, undefined, owner.apiKey);
    expect(data.requests).toEqual([]);
    expect(data.total).toBe(0);
  });

  it("EX-3: a public reader cannot read someone else's request by naming the node", async () => {
    // The outsider really is a public reader: the nest opens for them.
    expect((await jsonRequest(app, "GET", `/nests/${nestId}`, undefined, outsider.apiKey)).status).toBe(200);
    const { status, data } = await jsonRequest(app, "GET", `/nests/${nestId}/review-queue?node=${encodeURIComponent(ids[57])}`, undefined, outsider.apiKey);
    expect(status).toBe(200);
    expect(data.requests).toEqual([]);
    expect(data.total).toBe(0);
  });

  it("EX-5: an empty node filter is no filter (the nest queue)", async () => {
    const { data } = await jsonRequest(app, "GET", `/nests/${nestId}/review-queue?node=`, undefined, owner.apiKey);
    expect(data.requests).toHaveLength(50);
  });
});
