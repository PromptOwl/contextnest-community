/**
 * PO-2043 review fixes: a read that serves the approved version carries that
 * version's construct block, and a held push shows and replays the block.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let root: { apiKey: string };
let owner: { apiKey: string };
let viewer: { apiKey: string };
let reviewerKey: string;

const A = { name: "clara", tools: ["read_files"] };
const B = { name: "clara", tools: ["delete_files"] };

const req = (method: string, path: string, body?: unknown, key = owner.apiKey) => jsonRequest(app, method, path, body as any, key);
async function ok(p: ReturnType<typeof req>) {
  const res = await p;
  expect(res.status, JSON.stringify(res.data)).toBeLessThan(300);
  return res.data;
}
const makeNest = async (name: string) => (await ok(req("POST", "/nests", { name }))).nest.id as string;
const govern = (nest: string) => ok(req("PATCH", `/nests/${nest}/settings`, { stewardship_enabled: true }));
const read = async (nest: string, id: string, query = "", key = owner.apiKey) =>
  (await ok(req("GET", `/nests/${nest}/nodes/${id}${query}`, undefined, key))).node;
const listed = async (nest: string, id: string, query = "", key = owner.apiKey) =>
  (await ok(req("GET", `/nests/${nest}/nodes${query}`, undefined, key))).nodes.find((n: any) => n.id === id);

async function callTool(nest: string, name: string, args: Record<string, unknown>, key = owner.apiKey) {
  const res = await app.request(`/nests/${nest}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const text = await res.text();
  const line = text.split("\n").find((l: string) => l.startsWith("data: "));
  const { result } = JSON.parse(line ? line.slice(6) : text);
  return { isError: !!result.isError, text: result.content.map((c: any) => c.text).join("") as string, data: result.structuredContent };
}

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key", { superAdmins: ["root@construct.test"] });
  root = await registerUser(app, "root@construct.test", "Root");
  owner = await registerUser(app, "owner@construct.test", "Owner");
  viewer = await registerUser(app, "viewer@construct.test", "Viewer");
  reviewerKey = (await ok(req("POST", "/auth/keys", { label: "reviewer" }))).api_key;
});
afterAll(() => env.cleanup());

describe("a pending draft's construct block stays out of approved reads", () => {
  let nest: string;
  beforeAll(async () => {
    nest = await makeNest("Governed");
    const make = (title: string, construct?: object) =>
      ok(req("POST", `/nests/${nest}/nodes`, { title, type: "agent", content: "v1", construct }));
    // Written before governance is on, so v1 is the approved version.
    await make("Changed", A);
    await make("Cleared", A);
    await make("Added");
    await ok(req("POST", `/nests/${nest}/nodes`, { title: "Index", content: "See [[Changed]]." }));
    await govern(nest);
    await ok(req("POST", `/nests/${nest}/collaborators`, { email: "viewer@construct.test", permission: "read" }));
    const draft = (id: string, construct: object | null) =>
      ok(req("PATCH", `/nests/${nest}/nodes/${id}`, { content: "v2", construct }));
    await draft("nodes/changed", B);
    await draft("nodes/cleared", null);
    await draft("nodes/added", B);
  });

  it.each([
    ["EX-11: changed", "nodes/changed", A],
    ["EX-12: cleared", "nodes/cleared", A],
    ["EX-12: added", "nodes/added", undefined],
  ])("%s in the draft: every approved read serves the approved block", async (_name, id, approved) => {
    expect((await read(nest, id, "?approved_only=1")).construct).toEqual(approved);
    expect((await read(nest, id, "", viewer.apiKey)).construct).toEqual(approved);
    expect((await listed(nest, id, "?approved_only=1")).construct).toEqual(approved);
    expect((await listed(nest, id, "", viewer.apiKey)).construct).toEqual(approved);
    const got = await callTool(nest, "context_get", { id });
    expect(got.isError, got.text).toBe(false);
    expect(got.text).not.toContain("delete_files");
    expect(got.text.includes("read_files")).toBe(approved !== undefined);
  });

  it("EX-18: search, query and linked reads never carry the draft's block", async () => {
    const reads = [
      JSON.stringify(await ok(req("GET", `/nests/${nest}/search?q=Changed`, undefined, viewer.apiKey))),
      (await callTool(nest, "context_search", { query: "Changed" }, viewer.apiKey)).text,
      (await callTool(nest, "context_query", { query: "type:agent" }, viewer.apiKey)).text,
      (await callTool(nest, "context_get", { id: "nodes/index", include_links: true }, viewer.apiKey)).text,
    ];
    for (const text of reads) {
      expect(text).toContain("Changed");
      expect(text).not.toContain("delete_files");
    }
  });

  it("EX-11: the owner's own read still shows the draft block", async () => {
    expect((await read(nest, "nodes/changed")).construct).toEqual(B);
  });

  it("EX-13: context_get on a never-approved draft shows the draft's block", async () => {
    await ok(req("POST", `/nests/${nest}/nodes`, { title: "Fresh", type: "agent", content: "x", construct: A }));
    expect((await callTool(nest, "context_get", { id: "nodes/fresh" })).text).toContain("read_files");
  });
});

describe("PO-2095: context_get returns construct, schedule and model as data", () => {
  let nest: string;
  const approved = { construct: A, schedule: "0 8 * * 1-5", model: "model-a" };
  const draft = { construct: B, schedule: "0 9 * * 1", model: "model-b" };
  const got = async (id: string, key = owner.apiKey) => {
    const res = await callTool(nest, "context_get", { id }, key);
    expect(res.isError, res.text).toBe(false);
    return res.data;
  };
  beforeAll(async () => {
    nest = await makeNest("Data");
    const make = (title: string, body: object) => ok(req("POST", `/nests/${nest}/nodes`, { title, content: "v1", ...body }));
    await ok(req("POST", `/nests/${nest}/fields`, { key: "team", label: "Team", type: "text", applies_to: ["agent"] }));
    await make("Runner", { type: "agent", ...approved, fields: { team: "ops" } });
    await make("Bare", { type: "agent" });
    await make("Plain", { type: "document" });
  });

  it("EX-1/EX-3: an agent's three keys, beside its custom fields", async () => {
    expect((await got("nodes/runner")).frontmatter.metadata).toEqual({ fields: { team: "ops" }, ...approved });
  });

  it("EX-4: a document, and an agent with none of them, carry no such key", async () => {
    for (const id of ["nodes/plain", "nodes/bare"]) {
      const metadata = (await got(id)).frontmatter.metadata ?? {};
      for (const key of Object.keys(approved)) expect(metadata).not.toHaveProperty(key);
    }
  });

  it("EX-2: a pending draft's keys never reach a read of the approved version", async () => {
    await govern(nest);
    await ok(req("POST", `/nests/${nest}/collaborators`, { email: "viewer@construct.test", permission: "read" }));
    await ok(req("PATCH", `/nests/${nest}/nodes/nodes/runner`, { content: "v2", ...draft }));
    await ok(req("PATCH", `/nests/${nest}/nodes/nodes/bare`, { content: "v2", ...draft }));
    for (const key of [owner.apiKey, viewer.apiKey]) {
      const runner = await got("nodes/runner", key);
      expect(runner.frontmatter.metadata).toEqual({ fields: { team: "ops" }, ...approved });
      expect(JSON.stringify([runner, await got("nodes/bare", key)])).not.toMatch(/delete_files|0 9 \* \* 1|model-b/);
    }
  });

  it("the data body of an approved version is the document's body, without its frontmatter", async () => {
    await ok(req("PATCH", `/nests/${nest}/nodes/nodes/plain`, { content: "v2" }));
    expect((await got("nodes/plain")).body.trim()).toBe("v1");
  });

  it("a never-approved draft carries its own keys", async () => {
    await ok(req("POST", `/nests/${nest}/nodes`, { title: "New", type: "skill", content: "x", ...draft }));
    expect((await got("nodes/new")).frontmatter.metadata).toEqual(draft);
  });
});

describe("a held write shows and replays the agent's keys", () => {
  let nest: string;
  beforeAll(async () => {
    nest = await makeNest("Gated");
    await ok(req("PATCH", `/nests/${nest}/settings`, { require_push_confirmation: true }, root.apiKey));
  });
  const confirm = (pid: string) => ok(req("POST", `/nests/${nest}/pending-pushes/${pid}/confirm`, {}, reviewerKey));

  it("EX-6: a held push shows construct to the reviewer and applies every key on confirm", async () => {
    const keys = { construct: A, schedule: "0 8 * * 1-5", model: "claude-sonnet-5-6", description: "Watches sessions" };
    const held = await req("POST", `/nests/${nest}/publish`, { documents: [{ title: "Held", type: "agent", content: "x", ...keys }] });
    expect(held.status, JSON.stringify(held.data)).toBe(202);
    const pending = await ok(req("GET", `/nests/${nest}/pending-pushes/${held.data.pending_id}`));
    expect(pending.manifest[0].construct).toEqual(A);
    await confirm(held.data.pending_id);
    expect(await read(nest, "nodes/held")).toMatchObject(keys);
  });

  it("EX-16: a held context_create keeps its description on confirm", async () => {
    const made = await callTool(nest, "context_create", { title: "Mcp held", content: "x", description: "One line" });
    expect(made.isError).toBe(true);
    const queue = await ok(req("GET", `/nests/${nest}/pending-pushes?status=pending`));
    await confirm(queue.pending_pushes[0].id);
    expect((await read(nest, "nodes/mcp-held")).description).toBe("One line");
  });
});

describe("null and re-type edges", () => {
  let nest: string;
  beforeAll(async () => {
    nest = await makeNest("Edges");
  });
  const create = (body: object) => ok(req("POST", `/nests/${nest}/nodes`, { content: "x", ...body }));

  it("EX-14/EX-15: null construct on a document and null description on create mean 'none'", async () => {
    await create({ title: "Plain", description: null });
    await ok(req("PATCH", `/nests/${nest}/nodes/nodes/plain`, { construct: null }));
    const node = await read(nest, "nodes/plain");
    expect(node.construct).toBeUndefined();
    expect(node.description ?? "").toBe("");
  });

  it("EX-19: an empty construct block means none", async () => {
    await create({ title: "Empty", type: "agent", construct: {} });
    expect((await read(nest, "nodes/empty")).construct).toBeUndefined();
    await ok(req("PATCH", `/nests/${nest}/nodes/nodes/empty`, { construct: A }));
    await ok(req("PATCH", `/nests/${nest}/nodes/nodes/empty`, { construct: {} }));
    expect((await read(nest, "nodes/empty")).construct).toBeUndefined();
  });

  it("EX-20: a bad description fails only that document in a push", async () => {
    const pub = await ok(req("POST", `/nests/${nest}/publish`, {
      documents: [
        { title: "Two lines", content: "x", description: "one\ntwo" },
        { title: "Too long", content: "x", description: "a".repeat(501) },
        { title: "Good one", content: "x", description: "One line" },
      ],
    }));
    expect(pub.failed.map((f: any) => f.title)).toEqual(["Two lines", "Too long"]);
    expect((await read(nest, "nodes/good-one")).description).toBe("One line");
  });

  it("EX-21: a read-only member can't set construct", async () => {
    await create({ title: "Guarded", type: "agent", construct: A });
    await ok(req("POST", `/nests/${nest}/collaborators`, { email: "viewer@construct.test", permission: "read" }));
    const made = await req("POST", `/nests/${nest}/nodes`, { title: "Sneaky", type: "agent", content: "x", construct: B }, viewer.apiKey);
    expect(made.status).toBe(403);
    const set = await req("PATCH", `/nests/${nest}/nodes/nodes/guarded`, { construct: B }, viewer.apiKey);
    expect(set.status).toBe(403);
    expect((await read(nest, "nodes/guarded")).construct).toEqual(A);
  });

  it("EX-16: context_create stores description", async () => {
    const made = await callTool(nest, "context_create", { title: "Described", content: "x", description: "One line" });
    expect(made.isError, made.text).toBe(false);
    expect((await read(nest, "nodes/described")).description).toBe("One line");
  });

  it("EX-17: a re-type and a construct in one PATCH are judged on the new type", async () => {
    await create({ title: "Up" });
    await ok(req("PATCH", `/nests/${nest}/nodes/nodes/up`, { type: "agent", construct: A }));
    expect((await read(nest, "nodes/up")).construct).toEqual(A);
    const down = await req("PATCH", `/nests/${nest}/nodes/nodes/up`, { type: "document", construct: B });
    expect(down.status).toBe(400);
    expect(await read(nest, "nodes/up")).toMatchObject({ type: "agent", construct: A });
  });
});
