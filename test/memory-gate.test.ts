/**
 * Memory on a read-only server (suspended by PromptOwl, offline-locked, or
 * unlicensed past the Free tier): every Memory change is refused, by REST,
 * per-nest MCP, server MCP, a Hootie card's check and the scheduler, the same
 * way every other write is (auth/free-tier.ts writesAllowed). Reads stay open.
 *
 * Memory's REST routes sit ahead of the nest API's `use("*")` gate, so they
 * carry the gate themselves (src/memory/rule-routes.ts); the service checks it
 * again for the paths that never pass through HTTP (service.assertWritable).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from "vitest";
import { setupTestEnv, createTestApp, jsonRequest, registerUser, seedPeople } from "./helpers.js";
import { FREE_TIER_MAX_USERS } from "../src/auth/free-tier.js";

const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
const RULE = {
  kind: "forget",
  name: "Old pricing notes",
  config: {
    scope: { folders: ["/pricing"], tags: [] },
    due_when: { untouched_days: 120 },
    prompt: "Retire a note when a newer note replaces it. Keep the rest.",
    cadence: { unit: "week", every: 1, weekday: "mon", at: "06:00" },
  },
};

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let key: string;
let userId: string;
let nestId: string;
let ruleId: string;
// Read by the mocked license on every call: flip it per test.
const overrides: Record<string, unknown> = {};

async function mcp(path: string, args: Record<string, unknown>) {
  const res = await app.request(path, {
    method: "POST",
    headers: { ...MCP_HEADERS, Authorization: `Bearer ${key}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "context_memory_rules", arguments: args } }),
  });
  const ct = res.headers.get("content-type") || "";
  const raw = await res.text();
  const body = ct.includes("application/json") ? JSON.parse(raw) : JSON.parse(raw.split("\n").find((l: string) => l.startsWith("data: "))!.slice(6));
  const text = body.error ? String(body.error.message) : body.result.content.map((c: any) => c.text).join("");
  return { status: res.status as number, text, isError: !!body.error || !!body.result?.isError };
}

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key", { licenseOverrides: overrides });
  const u = await registerUser(app, "dana@example.com", "Dana Whitfield");
  key = u.apiKey;
  userId = u.userId;
  const nest = await jsonRequest(app, "POST", "/nests", { name: "Northwind Ops" }, key);
  expect(nest.status).toBe(201);
  nestId = nest.data.nest.id;
  const made = await jsonRequest(app, "POST", `/nests/${nestId}/memory/rules`, RULE, key);
  expect(made.status, JSON.stringify(made.data)).toBe(201);
  ruleId = made.data.rule_id;
});

afterAll(() => env.cleanup());
afterEach(() => {
  for (const k of Object.keys(overrides)) delete overrides[k];
});

/** Every Memory change over REST: each answers 503 with the nest API's body. */
const REST_WRITES = () =>
  [
    ["PATCH", `/nests/${nestId}/memory/settings`, { weekly_review_budget: 10 }],
    ["POST", `/nests/${nestId}/memory/preview`, RULE.config],
    ["POST", `/nests/${nestId}/memory/rules`, { ...RULE, name: "Another rule" }],
    ["PATCH", `/nests/${nestId}/memory/rules/${ruleId}`, { name: "Renamed" }],
    ["POST", `/nests/${nestId}/memory/rules/${ruleId}/run`, {}],
    ["POST", `/nests/${nestId}/memory/rules/${ruleId}/pause`, {}],
    ["POST", `/nests/${nestId}/memory/rules/${ruleId}/resume`, {}],
    ["POST", `/nests/${nestId}/memory/rules/${ruleId}/remove`, {}],
    ["PUT", `/nests/${nestId}/memory/rules/${ruleId}/autopilot`, { on: true }],
    ["POST", `/nests/${nestId}/memory/learn/some-schedule/pause`, {}],
    ["POST", `/nests/${nestId}/memory/retired/${encodeURIComponent("nodes/pricing/q3")}/restore`, {}],
    ["POST", `/nests/${nestId}/memory/retired/${encodeURIComponent("nodes/pricing/q3")}/ask-restore`, {}],
    ["POST", `/nests/${nestId}/deletion-requests/some-digest/decide`, { approve_line_ids: [] }],
  ] as const;

describe("Memory on a read-only server", () => {
  it("suspended: every Memory REST change answers 503 with the reason, and nothing changes", async () => {
    overrides.suspended = true;
    for (const [method, path, body] of REST_WRITES()) {
      const res = await jsonRequest(app, method, path, body, key);
      expect(res.status, `${method} ${path}`).toBe(503);
      expect(String(res.data.error), `${method} ${path}`).toMatch(/suspended|read-only/i);
    }
    delete overrides.suspended;
    const page = await jsonRequest(app, "GET", `/nests/${nestId}/memory/rules/${ruleId}`, undefined, key);
    expect(page.status).toBe(200);
    expect(page.data.rule.name).toBe(RULE.name);
    expect(page.data.rule.removed).toBe(false);
  });

  it("unlicensed past the Free tier: the same 503, while reads stay open", async () => {
    overrides.valid = false;
    await seedPeople(FREE_TIER_MAX_USERS + 1, "gate");
    const write = await jsonRequest(app, "POST", `/nests/${nestId}/memory/rules/${ruleId}/pause`, {}, key);
    expect(write.status).toBe(503);
    const read = await jsonRequest(app, "GET", `/nests/${nestId}/memory`, undefined, key);
    expect(read.status).toBe(200);
  });

  it("MCP: context_memory_rules refuses a change on the nest endpoint; the server endpoint has no such tool", async () => {
    overrides.suspended = true;
    const nestMcp = await mcp(`/nests/${nestId}/mcp`, { action: "pause", rule_id: ruleId });
    expect(nestMcp.isError).toBe(true);
    expect(nestMcp.text).toMatch(/suspended|read-only/i);
    // The server endpoint does not offer the tool at all, so it is no way around the gate.
    const serverMcp = await mcp("/mcp", { action: "pause", nest: nestId, rule_id: ruleId });
    expect(serverMcp.isError).toBe(true);
    expect(serverMcp.text).toMatch(/suspended|read-only|not found/i);
    delete overrides.suspended;
    const page = await jsonRequest(app, "GET", `/nests/${nestId}/memory/rules/${ruleId}`, undefined, key);
    expect(page.data.rule.state).not.toBe("paused");
  });

  it("paths that never pass through HTTP (a Hootie card's check, agent proposals) meet the same gate in the service", async () => {
    const svc = await import("../src/memory/service.js");
    await expect(svc.assertWritable(userId)).resolves.toBeUndefined();
    overrides.suspended = true;
    await expect(svc.assertWritable(userId)).rejects.toMatchObject({ status: 503, code: "read_only" });
    await expect(svc.pauseRule(nestId, ruleId, { userId, nestScope: null, readOnly: false, session: true }, true)).rejects.toMatchObject({ status: 503 });
    // Reads are not gated.
    await expect(svc.memoryScreen(nestId, { userId, nestScope: null, readOnly: false, session: true })).resolves.toBeTruthy();
  });

  it("the scheduler runs nothing while the server is read-only", async () => {
    overrides.suspended = true;
    const { tickMemoryScheduler } = await import("../src/memory/scheduler.js");
    expect(await tickMemoryScheduler()).toEqual([]);
  });
});
