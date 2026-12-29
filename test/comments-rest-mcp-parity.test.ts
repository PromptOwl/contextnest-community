/**
 * The comments of a node are one set on every surface (PO-2076 factory bug).
 *
 * The web UI's comments panel reads annotation threads (GET …/annotations).
 * REST POST …/comments wrote the older flat comment store, MCP
 * context_comments read only annotation threads, so a comment posted over REST
 * never reached an agent (S01 had 35 REST comments, MCP showed none), and a
 * comment posted with MCP context_comment never reached REST GET …/comments.
 *
 * Both reads return both stores, and a flat comment's thread can be replied
 * to and resolved over MCP.
 *
 *   EX-1  a REST-posted comment appears in MCP context_comments
 *   EX-2  an MCP-posted comment appears in REST GET …/comments
 *   EX-3  (the factory app's GATE lines) stands on the two above
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

type User = { apiKey: string; userId: string; email: string };

const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };

async function callTool(app: any, path: string, name: string, args: Record<string, unknown>, apiKey: string): Promise<string> {
  const res = await app.request(path, {
    method: "POST",
    headers: { ...MCP_HEADERS, Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const ct = res.headers.get("content-type") || "";
  let body: any;
  if (ct.includes("application/json")) body = await res.json();
  else {
    const text = await res.text();
    const line = text.split("\n").find((l: string) => l.startsWith("data: "));
    body = line ? JSON.parse(line.slice("data: ".length)) : { raw: `${res.status} ${text}` };
  }
  if (body?.error) return `ERROR ${body.error.code}: ${body.error.message}`;
  return String(body?.result?.content?.[0]?.text ?? JSON.stringify(body));
}

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: User;
let viewer: User; // read collaborator
let admin: User; // server admin, never added to the nest
let nestId: string;
let mcp: string;

const APPROVED = "nodes/gate-ticket";
const FLAT = "nodes/flat-thread";
const DRAFT = "nodes/secret-draft";
const REST_NOTE = "GATE dor pass — posted over REST";
const MCP_NOTE = "GATE dod pass — posted with MCP";
const DRAFT_REST = "draft note over REST";
const DRAFT_MCP = "draft note over MCP";

const restComments = async (node: string, u: User, qs = "") =>
  jsonRequest(app, "GET", `/nests/${nestId}/nodes/${node}/comments${qs}`, undefined, u.apiKey);
const mcpComments = (node: string, u: User) => callTool(app, mcp, "context_comments", { id: node }, u.apiKey);

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key", { superAdmins: ["admin@parity.test"] });
  admin = await registerUser(app, "admin@parity.test", "Admin");
  owner = await registerUser(app, "owner@parity.test", "Owner");
  viewer = await registerUser(app, "viewer@parity.test", "Viewer");
  await resetAuthRateLimit();

  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Factory" }, owner.apiKey)).data.nest.id;
  mcp = `/nests/${nestId}/mcp`;
  // Published while stewardship is off, so a read collaborator reads it.
  expect((await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Gate Ticket", content: "# Gate Ticket" }, owner.apiKey)).status).toBe(201);
  expect((await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Flat Thread", content: "# Flat" }, owner.apiKey)).status).toBe(201);
  expect((await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { stewardship_enabled: true }, owner.apiKey)).status).toBe(200);
  // Never approved: a read collaborator does not read it (PO-1568).
  expect((await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Secret Draft", content: "# Secret" }, owner.apiKey)).status).toBe(201);
  await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: viewer.email, permission: "read" }, owner.apiKey);

  expect((await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${APPROVED}/comments`, { body: REST_NOTE }, owner.apiKey)).status).toBe(201);
  expect(await callTool(app, mcp, "context_comment", { id: APPROVED, body: MCP_NOTE }, owner.apiKey)).not.toMatch(/^ERROR/);
  expect((await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${DRAFT}/comments`, { body: DRAFT_REST }, owner.apiKey)).status).toBe(201);
  expect(await callTool(app, mcp, "context_comment", { id: DRAFT, body: DRAFT_MCP }, owner.apiKey)).not.toMatch(/^ERROR/);
}, 180_000);

afterAll(async () => {
  await env.cleanup();
});

describe("EX-1: a REST-posted comment appears in MCP context_comments", () => {
  it("EX-1: shows the REST comment, as a whole-document thread, to the author and to a reader", async () => {
    for (const u of [owner, viewer]) {
      const text = await mcpComments(APPROVED, u);
      expect(text).toContain(REST_NOTE);
      expect(text).toContain(MCP_NOTE);
      expect(text).toMatch(/2 thread\(s\)/);
      expect(text).toContain("(whole-document)");
    }
  });
});

describe("EX-2: an MCP-posted comment appears in REST GET …/comments", () => {
  it("EX-2: lists the MCP comment beside the REST one, in the flat comment shape", async () => {
    for (const u of [owner, viewer]) {
      const { status, data } = await restComments(APPROVED, u);
      expect(status).toBe(200);
      const bodies = (data.comments as Array<{ body: string }>).map((c) => c.body);
      expect(bodies).toContain(REST_NOTE);
      expect(bodies).toContain(MCP_NOTE);
      const mcpRow = data.comments.find((c: any) => c.body === MCP_NOTE);
      expect(mcpRow).toMatchObject({ nestId, nodeId: APPROVED, author: owner.email, status: "open" });
      expect(mcpRow.id).toBeTruthy();
      expect(mcpRow.createdAt).toBeTruthy();
    }
  });

  it("EX-2: ?status filters the MCP comment by its thread's status", async () => {
    const { data } = await restComments(APPROVED, owner, "?status=resolved");
    expect((data.comments as Array<{ body: string }>).map((c) => c.body)).not.toContain(MCP_NOTE);
  });
});

describe("a REST comment's thread works over MCP", () => {
  it("flat thread: an MCP reply lands under the REST comment, and an MCP resolve shows on REST", async () => {
    const posted = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${FLAT}/comments`, { body: "GATE dor: pending" }, owner.apiKey);
    expect(posted.status).toBe(201);
    const rootId = posted.data.comment.id as string;

    // Read by thread id alone: the node comes from the flat comment.
    expect(await callTool(app, mcp, "context_comments", { thread: rootId }, viewer.apiKey)).toContain("GATE dor: pending");

    const replied = await callTool(app, mcp, "context_comment", { thread: rootId, body: "GATE dor: pass" }, viewer.apiKey);
    expect(replied).toContain(`in thread ${rootId}`);
    let rows = (await restComments(FLAT, owner)).data.comments as Array<any>;
    expect(rows.find((c) => c.body === "GATE dor: pass")).toMatchObject({ parentId: rootId, author: viewer.email });
    expect(await callTool(app, mcp, "context_comments", { id: FLAT, thread: rootId }, owner.apiKey)).toContain("GATE dor: pass");

    const resolved = await callTool(app, mcp, "context_resolve_comment", { thread: rootId }, owner.apiKey);
    expect(resolved).toContain("Resolved");
    rows = (await restComments(FLAT, owner)).data.comments as Array<any>;
    expect(rows.find((c) => c.id === rootId)).toMatchObject({ status: "resolved", resolvedBy: owner.email });
  });

  it("flat thread: a read-only collaborator resolves it over MCP, as REST allows, and can reopen it (po-2169)", async () => {
    const posted = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${FLAT}/comments`, { body: "viewer closes this" }, owner.apiKey);
    const rootId = posted.data.comment.id as string;
    expect(await callTool(app, mcp, "context_resolve_comment", { thread: rootId }, viewer.apiKey)).toContain("Resolved");
    const closed = ((await restComments(FLAT, owner)).data.comments as Array<any>).find((c) => c.id === rootId);
    expect(closed).toMatchObject({ status: "resolved", resolvedBy: viewer.email });
    expect(await callTool(app, mcp, "context_resolve_comment", { thread: rootId, reopen: true }, viewer.apiKey)).toContain("Reopened");
    const reopened = ((await restComments(FLAT, owner)).data.comments as Array<any>).find((c) => c.id === rootId);
    expect(reopened.status).toBe("open");
    expect(reopened.resolvedBy).toBeUndefined();
  });

  it("flat thread: a caller who cannot read the node can neither reply nor resolve", async () => {
    const posted = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${DRAFT}/comments`, { body: "draft gate" }, owner.apiKey);
    const rootId = posted.data.comment.id as string;
    expect(await callTool(app, mcp, "context_comment", { thread: rootId, body: "sneak" }, viewer.apiKey)).toMatch(/not found/i);
    expect(await callTool(app, mcp, "context_resolve_comment", { thread: rootId }, viewer.apiKey)).toMatch(/not found/i);
    const rows = (await restComments(DRAFT, owner)).data.comments as Array<any>;
    expect(rows.map((c) => c.body)).not.toContain("sneak");
    expect(rows.find((c) => c.id === rootId).status).toBe("open");
  });
});

describe("access parity: one gate on both surfaces", () => {
  it("access: a caller who cannot read the node sees neither comment on REST or MCP", async () => {
    const rest = await restComments(DRAFT, viewer);
    const restBodies = JSON.stringify(rest.data);
    expect(restBodies).not.toContain(DRAFT_REST);
    expect(restBodies).not.toContain(DRAFT_MCP);
    const text = await mcpComments(DRAFT, viewer);
    expect(text).not.toContain(DRAFT_REST);
    expect(text).not.toContain(DRAFT_MCP);
  });

  it("access: the owner sees both on the draft, on both surfaces", async () => {
    const rest = JSON.stringify((await restComments(DRAFT, owner)).data);
    expect(rest).toContain(DRAFT_REST);
    expect(rest).toContain(DRAFT_MCP);
    const text = await mcpComments(DRAFT, owner);
    expect(text).toContain(DRAFT_REST);
    expect(text).toContain(DRAFT_MCP);
  });

  it("access: a server admin who is no member gets the same answer on REST and MCP", async () => {
    // canReadNode keeps a non-member server admin out of chat only; on a
    // document both surfaces answer alike, whatever that answer is.
    const rest = JSON.stringify((await restComments(APPROVED, admin)).data);
    const text = await mcpComments(APPROVED, admin);
    for (const note of [REST_NOTE, MCP_NOTE]) expect(text.includes(note)).toBe(rest.includes(note));
  });

  it("access: an archived node answers not found to a reader on both surfaces", async () => {
    const rootId = (await restComments(APPROVED, owner)).data.comments.find((c: any) => c.body === REST_NOTE).id as string;
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${APPROVED}/archive`, {}, owner.apiKey)).status).toBeLessThan(300);
    expect((await restComments(APPROVED, viewer)).status).toBe(404);
    const text = await mcpComments(APPROVED, viewer);
    expect(text).not.toContain(REST_NOTE);
    expect(text).not.toContain(MCP_NOTE);
    expect(await callTool(app, mcp, "context_comment", { thread: rootId, body: "late" }, viewer.apiKey)).toMatch(/not found/i);
    expect(await callTool(app, mcp, "context_resolve_comment", { thread: rootId }, viewer.apiKey)).toMatch(/not found/i);
    const rows = (await restComments(APPROVED, owner)).data.comments as Array<any>;
    expect(rows.map((c) => c.body)).not.toContain("late");
    expect(rows.find((c) => c.id === rootId).status).toBe("open");
  });
});
