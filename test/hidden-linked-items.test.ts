/** PO-2176: private linked-item identities never cross document read surfaces. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit, settleSeals } from "./helpers.js";

type User = { apiKey: string; userId: string; email: string };
let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: User, reader: User, editor: User;
const secretTitle = "Pricing review";
const secretId = "nodes/finance/pricing-review";
const realLink = `[[${secretId}|${secretTitle}]]`;
const original = `Prices are in ${realLink} for now.\n\nThe meeting is Monday.`;
let fixtureNumber = 0;

async function fixture(content = original) {
  const nest = await jsonRequest(app, "POST", "/nests", { name: `PO-2176 private links ${++fixtureNumber}` }, owner.apiKey);
  expect(nest.status, JSON.stringify(nest.data)).toBe(201);
  const nestId = nest.data.nest.id as string;
  const create = async (title: string, body: string, folder: string, type = "document") => {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title, content: body, folder, type }, owner.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    return r.data.node.id as string;
  };
  expect(await create(secretTitle, "Confidential budget.", "finance", "task")).toBe(secretId);
  const id = await create("Launch plan", content, "plans");
  for (const [u, role] of [[reader, "read"], [editor, "write"]] as const) {
    const grant = await jsonRequest(app, "POST", `/nests/${nestId}/grants`,
      { target_type: "folder", target: "nodes/plans", email: u.email, role }, owner.apiKey);
    expect(grant.status, JSON.stringify(grant.data)).toBe(201);
  }
  await settleSeals();
  return { nestId, id, url: `/nests/${nestId}/nodes/${id}` };
}

async function tool(f: { nestId: string; id: string }, u: User, name = "context_get", args: Record<string, unknown> = {}) {
  // Grant-only users are not admitted by the per-nest transport today. Test
  // the real shared dispatcher without broadening that transport's access.
  const { engineCache } = await import("../src/nodes/engine.js");
  const { handleToolCall } = await import("../src/mcp/tools.js");
  const engine = await engineCache.get(f.nestId);
  return await handleToolCall(name, { id: f.id, ...args }, {
    nestId: f.nestId, userId: u.userId, userEmail: u.email,
    storage: engine.storage, queryEngine: engine.query, versionManager: engine.versions,
    capability: "write",
  }) as any;
}

function hidden(value: unknown) {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  expect(text).not.toContain(secretTitle);
  expect(text).not.toContain(secretId);
  expect(text).toContain("1 item you can't open");
}

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  owner = await registerUser(app, "owner@po2176.test", "Owner");
  reader = await registerUser(app, "reader@po2176.test", "Reader");
  editor = await registerUser(app, "editor@po2176.test", "Editor");
  await resetAuthRateLimit();
}, 60_000);
afterAll(() => env.cleanup());

describe("PO-2176 server-side hidden links @po-2176", () => {
  it("EX-1 REST hides the real inaccessible item's title and id in JSON, raw, Markdown and approved-only reads", async () => {
    const f = await fixture();
    const denied = await jsonRequest(app, "GET", `/nests/${f.nestId}/nodes/${secretId}`, undefined, reader.apiKey);
    expect(denied.status).toBe(404);
    for (const query of ["", "?format=raw", "?format=markdown", "?approved_only=1", "?format=raw&frontmatter=1"]) {
      const res = await app.request(f.url + query, { headers: { Authorization: `Bearer ${reader.apiKey}` } });
      expect(res.status).toBe(200);
      hidden(await res.text());
    }
  });

  it("EX-2 MCP's default and include_links results hide the title and id in prose and structured data", async () => {
    const f = await fixture();
    for (const args of [{}, { include_links: true }]) {
      const r = await tool(f, reader, "context_get", args);
      expect(r.isError, JSON.stringify(r)).not.toBe(true);
      hidden(r.text);
      hidden(r.data);
    }
  });

  it("EX-3 a write grantee saves other text twice without destroying or exposing the real link", async () => {
    const f = await fixture();
    for (const [from, to] of [["Monday", "Tuesday"], ["Tuesday", "Wednesday"]]) {
      const read = await jsonRequest(app, "GET", f.url, undefined, editor.apiKey);
      expect(read.status).toBe(200);
      hidden(read.data);
      const saved = await jsonRequest(app, "PATCH", f.url,
        { content: read.data.node.content.replace(from, to), base_version: read.data.node.version }, editor.apiKey);
      expect(saved.status, JSON.stringify(saved.data)).toBe(200);
      hidden(saved.data);
      const own = await jsonRequest(app, "GET", f.url, undefined, owner.apiKey);
      expect(own.data.node.content).toContain(realLink);
      expect(own.data.node.content).toContain(to);
      expect(own.data.node.content).not.toContain("1 item you can't open");
    }
  });

  it("EX-3 MCP editor round-trip keeps the original hidden link", async () => {
    const f = await fixture();
    const read = await tool(f, editor);
    hidden(read.data);
    const saved = await tool(f, editor, "context_update", { content: read.data.body.replace("Monday", "Friday") });
    expect(saved.isError, JSON.stringify(saved)).not.toBe(true);
    const own = await jsonRequest(app, "GET", f.url, undefined, owner.apiKey);
    expect(own.data.node.content).toContain(realLink);
    expect(own.data.node.content).toContain("Friday");
  });

  it("EX-4 authorized REST and MCP readers receive the exact original link unchanged", async () => {
    const f = await fixture();
    const read = await jsonRequest(app, "GET", f.url, undefined, owner.apiKey);
    expect(read.status).toBe(200);
    expect(read.data.node.content.trim()).toBe(original);
    for (const args of [{}, { include_links: true }]) {
      const r = await tool(f, owner, "context_get", args);
      expect(r.isError, JSON.stringify(r)).not.toBe(true);
      expect(r.data.body.trim()).toBe(original);
      expect(r.text).toContain(realLink);
    }
  });

  it("EX-3 hidden references cannot be replayed into a different source document or stale version", async () => {
    const f = await fixture();
    const read = await jsonRequest(app, "GET", f.url, undefined, editor.apiKey);
    hidden(read.data);
    const other = await jsonRequest(app, "POST", `/nests/${f.nestId}/nodes`,
      { title: "Other plan", folder: "plans", content: "Unchanged." }, owner.apiKey);
    expect(other.status).toBe(201);
    const foreign = await jsonRequest(app, "PATCH", `/nests/${f.nestId}/nodes/${other.data.node.id}`,
      { content: read.data.node.content }, editor.apiKey);
    expect([400, 409]).toContain(foreign.status);
    const change = await jsonRequest(app, "PATCH", f.url, { content: original + "\nOwner edit." }, owner.apiKey);
    expect(change.status).toBe(200);
    const stale = await jsonRequest(app, "PATCH", f.url, { content: read.data.node.content }, editor.apiKey);
    expect([400, 409]).toContain(stale.status);
    const own = await jsonRequest(app, "GET", f.url, undefined, owner.apiKey);
    expect(own.data.node.content).toContain("Owner edit.");
    expect(own.data.node.content).toContain(realLink);
  });
});