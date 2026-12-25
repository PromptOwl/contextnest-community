/**
 * PO-2043 — agent and skill nodes keep their construct keys (Claude-Code
 * frontmatter: name, tools, allowed-tools … plus reads, writes, mode, drive,
 * source, runs) through REST create/update, POST /publish (ctx push) and MCP.
 * Stored as `metadata.construct` — the engine's extra-frontmatter extension
 * point, where schedule and model already live.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: { apiKey: string };
let nestId: string;

async function callTool(name: string, args: Record<string, unknown>) {
  const res = await app.request(`/nests/${nestId}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${owner.apiKey}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const text = await res.text();
  const line = text.split("\n").find((l) => l.startsWith("data: "));
  const body = line ? JSON.parse(line.slice(6)) : JSON.parse(text);
  return { isError: !!body.result.isError, text: body.result.content.map((c: any) => c.text).join("") };
}

const create = (body: Record<string, unknown>) =>
  jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { content: "Body.", ...body }, owner.apiKey);
const patch = (id: string, body: Record<string, unknown>) =>
  jsonRequest(app, "PATCH", `/nests/${nestId}/nodes/${id}`, body, owner.apiKey);
const read = async (id: string) =>
  (await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${id}`, undefined, owner.apiKey)).data.node;
const raw = async (id: string) =>
  (await app.request(`http://localhost/nests/${nestId}/nodes/${id}?format=raw&frontmatter=1`, {
    headers: { Authorization: `Bearer ${owner.apiKey}` },
  })).text();

const SURVEY = {
  name: "survey",
  "allowed-tools": ["read_files", "read_calendar"],
  reads: [],
  writes: ["me.md"],
  mode: "setup",
  drive: "setup",
};

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  owner = await registerUser(app, "owner@construct.test", "Owner");
  const nest = await jsonRequest(app, "POST", "/nests", { name: "Constructs" }, owner.apiKey);
  nestId = nest.data.nest.id;
});

afterAll(() => env.cleanup());

describe("construct keys on agent and skill nodes", () => {
  it("EX-1: a skill created with a construct block serves it back in JSON and in the raw frontmatter", async () => {
    const made = await create({ title: "Survey", type: "skill", folder: "steps", description: "Learn who they are", construct: SURVEY });
    expect(made.status, JSON.stringify(made.data)).toBe(201);
    const node = await read("nodes/steps/survey");
    expect(node.construct).toEqual(SURVEY);
    expect(node.description).toBe("Learn who they are");
    const text = await raw("nodes/steps/survey");
    expect(text).toMatch(/^\s+construct:$/m);
    expect(text).toMatch(/^\s+drive: setup$/m);
    expect(text).toMatch(/^\s+- me\.md$/m);
  });

  it("EX-2: PATCH replaces the block whole, and null removes it", async () => {
    await create({ title: "Clara", type: "agent", construct: { name: "clara", tools: ["read_files"], runs: "local" } });
    const set = await patch("nodes/clara", { construct: { name: "clara", writes: ["me.md"] } });
    expect(set.status, JSON.stringify(set.data)).toBe(200);
    expect((await read("nodes/clara")).construct).toEqual({ name: "clara", writes: ["me.md"] });
    const cleared = await patch("nodes/clara", { construct: null });
    expect(cleared.status, JSON.stringify(cleared.data)).toBe(200);
    expect((await read("nodes/clara")).construct).toBeUndefined();
    expect(await raw("nodes/clara")).not.toMatch(/construct:/);
  });

  it("EX-3: a document node refuses a construct block on create and update", async () => {
    const made = await create({ title: "Plain", construct: { name: "x" } });
    expect(made.status).toBe(400);
    expect(JSON.stringify(made.data)).toMatch(/construct is only valid for agent and skill nodes/);
    await create({ title: "Plain two" });
    const set = await patch("nodes/plain-two", { construct: { name: "x" } });
    expect(set.status).toBe(400);
  });

  it("EX-4: an unknown key, a wrong value or an oversized block is refused and nothing is written", async () => {
    const unknown = await create({ title: "Bad key", type: "agent", construct: { name: "a", secret: "x" } });
    expect(unknown.status).toBe(400);
    expect(JSON.stringify(unknown.data)).toMatch(/secret/);
    const wrong = await create({ title: "Bad value", type: "agent", construct: { tools: [1, 2] } });
    expect(wrong.status).toBe(400);
    expect(JSON.stringify(wrong.data)).toMatch(/tools/);
    const big = await create({ title: "Too big", type: "agent", construct: { reads: Array.from({ length: 400 }, (_, i) => `node-${i}`) } });
    expect(big.status).toBe(400);
    expect(JSON.stringify(big.data)).toMatch(/4 KB|4096/);
    const listed = await jsonRequest(app, "GET", `/nests/${nestId}/nodes`, undefined, owner.apiKey);
    const ids = JSON.stringify(listed.data);
    expect(ids).not.toMatch(/bad-key|bad-value|too-big/);
  });

  it("EX-5: drive and runs take only their named values", async () => {
    const drive = await create({ title: "Bad drive", type: "skill", construct: { drive: "planning" } });
    expect(drive.status).toBe(400);
    expect(JSON.stringify(drive.data)).toMatch(/communication, organization, delegation, observation, setup/);
    const runs = await create({ title: "Bad runs", type: "agent", construct: { runs: "edge" } });
    expect(runs.status).toBe(400);
    expect(JSON.stringify(runs.data)).toMatch(/local, cloud/);
  });

  it("EX-6: POST /publish (ctx push) stores construct, schedule, model and description", async () => {
    const pub = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/publish`,
      {
        documents: [
          {
            title: "Observer",
            content: "Watch and propose.",
            type: "agent",
            folder: "agents",
            description: "Watches sessions",
            schedule: "0 8 * * 1-5",
            model: "claude-sonnet-5-6",
            construct: { name: "observer", tools: ["read_files"], drive: "observation", runs: "cloud" },
          },
        ],
      },
      owner.apiKey,
    );
    expect(pub.status, JSON.stringify(pub.data)).toBe(201);
    const node = await read("nodes/agents/observer");
    expect(node.construct).toEqual({ name: "observer", tools: ["read_files"], drive: "observation", runs: "cloud" });
    expect(node.schedule).toBe("0 8 * * 1-5");
    expect(node.model).toBe("claude-sonnet-5-6");
    expect(node.description).toBe("Watches sessions");
  });

  it("EX-6: a bad construct block in a push fails that document only", async () => {
    const pub = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/publish`,
      {
        documents: [
          { title: "Good push", content: "x", type: "agent", construct: { name: "good" } },
          { title: "Bad push", content: "x", type: "agent", construct: { nope: "x" } },
        ],
      },
      owner.apiKey,
    );
    expect(pub.status, JSON.stringify(pub.data)).toBe(201);
    expect(JSON.stringify(pub.data.failed)).toMatch(/Bad push/);
    expect((await read("nodes/good-push")).construct).toEqual({ name: "good" });
  });

  it("EX-7: MCP context_create and context_update carry construct, and context_get shows it", async () => {
    const made = await callTool("context_create", { title: "Retriever", type: "agent", content: "Find things.", construct: { name: "retriever", drive: "observation" } });
    expect(made.isError, made.text).toBe(false);
    expect((await read("nodes/retriever")).construct).toEqual({ name: "retriever", drive: "observation" });
    const upd = await callTool("context_update", { id: "nodes/retriever", construct: { name: "retriever", runs: "local" } });
    expect(upd.isError, upd.text).toBe(false);
    expect((await read("nodes/retriever")).construct).toEqual({ name: "retriever", runs: "local" });
    const got = await callTool("context_get", { id: "nodes/retriever" });
    expect(got.text).toMatch(/construct/);
    expect(got.text).toMatch(/retriever/);
    const bad = await callTool("context_create", { title: "Plain mcp", content: "x", construct: { name: "x" } });
    expect(bad.isError).toBe(true);
  });

  it("EX-9: re-typing an agent to a document clears its construct block", async () => {
    await create({ title: "Retype me", type: "agent", construct: { name: "r" } });
    const set = await patch("nodes/retype-me", { type: "document" });
    expect(set.status, JSON.stringify(set.data)).toBe(200);
    expect((await read("nodes/retype-me")).construct).toBeUndefined();
    expect(await raw("nodes/retype-me")).not.toMatch(/construct:/);
  });
});

describe("construct keys survive a hosted → pull → push round trip", () => {
  it("EX-10: the raw frontmatter a pull reads carries metadata.construct, and pushing it back to another nest keeps it", async () => {
    const block = { name: "planner", tools: ["read_files"], writes: ["goals"], drive: "organization", runs: "cloud" };
    const made = await create({ title: "Planner", type: "agent", folder: "agents", construct: block });
    expect(made.status, JSON.stringify(made.data)).toBe(201);
    // What a pull reads: the stored frontmatter, verbatim.
    const text = await raw("nodes/agents/planner");
    const front = text.match(/^---\n([\s\S]*?)\n---/);
    expect(front, text).toBeTruthy();
    const fm = (await import("js-yaml")).load(front![1]) as Record<string, any>;
    expect(fm.metadata?.construct).toEqual(block);
    // Push the pulled document to a second nest, the way ctx push sends it.
    const other = await jsonRequest(app, "POST", "/nests", { name: "Round Trip" }, owner.apiKey);
    const otherId = other.data.nest.id;
    const pub = await jsonRequest(
      app,
      "POST",
      `/nests/${otherId}/publish`,
      { documents: [{ title: fm.title, content: "Plan.", type: fm.type, folder: "agents", construct: fm.metadata.construct }] },
      owner.apiKey,
    );
    expect(pub.status, JSON.stringify(pub.data)).toBe(201);
    const back = await jsonRequest(app, "GET", `/nests/${otherId}/nodes/nodes/agents/planner`, undefined, owner.apiKey);
    expect(back.data.node.construct).toEqual(block);
  });
});
