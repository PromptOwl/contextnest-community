/** Local boundary checks supplement, but do not alter, the frozen PO-2176 examples. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit, settleSeals } from "./helpers.js";

type User = { apiKey: string; userId: string; email: string };
let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: User, editor: User, other: User;
const secretId = "nodes/private/private-budget";
const secretTitle = "Private budget";
const originalLink = `[[${secretId}#costs|${secretTitle}]]`;
let count = 0;

async function fixture(body = `Read ${originalLink}. Meeting Monday.`) {
  const nest = await jsonRequest(app, "POST", "/nests", { name: `PO-2176 boundaries ${++count}` }, owner.apiKey);
  expect(nest.status).toBe(201);
  const nestId = nest.data.nest.id as string;
  const create = async (title: string, content: string, folder: string) => {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title, content, folder }, owner.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    return r.data.node.id as string;
  };
  expect(await create(secretTitle, "Private numbers.", "private")).toBe(secretId);
  const id = await create("Plan", body, "plans");
  for (const user of [editor, other]) {
    const grant = await jsonRequest(app, "POST", `/nests/${nestId}/grants`,
      { target_type: "folder", target: "nodes/plans", email: user.email, role: "write" }, owner.apiKey);
    expect(grant.status).toBe(201);
  }
  await settleSeals();
  return { nestId, id, url: `/nests/${nestId}/nodes/${id}`, create };
}

async function tool(f: { nestId: string; id: string }, name = "context_get", args: Record<string, unknown> = {}) {
  const { engineCache } = await import("../src/nodes/engine.js");
  const { handleToolCall } = await import("../src/mcp/tools.js");
  const engine = await engineCache.get(f.nestId);
  return await handleToolCall(name, { id: f.id, ...args }, {
    nestId: f.nestId, userId: editor.userId, userEmail: editor.email,
    storage: engine.storage, queryEngine: engine.query, versionManager: engine.versions, capability: "write",
  }) as any;
}

function noDisclosure(value: unknown) {
  const text = JSON.stringify(value);
  expect(text).not.toContain(secretId);
  expect(text).not.toContain(secretTitle);
}

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  owner = await registerUser(app, "owner@po2176-boundaries.test", "Owner");
  editor = await registerUser(app, "editor@po2176-boundaries.test", "Editor");
  other = await registerUser(app, "other@po2176-boundaries.test", "Other");
  await resetAuthRateLimit();
}, 60_000);
afterAll(async () => { await settleSeals(); env.cleanup(); });

describe("PO-2176 local boundary checks @po-2176", () => {
  it("EX-2 search, query, resolve and export project linked text before returning it", async () => {
    const f = await fixture();
    for (const [name, args] of [
      ["context_search", { query: "Meeting" }],
      ["context_query", { query: "type:document", hops: 0 }],
      ["context_resolve", { selector: "type:document", hops: 0 }],
      ["context_export", {}],
    ] as const) {
      const result = await tool(f, name, args);
      expect(result.isError, JSON.stringify(result)).not.toBe(true);
      expect(JSON.stringify(result)).toContain("Meeting Monday");
      noDisclosure(result);
    }
  });

  it("EX-3 rejects another caller's reference and duplicate or malformed references without a write", async () => {
    const f = await fixture();
    const read = await jsonRequest(app, "GET", f.url, undefined, editor.apiKey);
    const content = read.data.node.content as string;
    const reference = content.match(/\[\[hidden-link:[^\n]+?\]\]/)![0];
    for (const [key, body] of [
      [other.apiKey, content],
      [editor.apiKey, `${content}\n${reference}`],
      [editor.apiKey, "[[hidden-link:invalid|1 item you can't open]]"],
      [editor.apiKey, content.replace("hidden-link:", "hidden-link:invalid")],
    ]) {
      const r = await jsonRequest(app, "PATCH", f.url, { content: body }, key);
      expect(r.status, JSON.stringify(r.data)).toBe(409);
      noDisclosure(r.data);
      const own = await jsonRequest(app, "GET", f.url, undefined, owner.apiKey);
      expect(own.data.node.version).toBe(read.data.node.version);
      expect(own.data.node.content).toContain(originalLink);
    }
  });

  it("EX-3 returns a non-disclosing MCP validation error for an invalid reference", async () => {
    const f = await fixture();
    const r = await tool(f, "context_update", { content: "[[hidden-link:invalid|1 item you can't open]]" });
    expect(r.isError).toBe(true);
    expect(r.data.code).toBe("VALIDATION_FAILED");
    noDisclosure(r);
  });

  it("EX-3 preserves both occurrences, supports unrelated append and permits explicit link deletion", async () => {
    const f = await fixture(`${originalLink}\n${originalLink}\nMonday.`);
    const read = await jsonRequest(app, "GET", f.url, undefined, editor.apiKey);
    noDisclosure(read.data);
    const saved = await jsonRequest(app, "PATCH", f.url, { content: read.data.node.content.replace("Monday", "Tuesday"), append: "Extra." }, editor.apiKey);
    expect(saved.status, JSON.stringify(saved.data)).toBe(200);
    noDisclosure(saved.data);
    const own = await jsonRequest(app, "GET", f.url, undefined, owner.apiKey);
    expect(own.data.node.content.split(originalLink)).toHaveLength(3);
    expect(own.data.node.content).toContain("Tuesday.");
    expect(own.data.node.content).toContain("Extra.");
    const removed = await jsonRequest(app, "PATCH", f.url, { content: "Links deliberately removed." }, editor.apiKey);
    expect(removed.status).toBe(200);
    const after = await jsonRequest(app, "GET", f.url, undefined, owner.apiKey);
    expect(after.data.node.content).not.toContain(originalLink);
  });

  it("EX-1 and EX-4 resolve title links, retain authorized links and hide missing targets", async () => {
    const f = await fixture(`[[${secretTitle}]] and [[nodes/missing|Gone]] and [[nodes/plans/plan|Self]].`);
    const read = await jsonRequest(app, "GET", f.url, undefined, editor.apiKey);
    noDisclosure(read.data);
    expect(read.data.node.content).not.toContain("Gone");
    expect(read.data.node.content).not.toContain("nodes/missing");
    expect(read.data.node.content).toContain("[[nodes/plans/plan|Self]]");
    const save = await jsonRequest(app, "PATCH", f.url, { content: read.data.node.content + "\nEdit." }, editor.apiKey);
    expect(save.status).toBe(200);
    const own = await jsonRequest(app, "GET", f.url, undefined, owner.apiKey);
    expect(own.data.node.content).toContain(`[[${secretTitle}]]`);
    const { engineCache } = await import("../src/nodes/engine.js");
    const stored = await (await engineCache.get(f.nestId)).storage.readDocument(f.id);
    expect(stored?.body).toContain("[[nodes/missing|Gone]]");
  });

  it("EX-3 grants changing between read and save do not invalidate a same-version reference", async () => {
    const f = await fixture();
    const read = await jsonRequest(app, "GET", f.url, undefined, editor.apiKey);
    const grant = await jsonRequest(app, "POST", `/nests/${f.nestId}/grants`,
      { target_type: "document", target: secretId, email: editor.email, role: "read" }, owner.apiKey);
    expect(grant.status).toBe(201);
    const saved = await jsonRequest(app, "PATCH", f.url, { content: read.data.node.content.replace("Monday", "Tuesday") }, editor.apiKey);
    expect(saved.status).toBe(200);
    expect(saved.data.node.content).toContain(originalLink);
  });

  it("EX-1 and EX-3 embed bodies redact and round-trip through PATCH", async () => {
    const f = await fixture();
    const read = await jsonRequest(app, "GET", `${f.url}/embed`, undefined, editor.apiKey);
    expect(read.status).toBe(200);
    noDisclosure(read.data);
    const saved = await jsonRequest(app, "PATCH", f.url, { content: read.data.embed.body.replace("Monday", "Tuesday") }, editor.apiKey);
    expect(saved.status).toBe(200);
    const own = await jsonRequest(app, "GET", f.url, undefined, owner.apiKey);
    expect(own.data.node.content).toContain(originalLink);
  });

  it("EX-2 and EX-3 include_links nested editable bodies retain references on save", async () => {
    const f = await fixture();
    const source = await f.create("Source", `[[${f.id}|Plan]]`, "plans");
    const read = await tool({ ...f, id: source }, "context_get", { include_links: true });
    noDisclosure(read);
    const linked = read.data.links.find((item: any) => item.id === f.id);
    expect(linked.can_edit).toBe(true);
    const saved = await tool(f, "context_update", { content: linked.body.replace("Monday", "Tuesday") });
    expect(saved.isError, JSON.stringify(saved)).not.toBe(true);
    const own = await jsonRequest(app, "GET", f.url, undefined, owner.apiKey);
    expect(own.data.node.content).toContain(originalLink);
  });
});