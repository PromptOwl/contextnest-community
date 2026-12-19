/**
 * PO-1811 EX-9: the MCP wire contract does not move with the dependency upgrade.
 *
 * zod (top level) builds every tool's input schema and the SDK's argument
 * validation messages; hono and the SDK carry them. Given the same keys, when
 * an agent lists the tools, it gets the same tools/list as recorded before the
 * upgrade (test/characterization/__golden__/po-1811-mcp-wire.json): for a full
 * key, a read-only key and a headless access key, on the per-nest endpoint and
 * on the server-level `/mcp`. And invalid arguments (a number for a string,
 * a missing required argument, a value outside an enum) get the same error.
 *
 * Every feature switch the e2e server turns on (tests/e2e-server/lib.mjs
 * FEATURE_ENV) is on here too, so the workflow-plane, metacognition and
 * Surfaces tools are listed, whose schemas zod generates (z.toJSONSchema), and
 * a switch left in the shell cannot change the list.
 *
 * A later change that adds or edits a tool on purpose re-captures this golden
 * in its own PR.
 *
 * Recording the golden: CAPTURE_GOLDEN=1 npx vitest run test/mcp-wire-golden.test.ts
 * on the tree before an upgrade. After an upgrade a difference is a behaviour
 * change to report, never a fixture to refresh.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Golden, makeNormalizer, type Normalizer } from "./characterization/golden.js";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";
import { FEATURE_ENV } from "../tests/e2e-server/lib.mjs";

const golden = new Golden("po-1811-mcp-wire");

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let nestId: string;
let fullKey: string;
let readKey: string;
let headlessKey: string;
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

/** tools/list, sorted by name, with the run-varying ids blanked. */
async function toolsList(path: string, key: string) {
  const { status, message } = await rpc(path, key, "tools/list");
  expect(status, `tools/list on ${path} answered ${status}: ${JSON.stringify(message).slice(0, 300)}`).toBe(200);
  expect(message.error, `tools/list on ${path}`).toBeUndefined();
  const tools = [...message.result.tools].sort((a: any, b: any) => a.name.localeCompare(b.name));
  return JSON.parse(norm(JSON.stringify(tools)));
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
  const read = await jsonRequest(app, "POST", "/auth/keys", { label: "po1811-read", nest_id: nestId, capability: "read" }, fullKey);
  expect(read.status, JSON.stringify(read.data)).toBe(201);
  readKey = read.data.api_key;
  const on = await jsonRequest(app, "PUT", `/nests/${nestId}/headless`, { enabled: true }, fullKey);
  expect(on.status, JSON.stringify(on.data)).toBe(200);
  const access = await jsonRequest(app, "POST", `/nests/${nestId}/headless/keys`, { label: "PO-1811 buyer" }, fullKey);
  expect(access.status, JSON.stringify(access.data)).toBe(201);
  headlessKey = access.data.api_key;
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
  it("EX-9 tools/list for a full key, a read-only key and a headless key (per-nest and server-level /mcp) is unchanged", async () => {
    // Given a full key, a read-only key and a headless access key on one nest.
    const surfaces: Array<[string, string, string]> = [
      ["full key, per-nest", `/nests/${nestId}/mcp`, fullKey],
      ["full key, server-level", "/mcp", fullKey],
      ["read-only key, per-nest", `/nests/${nestId}/mcp`, readKey],
      ["read-only key, server-level", "/mcp", readKey],
      ["headless key, per-nest", `/nests/${nestId}/mcp`, headlessKey],
      ["headless key, server-level", "/mcp", headlessKey],
    ];
    // When each lists the tools on each endpoint.
    // (A tool that is the same on every surface is recorded once, under its
    // name; a surface that serves a different definition gets its own entry.)
    const definitions = new Map<string, { ref: string; json: string; tool: unknown }>();
    const variants: Array<{ ref: string; tool: unknown }> = [];
    for (const [label, path, key] of surfaces) {
      const tools = await toolsList(path, key);
      const refs = tools.map((tool: { name: string }) => {
        const json = JSON.stringify(tool);
        const first = definitions.get(tool.name);
        if (!first) {
          definitions.set(tool.name, { ref: tool.name, json, tool });
          return tool.name;
        }
        if (first.json === json) return first.ref;
        const ref = `${tool.name} (${label})`;
        variants.push({ ref, tool });
        return ref;
      });
      // Then each surface lists the recorded tools,
      golden.check(`tools/list ${label}`, refs);
    }
    // with the recorded names, descriptions, input schemas and annotations.
    for (const { ref, tool } of [...definitions.values(), ...variants]) golden.check(`tool ${ref}`, tool);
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
