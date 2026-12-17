import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";

// Red team 2026-12-07, M3 (PO-1722): context_approve / context_reject (and
// the REST decision routes) answered differently for a document the caller
// cannot read and for one that does not exist, so they told a caller that a
// private channel, a DM or an unpublished document existed and whether a
// review was waiting on it. Unreadable now answers exactly like missing.

beforeEach(() => {
  setupTestEnv();
  process.env.TEAM_CHAT_ENABLED = "true";
});
afterEach(() => {
  delete process.env.TEAM_CHAT_ENABLED;
});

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

const MISSING_DM = "nodes/conversations/00000000-0000-4000-8000-000000000000";
const same = (a: string, idA: string, b: string, idB: string) => expect(a.split(idA).join("ID")).toBe(b.split(idB).join("ID"));

async function chatNest() {
  const app = await createTestApp("key");
  const owner = await registerUser(app, "priya@fernhill.test", "Priya");
  const dana = await registerUser(app, "dana@fernhill.test", "Dana");
  const mallory = await registerUser(app, "mallory@fernhill.test", "Mallory");
  const nest = await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, owner.apiKey);
  const nestId = nest.data.nest.id as string;
  for (const u of [dana, mallory]) {
    await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: u.email, permission: "write" }, owner.apiKey);
  }
  const dm = await jsonRequest(app, "POST", `/nests/${nestId}/conversations`, { members: [dana.email] }, owner.apiKey);
  const dmId = (dm.data.conversation?.id ?? dm.data.id) as string;
  expect(dmId).toMatch(/^nodes\/conversations\//);
  return { app, owner, dana, mallory, nestId, dmId };
}

/** A public nest with an unpublished draft in review: a signed-in outsider reads the nest, not the draft. */
async function publicNestWithHiddenDraft() {
  const app = await createTestApp("key");
  const owner = await registerUser(app, "priya@fernhill.test", "Priya");
  const outsider = await registerUser(app, "mallory@outside.test", "Mallory");
  const nest = await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, owner.apiKey);
  const nestId = nest.data.nest.id as string;
  await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { stewardship_enabled: true }, owner.apiKey);
  const created = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Layoff plan", content: "secret", status: "draft" }, owner.apiKey);
  const nodeId = created.data.node.id as string;
  const sub = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/submit-review`, {}, owner.apiKey);
  expect(sub.status, JSON.stringify(sub.data)).toBe(201);
  const vis = await jsonRequest(app, "PATCH", `/nests/${nestId}/visibility`, { visibility: "public", acknowledge_public: true }, owner.apiKey);
  expect(vis.status, JSON.stringify(vis.data)).toBeLessThan(300);
  return { app, owner, outsider, nestId, nodeId };
}

describe("a document the caller cannot read answers like a missing one (PO-1722)", () => {
  it("EX-1 MCP approve and reject by id: a DM the caller is not in reads as not found", async () => {
    const { app, mallory, nestId, dmId } = await chatNest();
    for (const [tool, extra] of [["context_approve", {}], ["context_reject", { note: "no" }]] as const) {
      const hidden = await callTool(app, nestId, mallory.apiKey, tool, { id: dmId, ...extra });
      const gone = await callTool(app, nestId, mallory.apiKey, tool, { id: MISSING_DM, ...extra });
      expect(gone).toMatch(/^Node not found/);
      same(hidden, dmId, gone, MISSING_DM);
    }
  });

  it("EX-1 the member of the DM still resolves it", async () => {
    const { app, dana, nestId, dmId } = await chatNest();
    const mine = await callTool(app, nestId, dana.apiKey, "context_approve", { id: dmId });
    expect(mine).not.toMatch(/^Node not found/);
  });

  it("EX-2 MCP approve by title: an unreadable draft in review reads as not found", async () => {
    const { app, outsider, nestId } = await publicNestWithHiddenDraft();
    const hidden = await callTool(app, nestId, outsider.apiKey, "context_approve", { title: "Layoff plan" });
    const gone = await callTool(app, nestId, outsider.apiKey, "context_approve", { title: "No such plan" });
    same(hidden, "Layoff plan", gone, "No such plan");
  });

  it("PO-1722 EX-3 two documents share a title and the caller can read one: that one resolves, the other id is never listed", async () => {
    const app = await createTestApp("key");
    const owner = await registerUser(app, "priya@fernhill.test", "Priya");
    const outsider = await registerUser(app, "mallory@outside.test", "Mallory");
    const nestId = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, owner.apiKey)).data.nest.id as string;
    // Published before review is on, so a reader of the public nest reads it.
    const open = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Layoff plan", content: "public text", folder: "public" }, owner.apiKey);
    expect(open.status, JSON.stringify(open.data)).toBe(201);
    await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { stewardship_enabled: true }, owner.apiKey);
    const hidden = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Layoff plan", content: "secret", status: "draft", folder: "board" }, owner.apiKey);
    expect(hidden.status, JSON.stringify(hidden.data)).toBe(201);
    const hiddenId = hidden.data.node.id as string;
    expect(hiddenId).not.toBe(open.data.node.id);
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${hiddenId}/submit-review`, {}, owner.apiKey)).status).toBe(201);
    await jsonRequest(app, "PATCH", `/nests/${nestId}/visibility`, { visibility: "public", acknowledge_public: true }, owner.apiKey);

    const out = await callTool(app, nestId, outsider.apiKey, "context_approve", { title: "Layoff plan" });
    expect(out).not.toMatch(/^Node not found/); // the readable one resolved
    expect(out).not.toMatch(/share the title/); // no ambiguity listing
    expect(out).not.toContain(hiddenId);
    // Nothing was decided on the hidden one.
    const { getDb } = await import("../src/db/client.js");
    const row = (await getDb().get("SELECT status FROM review_requests WHERE nest_id = ? AND node_id = ?", [nestId, hiddenId])) as { status: string };
    expect(row.status).toBe("pending");
  });

  it("EX-4 REST approve, reject and cancel-review: unreadable answers exactly like missing", async () => {
    const { app, outsider, nestId, nodeId } = await publicNestWithHiddenDraft();
    const missing = "nodes/no-such-plan";
    for (const [route, body] of [["approve", {}], ["reject", { note: "no" }], ["cancel-review", {}], ["approve-with-edits", { content: "x" }]] as const) {
      const hidden = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${nodeId}/${route}`, body, outsider.apiKey);
      const gone = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${missing}/${route}`, body, outsider.apiKey);
      expect(hidden.status, route).toBe(gone.status);
      same(JSON.stringify(hidden.data), nodeId, JSON.stringify(gone.data), missing);
    }
    // Nothing was decided.
    const { getDb } = await import("../src/db/client.js");
    const row = (await getDb().get("SELECT status FROM review_requests WHERE nest_id = ? AND node_id = ?", [nestId, nodeId])) as { status: string };
    expect(row.status).toBe("pending");
  });

  it("EX-5 a reviewer who can read the document still approves it", async () => {
    const { app, owner, nestId, nodeId } = await publicNestWithHiddenDraft();
    await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { allow_self_approve: true }, owner.apiKey);
    const res = await callTool(app, nestId, owner.apiKey, "context_approve", { id: nodeId });
    expect(res).not.toMatch(/^Node not found/);
  });
});
