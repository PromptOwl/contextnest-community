/**
 * Red team R2 (rollup 2, G1): someone outside a DM can neither learn that its
 * review exists nor decide it, on any surface. Single REST already answered
 * "not in review"; the bulk route, MCP by id and review-queue?node= did not.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: any, dana: any, mallory: any, ada: any;
let nestId: string;
let dmId: string;
const MISSING_DM = "nodes/conversations/00000000-0000-4000-8000-000000000000";

const req = (u: { apiKey: string }, method: string, path: string, body?: Record<string, unknown>) => jsonRequest(app, method, path, body, u.apiKey);
const norm = (s: string, id: string) => s.split(id).join("ID").split(encodeURIComponent(id)).join("ID");

async function mcp(u: { apiKey: string }, name: string, args: Record<string, unknown>): Promise<string> {
  const res = await app.request(`/nests/${nestId}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${u.apiKey}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const text = await res.text();
  const line = text.split("\n").find((l: string) => l.startsWith("data: "));
  const body = JSON.parse(line ? line.slice("data: ".length) : text);
  return String(body?.result?.content?.map((c: any) => c.text).join("") ?? JSON.stringify(body));
}

async function dmStatus(): Promise<string> {
  const { getDb } = await import("../src/db/client.js");
  const rows = (await getDb().all("SELECT status FROM review_requests WHERE nest_id = ? AND node_id = ?", [nestId, dmId])) as Array<{ status: string }>;
  return rows.map((r) => r.status).join(",");
}

beforeAll(async () => {
  env = setupTestEnv();
  process.env.TEAM_CHAT_ENABLED = "true";
  app = await createTestApp("key");
  owner = await registerUser(app, "priya@dmgate.test", "Priya");
  dana = await registerUser(app, "dana@dmgate.test", "Dana");
  mallory = await registerUser(app, "mallory@dmgate.test", "Mallory");
  await resetAuthRateLimit();
  ada = await registerUser(app, "ada@dmgate.test", "Ada");
  nestId = (await req(owner, "POST", "/nests", { name: "Fernhill" })).data.nest.id;
  await req(owner, "POST", `/nests/${nestId}/collaborators`, { email: dana.email, permission: "write" });
  await req(owner, "POST", `/nests/${nestId}/collaborators`, { email: mallory.email, permission: "write" });
  await req(owner, "POST", `/nests/${nestId}/collaborators`, { email: ada.email, permission: "admin" });
  const dm = await req(owner, "POST", `/nests/${nestId}/conversations`, { members: [dana.email] });
  dmId = (dm.data.conversation?.id ?? dm.data.id) as string;
  expect(dmId).toMatch(/^nodes\/conversations\//);
  await req(dana, "PATCH", `/nests/${nestId}/nodes/${dmId}`, { content: "# Private DM\n\nsalary numbers\n" });
  const sub = await req(dana, "POST", `/nests/${nestId}/nodes/${dmId}/submit-review`, { note: "pls" });
  expect(sub.status, JSON.stringify(sub.data)).toBeLessThan(300);
}, 90_000);

afterAll(() => {
  delete process.env.TEAM_CHAT_ENABLED;
  env.cleanup();
});

describe("a review of a DM, to people outside it", () => {
  it("review-queue?node= answers like a missing id (no existence or title oracle)", async () => {
    const hidden = await req(mallory, "GET", `/nests/${nestId}/review-queue?node=${encodeURIComponent(dmId)}`);
    const gone = await req(mallory, "GET", `/nests/${nestId}/review-queue?node=${encodeURIComponent(MISSING_DM)}`);
    expect(hidden.status).toBe(gone.status);
    expect(hidden.data).toEqual(gone.data);
    expect(JSON.stringify(hidden.data)).not.toContain("Dana");
  });

  it("bulk approve and reject answer like a missing id, and decide nothing", async () => {
    for (const body of [{ action: "approve" }, { action: "reject", note: "x" }]) {
      const hidden = await req(mallory, "POST", `/nests/${nestId}/review-queue/bulk`, { ...body, nodeIds: [dmId] });
      const gone = await req(mallory, "POST", `/nests/${nestId}/review-queue/bulk`, { ...body, nodeIds: [MISSING_DM] });
      expect(norm(JSON.stringify(hidden.data), dmId), body.action).toBe(norm(JSON.stringify(gone.data), MISSING_DM));
    }
    expect(await dmStatus()).toBe("pending");
  });

  it("a nest admin outside the DM cannot decide it by bulk or MCP, and learns nothing", async () => {
    const bulk = await req(ada, "POST", `/nests/${nestId}/review-queue/bulk`, { action: "approve", nodeIds: [dmId] });
    expect(bulk.data.succeeded).toBe(0);
    const rej = await mcp(ada, "context_reject", { id: dmId, note: "no" });
    const appr = await mcp(ada, "context_approve", { id: dmId });
    for (const out of [rej, appr]) {
      expect(out).not.toContain("Dana");
      expect(out).not.toMatch(/^(Approved|Rejected)/);
    }
    expect(await dmStatus()).toBe("pending");
  });

  it("a nest admin outside the DM gets the missing-id answer from REST approve and reject", async () => {
    for (const [action, body] of [["approve", {}], ["reject", { note: "no" }]] as const) {
      const hidden = await req(ada, "POST", `/nests/${nestId}/nodes/${dmId}/${action}`, body);
      const gone = await req(ada, "POST", `/nests/${nestId}/nodes/${MISSING_DM}/${action}`, body);
      expect(hidden.status, action).toBe(gone.status);
      expect(norm(JSON.stringify(hidden.data), dmId), action).toBe(norm(JSON.stringify(gone.data), MISSING_DM));
    }
    expect(await dmStatus()).toBe("pending");
  });
});
