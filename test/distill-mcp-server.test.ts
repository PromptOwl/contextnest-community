/**
 * The "mcp_server" distill source (src/distill/sources/mcp.ts): the server
 * calls one tool on a remote MCP server. Each example M1 … M4 is one test
 * with the same id.
 *
 * The app is real. The MCP server is a fake connector (setMcpConnector), the
 * model is a fake behind createTurn.
 *
 * A failure inside the read (an isError answer, a missing env value) happens
 * in the background job: POST /distill/jobs answers 202 and the job fails.
 * The tests check the 400 at the source and the error text of the job.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createTestApp, jsonRequest, registerUser, resetAuthRateLimit, settleSeals, setupTestEnv } from "./helpers";
import { mcpServerSource as pureSource } from "../src/distill/sources/mcp.js";
import type { McpConnector } from "../src/metacognition/mcp-client.js";

// ─── the fake MCP server ────────────────────────────────────────────────────

const mcp = {
  connects: [] as Array<{ server: unknown; token: string | null; opts: unknown }>,
  toolCalls: [] as Array<{ name: string; args: Record<string, unknown> }>,
  closed: 0,
  answer: { text: "", isError: false },
  reset() {
    this.connects = [];
    this.toolCalls = [];
    this.closed = 0;
    this.answer = { text: "Roadmap: ship the blue widget in June. The parts come from Acme in Leeds.", isError: false };
  },
  connector: (async (server, token, opts) => {
    mcp.connects.push({ server, token, opts });
    return {
      listTools: async () => [],
      callTool: async (name, args) => {
        mcp.toolCalls.push({ name, args });
        return mcp.answer;
      },
      close: async () => {
        mcp.closed++;
      },
    };
  }) as McpConnector,
};

// ─── the app ────────────────────────────────────────────────────────────────

const URL_ = "https://mcp.notion.test/mcp";
const BASE = { url: URL_, tool: "search" };
const MODEL_ENV = { ANTHROPIC_API_KEY: "sk-own-gateway", ANTHROPIC_BASE_URL: "https://llm.own.test" };
const shellKeys = Object.fromEntries(Object.keys(MODEL_ENV).map((k) => [k, process.env[k]]));
const noFetch = async () => {
  throw new Error("no HTTP in this test");
};

type Person = Awaited<ReturnType<typeof registerUser>> & { nestId: string };
let env: ReturnType<typeof setupTestEnv>;
let app: any;
let people = 0;

beforeAll(async () => {
  vi.doMock("../src/metacognition/model.js", async () => ({
    ...(await vi.importActual<typeof import("../src/metacognition/model.js")>("../src/metacognition/model.js")),
    createTurn: async (params: any) => {
      const reply = /PASS 2 of 2/.test(params.request.system)
        ? { nodes: [{ title: `Roadmap overview ${Math.random().toString(36).slice(2, 8)}`, type: "overview", tags: ["roadmap"], body: "The widget ships in June." }] }
        : { notes: [{ type: "overview", title: "Roadmap", facts: ["The widget ships in June"], source: URL_ }] };
      return { content: [{ type: "text", text: JSON.stringify(reply) }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } };
    },
  }));
  env = setupTestEnv();
  Object.assign(process.env, MODEL_ENV);
  app = await createTestApp("key");
});
afterAll(async () => {
  await settle();
  await settleSeals();
  (await import("../src/metacognition/mcp-client.js")).setMcpConnector(null);
  vi.doUnmock("../src/metacognition/model.js");
  for (const [k, v] of Object.entries(shellKeys)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await env.cleanup();
});
beforeEach(async () => {
  mcp.reset();
  Object.assign(process.env, MODEL_ENV);
  // The instance of the app: createTestApp reset the modules.
  (await import("../src/metacognition/mcp-client.js")).setMcpConnector(mcp.connector);
  await resetAuthRateLimit();
});
afterEach(() => settle());

async function settle() {
  const { settleDistills } = await import("../src/distill/service.js");
  await settleDistills();
}
const db = async () => (await import("../src/db/client.js")).getDb();
const all = async (sql: string, params: unknown[] = []) => (await (await db()).all(sql, params as any)) as Array<Record<string, any>>;
const source = async () => (await import("../src/distill/sources/mcp.js")).mcpServerSource;

async function person(): Promise<Person> {
  await resetAuthRateLimit();
  const p = await registerUser(app, `m${++people}@mcp-server.test`);
  return { ...p, nestId: (await jsonRequest(app, "POST", "/onboarding/nest", {}, p.apiKey)).data.nest.id };
}
async function setEnv(nestId: string, key: string, value: string) {
  const { encryptSecret } = await import("../src/shared/secret-box.js");
  await (await db()).run("INSERT INTO nest_env (nest_id, key, value, updated_by, updated_at) VALUES (?, ?, ?, ?, ?)", [nestId, key, await encryptSecret(value), "test", new Date().toISOString()]);
}
async function startAndFinish(p: Person, src: Record<string, unknown>, nestId = p.nestId) {
  const r = await jsonRequest(app, "POST", "/distill/jobs", { nest_id: nestId, source: { kind: "mcp_server", ...src } }, p.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBe(202);
  await settle();
  return (await jsonRequest(app, "GET", `/distill/jobs/${r.data.job.id}`, undefined, p.apiKey)).data.job;
}

// ─── the examples ───────────────────────────────────────────────────────────

describe("the mcp_server source", () => {
  it.each<[string, Record<string, unknown>, RegExp]>([
    ["an http:// address", { ...BASE, url: "http://mcp.notion.test/mcp" }, /Only https/],
    ["a private host", { ...BASE, url: "https://10.0.0.5/mcp" }, /private or local/],
    ["a local host name", { ...BASE, url: "https://localhost/mcp" }, /private or local/],
    ["a tool name with a space", { ...BASE, tool: "search docs" }, /source\.tool must be/],
    ["an empty tool name", { ...BASE, tool: "" }, /source\.tool must be/],
    ["args that are an array", { ...BASE, args: [{ q: "x" }] }, /source\.args must be a JSON object/],
    ["args that are a string", { ...BASE, args: '{"q":"x"}' }, /source\.args must be a JSON object/],
    ["an auth_env that does not start with MCP_", { ...BASE, auth_env: "NOTION_TOKEN" }, /starts with MCP_/],
    ["an auth_env in lower case", { ...BASE, auth_env: "MCP_notion" }, /starts with MCP_/],
  ])("M1 parse refuses %s", (_name, input, msg) => {
    expect(() => pureSource.parse(input)).toThrow(msg);
  });

  it("M1 parse keeps a valid input, and POST /distill/jobs refuses an http:// address with 400", async () => {
    expect(pureSource.parse({ ...BASE, args: { query: "roadmap" }, auth_env: " MCP_NOTION_TOKEN " })).toEqual({ url: URL_, tool: "search", args: { query: "roadmap" }, auth_env: "MCP_NOTION_TOKEN" });
    expect(pureSource.parse(BASE)).toEqual({ url: URL_, tool: "search", args: {}, auth_env: null });
    const p = await person();
    const r = await jsonRequest(app, "POST", "/distill/jobs", { nest_id: p.nestId, source: { kind: "mcp_server", ...BASE, url: "http://mcp.notion.test/mcp" } }, p.apiKey);
    expect(r.status).toBe(400);
    expect(mcp.connects).toEqual([]);
  });

  it("M2 the tool is called with the args, its text becomes the section, and the connector gets publicOnly: true", async () => {
    const src = await source();
    const ref = src.parse({ ...BASE, args: { query: "roadmap", limit: 5 } });
    const doc = await src.fetch(ref, { userId: "u1", nestId: "n1", fetchImpl: noFetch });
    expect(doc).toEqual({
      title: "search on mcp.notion.test",
      kind: "mcp_server",
      url: URL_,
      sections: [{ locator: `${URL_} (search)`, text: mcp.answer.text }],
      folder: "mcp.notion.test-search",
    });
    expect(mcp.connects).toEqual([{ server: { name: "distill", url: URL_, allowed_tools: ["search"] }, token: null, opts: { publicOnly: true } }]);
    expect(mcp.toolCalls).toEqual([{ name: "search", args: { query: "roadmap", limit: 5 } }]);
    expect(mcp.closed).toBe(1);
  });

  it("M2 an isError answer is a 400 with the tool text, and the job fails with that text", async () => {
    mcp.answer = { text: "Unknown database id abc-123", isError: true };
    const src = await source();
    await expect(src.fetch(src.parse(BASE), { userId: "u1", nestId: "n1", fetchImpl: noFetch })).rejects.toMatchObject({
      statusCode: 400,
      message: expect.stringContaining("Unknown database id abc-123"),
    });
    expect(mcp.closed).toBe(1);

    const p = await person();
    const job = await startAndFinish(p, BASE);
    expect(job.status).toBe("failed");
    expect(job.error).toContain("The MCP tool returned an error: Unknown database id abc-123");
  });

  it("M3 an auth_env from a person with write (editor) access is refused with 403", async () => {
    const owner = await person();
    const editor = await person();
    await setEnv(owner.nestId, "MCP_NOTION_TOKEN", "notion-secret-token");
    const share = await jsonRequest(app, "POST", `/nests/${owner.nestId}/collaborators`, { email: editor.email, permission: "write" }, owner.apiKey);
    expect(share.status, JSON.stringify(share.data)).toBeLessThan(300);
    const r = await jsonRequest(app, "POST", "/distill/jobs", { nest_id: owner.nestId, source: { kind: "mcp_server", ...BASE, auth_env: "MCP_NOTION_TOKEN" } }, editor.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(403);
    expect(r.data.error).toMatch(/nest owner or admin/);
    expect(mcp.connects).toEqual([]);
    expect(await all("SELECT id FROM distill_jobs WHERE user_id = ?", [editor.userId])).toEqual([]);
    // The same editor with no token may distill the server.
    const job = await startAndFinish(editor, BASE, owner.nestId);
    expect(job.status, job.error).toBe("done");
    expect(mcp.connects.map((c) => c.token)).toEqual([null]);
  });

  it("M3 an auth_env from the owner sends the nest env value to the connector as the token", async () => {
    const owner = await person();
    await setEnv(owner.nestId, "MCP_NOTION_TOKEN", "notion-secret-token");
    const job = await startAndFinish(owner, { ...BASE, args: { query: "roadmap" }, auth_env: "MCP_NOTION_TOKEN" });
    expect(job.status, job.error).toBe("done");
    expect(job).toMatchObject({ source_kind: "mcp_server", url: "MCP search on mcp.notion.test" });
    expect(mcp.connects).toEqual([{ server: { name: "distill", url: URL_, allowed_tools: ["search"] }, token: "notion-secret-token", opts: { publicOnly: true } }]);
    expect(JSON.stringify(job)).not.toContain("notion-secret-token");
  });

  it("M3 a missing env value is a 400, and the job fails with that text", async () => {
    const owner = await person();
    const src = await source();
    await expect(src.fetch(src.parse({ ...BASE, auth_env: "MCP_MISSING" }), { userId: owner.userId, nestId: owner.nestId, fetchImpl: noFetch })).rejects.toMatchObject({
      statusCode: 400,
      message: expect.stringMatching(/The nest has no value for MCP_MISSING/),
    });
    const job = await startAndFinish(owner, { ...BASE, auth_env: "MCP_MISSING" });
    expect(job.status).toBe("failed");
    expect(job.error).toMatch(/The nest has no value for MCP_MISSING/);
    expect(mcp.connects).toEqual([]);
  });

  it('M4 a schedule with kind "mcp_server" can be created; kind "mcp" cannot', async () => {
    const p = await person();
    const body = { name: "Notion roadmap", nest_id: p.nestId, every_minutes: 60 };
    const ok = await jsonRequest(app, "POST", "/distill/schedules", { ...body, source: { kind: "mcp_server", ...BASE, args: { query: "roadmap" } } }, p.apiKey);
    expect(ok.status, JSON.stringify(ok.data)).toBe(201);
    expect(ok.data.schedule).toMatchObject({ enabled: true, locator: "MCP search on mcp.notion.test", source: { kind: "mcp_server", tool: "search" } });

    const agentOnly = await jsonRequest(app, "POST", "/distill/schedules", { ...body, source: { kind: "mcp", what: 'the Notion page "Roadmap"' } }, p.apiKey);
    expect(agentOnly.status).toBe(400);
    expect(agentOnly.data.code).toBe("needs_server_read");
    expect(mcp.connects).toEqual([]);
  });
});
