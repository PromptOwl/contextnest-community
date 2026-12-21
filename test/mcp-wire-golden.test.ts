/**
 * PO-1811 EX-9: the MCP wire contract does not move with the dependency upgrade.
 *
 * zod (top level) generates tool input schemas (z.toJSONSchema) and the SDK's
 * argument validation messages; hono and the SDK carry them. When an agent
 * lists the tools, the tools in ZOD_TOOLS have the input schemas recorded before
 * the upgrade (test/characterization/__golden__/po-1811-mcp-wire.json). And
 * invalid arguments (a number for a string, a missing required argument, a
 * value outside an enum) get the same error.
 *
 * Only a sample is recorded, so that adding or rewording other tools does not
 * touch this golden. Which key sees which tool is not this file's to prove.
 *
 * Every feature switch the e2e server turns on (tests/e2e-server/lib.mjs
 * FEATURE_ENV) is on here too, so the workflow-plane and metacognition tools
 * are listed, and a switch left in the shell cannot change the list.
 *
 * Recording the golden: CAPTURE_GOLDEN=1 npx vitest run test/mcp-wire-golden.test.ts,
 * before a dependency upgrade or in a PR that edits one of these tools on
 * purpose. A difference after an upgrade is a behaviour change to report.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Golden, makeNormalizer, type Normalizer } from "./characterization/golden.js";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";
import { FEATURE_ENV } from "../tests/e2e-server/lib.mjs";

const golden = new Golden("po-1811-mcp-wire");

/** Tools whose input schemas zod generates: datetimes, enums, numbers, required and free-form fields. */
const ZOD_TOOLS = [
  "context_agent_ledger",
  "context_agent_run_start",
  "context_agent_run_step",
  "context_metacognition_schedule",
  "context_nest_stream",
  "context_opens_on",
];

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let nestId: string;
let fullKey: string;
let norm: Normalizer;
const savedEnv: Record<string, string | undefined> = {};

type RpcReply = { status: number; message: any };

async function rpc(path: string, key: string, method: string, params: Record<string, unknown> = {}, id = 1): Promise<RpcReply> {
  const res = await app.request(path, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
  });
  const text = await res.text();
  const ct = res.headers.get("content-type") || "";
  if (ct.includes("application/json")) return { status: res.status, message: JSON.parse(text) };
  const data = text.split("\n").find((l: string) => l.startsWith("data: "));
  return { status: res.status, message: data ? JSON.parse(data.slice(6)) : text };
}

beforeAll(async () => {
  for (const [name, value] of Object.entries(FEATURE_ENV)) {
    savedEnv[name] = process.env[name];
    process.env[name] = value;
  }
  env = setupTestEnv();
  app = await createTestApp("key");
  const owner = await registerUser(app, "po1811-wire@example.com", "Wire Owner");
  fullKey = owner.apiKey;
  const nest = await jsonRequest(app, "POST", "/nests", { name: "PO-1811 wire" }, fullKey);
  nestId = nest.data.nest.id;
  await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Wire doc", content: "# Wire doc\n\nBody.\n" }, fullKey);
  norm = makeNormalizer({ NEST_ID: nestId });
});

afterAll(async () => {
  golden.flush();
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await env?.cleanup();
});

describe("PO-1811 MCP wire contract", () => {
  it("EX-9 the input schemas zod generates for tools/list are unchanged", async () => {
    // Given a full key. When it lists the tools.
    const { status, message } = await rpc(`/nests/${nestId}/mcp`, fullKey, "tools/list");
    expect(status, JSON.stringify(message).slice(0, 300)).toBe(200);
    // Then each sampled tool has the recorded input schema.
    for (const name of ZOD_TOOLS) {
      const tool = message.result.tools.find((t: { name: string }) => t.name === name);
      expect(tool, `${name} is listed`).toBeDefined();
      golden.check(`inputSchema ${name}`, tool.inputSchema);
    }
  });

  it("EX-9 invalid arguments (query as a number, missing required, enum outside its list) get the same error text", async () => {
    // Given a full key. When tools are called with invalid arguments.
    const calls: Array<[string, string, Record<string, unknown>]> = [
      ["query as a number", "context_search", { query: 42 }],
      ["missing required", "context_search", {}],
      ["enum outside its list", "context_headless", { action: "explode" }],
      ["array for a string", "context_get", { title: ["Wire doc"] }],
    ];
    for (const [label, name, args] of calls) {
      const { status, message } = await rpc(`/nests/${nestId}/mcp`, fullKey, "tools/call", { name, arguments: args }, 7);
      // Then the status, the JSON-RPC error or tool error, and its text are the recorded ones.
      golden.check(`invalid arguments: ${label}`, JSON.parse(norm(JSON.stringify({ status, message }))));
      const failed = message.error !== undefined || message.result?.isError === true;
      expect(failed, `${label}: the call was refused`).toBe(true);
    }
  });
});
