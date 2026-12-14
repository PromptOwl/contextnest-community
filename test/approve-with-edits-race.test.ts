/**
 * Edit & publish publishes the reviewer's edit, never an author save that lands
 * between that edit and the approve (#768 review, R2-F7). The mock makes the
 * author's save land in exactly that gap.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";

const race = vi.hoisted(() => ({ author: null as string | null }));

vi.mock("../src/nodes/service.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/nodes/service.js")>();
  return {
    ...real,
    updateNode: async (...args: Parameters<typeof real.updateNode>) => {
      const out = await real.updateNode(...args);
      const [nestId, nodeId, , , opts] = args;
      if (race.author && (opts as { reviewerEdit?: boolean } | undefined)?.reviewerEdit) {
        const author = race.author;
        race.author = null;
        await real.updateNode(nestId, nodeId, { content: "author's late save" }, author);
      }
      return out;
    },
  };
});

type User = { apiKey: string; userId: string; email: string };
let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: User;
let alice: User;
let nestId: string;

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  owner = await registerUser(app, "owner@acme.com", "Owner");
  alice = await registerUser(app, "alice@acme.com", "Alice");
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Nest" }, owner.apiKey)).data.nest.id;
  await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { stewardship_enabled: true }, owner.apiKey);
  const r = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: alice.email, permission: "write" }, owner.apiKey);
  expect(r.status).toBeLessThan(300);
});

afterAll(() => env.cleanup());

describe("POST /approve-with-edits", () => {
  it("an author save after the reviewer's edit is not published: 409, still pending", async () => {
    const base = `/nests/${nestId}/nodes`;
    expect((await jsonRequest(app, "POST", base, { title: "race", content: "draft" }, alice.apiKey)).status).toBe(201);
    expect((await jsonRequest(app, "POST", `${base}/nodes/race/submit-review`, {}, alice.apiKey)).status).toBe(201);

    race.author = alice.email;
    const res = await jsonRequest(app, "POST", `${base}/nodes/race/approve-with-edits`, { content: "reviewer text" }, owner.apiKey);
    expect(race.author, "the author's save ran").toBeNull();
    expect(res.status).toBe(409);
    expect(res.data.code).toBe("version_changed");

    const node = await jsonRequest(app, "GET", `${base}/nodes/race`, undefined, alice.apiKey);
    expect(node.data.node.status).toBe("pending_review");
    expect(node.data.node.content ?? node.data.node.body).toContain("author's late save");
  });
});
