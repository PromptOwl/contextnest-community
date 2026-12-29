import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";

// Red team 2026-12-07, M2 (PO-1721): REST submit-review had no edit check, and
// the file alignment added for review status drift ran before any check, so a
// read-only viewer could flip a rejected file to "in review". REST and MCP
// now ask one shared question (submitReviewVerdict) before anything is written.

beforeEach(() => {
  setupTestEnv();
  process.env.TEAM_CHAT_ENABLED = "true";
});
afterEach(() => {
  delete process.env.TEAM_CHAT_ENABLED;
});

async function setup() {
  const app = await createTestApp("key");
  const owner = await registerUser(app, "priya@fernhill.test", "Priya");
  const editor = await registerUser(app, "dana@fernhill.test", "Dana");
  const viewer = await registerUser(app, "vic@fernhill.test", "Vic");
  const nest = await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, owner.apiKey);
  const nestId = nest.data.nest.id as string;
  await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { stewardship_enabled: true }, owner.apiKey);
  await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: editor.email, permission: "write" }, owner.apiKey);
  await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: viewer.email, permission: "read" }, owner.apiKey);
  const created = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Pricing page", content: "# Pricing\n\nbody", status: "draft" }, editor.apiKey);
  const nodeId = created.data.node.id as string;
  return { app, owner, editor, viewer, nestId, nodeId };
}

// PO-1568: a viewer never sees a never-approved draft, so publish v1 first.
async function publish(s: Awaited<ReturnType<typeof setup>>) {
  await jsonRequest(s.app, "POST", `/nests/${s.nestId}/nodes/${s.nodeId}/submit-review`, {}, s.editor.apiKey);
  const ok = await jsonRequest(s.app, "POST", `/nests/${s.nestId}/nodes/${s.nodeId}/approve`, {}, s.owner.apiKey);
  expect(ok.status, JSON.stringify(ok.data)).toBeLessThan(300);
}

async function fileStatus(nestId: string, nodeId: string): Promise<string> {
  const { engineCache } = await import("../src/nodes/engine.js");
  const { storage } = await engineCache.get(nestId);
  return String((await storage.readDocument(nodeId)).frontmatter.status);
}

async function markFileRejected(nestId: string, nodeId: string) {
  const { engineCache } = await import("../src/nodes/engine.js");
  const { storage } = await engineCache.get(nestId);
  await storage.patchFrontmatter(await storage.readDocument(nodeId), { status: "rejected" as any });
}

async function pendingReviews(nestId: string, nodeId: string): Promise<number> {
  const { getDb } = await import("../src/db/client.js");
  const row = (await getDb().get("SELECT COUNT(*) AS n FROM review_requests WHERE nest_id = ? AND node_id = ? AND status = 'pending'", [nestId, nodeId])) as { n: number };
  return Number(row.n);
}

async function callTool(app: any, nestId: string, apiKey: string, name: string, args: Record<string, unknown>): Promise<string> {
  const res = await app.request(`/nests/${nestId}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const ct = res.headers.get("content-type") || "";
  const body = ct.includes("application/json")
    ? await res.json()
    : JSON.parse((await res.text()).split("\n").find((l: string) => l.startsWith("data: "))!.slice(6));
  if (body.error) return JSON.stringify(body.error);
  return body.result.content.map((c: any) => c.text).join("");
}

describe("submit for review asks one edit question, before any file write (PO-1721)", () => {
  it("EX-1 a viewer's REST submit is refused and writes nothing", async () => {
    const s = await setup();
    const { app, viewer, nestId, nodeId } = s;
    await publish(s);
    await markFileRejected(nestId, nodeId);
    const res = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/submit-review`, {}, viewer.apiKey);
    expect(res.status, JSON.stringify(res.data)).toBe(403);
    expect(await fileStatus(nestId, nodeId)).toBe("rejected");
    expect(await pendingReviews(nestId, nodeId)).toBe(0);
  });

  it("EX-2 an editor's REST submit works as before", async () => {
    const { app, editor, nestId, nodeId } = await setup();
    const res = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/submit-review`, {}, editor.apiKey);
    expect(res.status, JSON.stringify(res.data)).toBe(201);
    expect(await pendingReviews(nestId, nodeId)).toBe(1);
  });

  it("EX-12 an editor's read-only key is refused and opens no review (PO-697)", async () => {
    const { app, editor, nestId, nodeId } = await setup();
    const ro = await jsonRequest(app, "POST", "/auth/keys", { label: "ro-submit", nest_id: nestId, capability: "read" }, editor.apiKey);
    expect(ro.data.api_key, JSON.stringify(ro.data)).toBeTruthy();
    const res = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/submit-review`, {}, ro.data.api_key);
    expect(res.status).toBe(403);
    expect(res.data.capability).toBe("read");
    expect(await fileStatus(nestId, nodeId)).toBe("draft");
    expect(await pendingReviews(nestId, nodeId)).toBe(0);
  });

  it("EX-4 a document the caller cannot read answers like one that does not exist", async () => {
    const { app, owner, editor, viewer, nestId } = await setup();
    const dm = await jsonRequest(app, "POST", `/nests/${nestId}/conversations`, { members: [editor.email] }, owner.apiKey);
    expect(dm.status, JSON.stringify(dm.data)).toBeLessThan(300);
    const dmId = (dm.data.conversation?.id ?? dm.data.id) as string;
    expect(dmId).toMatch(/^nodes\/conversations\//);
    const missing = "nodes/conversations/00000000-0000-4000-8000-000000000000";
    const hidden = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${dmId}/submit-review`, {}, viewer.apiKey);
    const gone = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${missing}/submit-review`, {}, viewer.apiKey);
    expect(hidden.status).toBe(gone.status);
    expect(JSON.stringify(hidden.data).split(dmId).join("ID")).toBe(JSON.stringify(gone.data).split(missing).join("ID"));
    expect(await pendingReviews(nestId, dmId)).toBe(0);
  });

  it("EX-5 the MCP twin refuses a viewer with the same reason, and writes nothing", async () => {
    const s = await setup();
    const { app, viewer, nestId, nodeId } = s;
    await publish(s);
    await markFileRejected(nestId, nodeId);
    const rest = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/submit-review`, {}, viewer.apiKey);
    const mcp = await callTool(app, nestId, viewer.apiKey, "context_submit_review", { id: nodeId });
    expect(mcp).toMatch(/permission/i);
    expect(mcp).toContain(String(rest.data.error).split(": ").pop());
    expect(await fileStatus(nestId, nodeId)).toBe("rejected");
    expect(await pendingReviews(nestId, nodeId)).toBe(0);
  });
});
