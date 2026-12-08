/**
 * PO-1557: register an agent in one obvious place. The screens reuse
 * POST /nests/:id/agents; these are the server rows the new entry points
 * rely on: who may register (EX-3) and a name that is taken (EX-4).
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let misha: { apiKey: string; email: string };
let dana: { apiKey: string; email: string };
let vic: { apiKey: string; email: string };
let alex: { apiKey: string; email: string };
let nestId: string;

beforeAll(async () => {
  process.env.FEATURE_WORKFLOW_PLANE = "true";
  env = setupTestEnv();
  app = await createTestApp("key");
  misha = await registerUser(app, "misha@fernhill.test", "Misha");
  dana = await registerUser(app, "dana@fernhill.test", "Dana");
  await resetAuthRateLimit();
  vic = await registerUser(app, "vic@fernhill.test", "Vic");
  await resetAuthRateLimit();
  alex = await registerUser(app, "alex@fernhill.test", "Alex");
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, misha.apiKey)).data.nest.id;
  for (const [email, permission] of [[dana.email, "write"], [vic.email, "read"], [alex.email, "admin"]]) {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email, permission }, misha.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  }
});

afterAll(async () => {
  delete process.env.FEATURE_WORKFLOW_PLANE;
  await env.cleanup();
});

describe("po-1557 register an agent", () => {
  it("EX-1: the owner registers Grok as an agent document in agents/", async () => {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/agents`, { name: "Grok", runtime: "grok", description: "Research agent." }, misha.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect(r.data).toMatchObject({ node_id: "nodes/agents/grok", created: true });
  });

  it("EX-1: an admin who is not the owner registers too", async () => {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/agents`, { name: "Muse", runtime: "muse" }, alex.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    expect(r.data).toMatchObject({ node_id: "nodes/agents/muse", created: true });
  });

  it("EX-3 (denied): Vic (viewer) is refused, and told who can", async () => {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/agents`, { name: "Vic bot" }, vic.apiKey);
    expect(r.status).toBe(403);
    // A viewer is stopped by the nest's write gate, which names who can grant it.
    expect(r.data.error).toMatch(/nest owner or an admin/);
  });

  it("EX-3 (denied): Dana (editor) is refused too: registering is owner or admin", async () => {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/agents`, { name: "Dana bot" }, dana.apiKey);
    expect(r.status).toBe(403);
    expect(r.data.error).toMatch(/owner or admin of this nest/);
  });

  it("EX-4: the name is taken: no second agent; the answer says it is already registered", async () => {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/agents`, { name: "Grok" }, misha.apiKey);
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ node_id: "nodes/agents/grok", created: false, owner: misha.email });
    const list = await jsonRequest(app, "GET", `/nests/${nestId}/nodes?type=agent`, undefined, misha.apiKey);
    const ids = (list.data.nodes ?? []).map((n: any) => n.id).filter((id: string) => id.startsWith("nodes/agents/grok"));
    expect(ids).toEqual(["nodes/agents/grok"]);
  });
});
