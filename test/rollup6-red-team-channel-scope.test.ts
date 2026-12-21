/**
 * Red team, rollup 6: channel Hootie now runs on Home's MCP provider (#733),
 * scoped to one nest. A channel answer is posted for every channel member,
 * so whatever a tool hands the model in a channel turn reaches that audience.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from "vitest";
import {
  describeModelError as realDescribeModelError,
  ModelRefusedError as RealModelRefusedError,
  ToolsRejectedError as RealToolsRejectedError,
} from "../src/hootie/model.js";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

type AskModule = typeof import("../src/agents/ask-nest.js");
let ask: AskModule;
const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
const GENERAL = "nodes/channels/general";
const TEST_GATEWAY = { baseUrl: "http://127.0.0.1:9", key: "sk-po-test", defaultModel: "default-claude/claude-sonnet-5" };
type User = { apiKey: string; userId: string; email: string; cookie: string };
const enc = encodeURIComponent;

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: User, alice: User, rita: User;
let nestId: string, pelican: string, leadsNest: string;

type Round = { text?: string; calls?: Array<{ name: string; input: unknown }> };
let scriptedRounds: Round[] = [];
let modelRounds: Array<{ system: string; messages: any[]; tools: string[] }> = [];

beforeAll(() => {
  vi.doMock("../src/hootie/model.js", () => ({
    streamRound: async function* (params: { system: string; messages: any[]; tools?: Array<{ name: string }> }) {
      const n = modelRounds.push({ system: params.system, messages: JSON.parse(JSON.stringify(params.messages)), tools: (params.tools ?? []).map((t) => t.name) });
      const round = scriptedRounds.shift() ?? { text: "Hoot." };
      if (round.text) yield round.text;
      const toolCalls = (round.calls ?? []).map((c, i) => ({ id: `call_${n}_${i}`, name: c.name, input: c.input }));
      return { toolCalls, assistant: [...(round.text ? [{ type: "text", text: round.text }] : []), ...toolCalls.map((c) => ({ type: "tool_use", ...c }))] };
    },
    streamAnswer: async function* () {
      yield "Hoot.";
    },
    describeModelError: realDescribeModelError,
    ModelRefusedError: RealModelRefusedError,
    ToolsRejectedError: RealToolsRejectedError,
  }));
});
afterAll(() => vi.doUnmock("../src/hootie/model.js"));

async function rpc(path: string, method: string, params: Record<string, unknown>, apiKey: string) {
  const res = await app.request(path, { method: "POST", headers: { ...MCP_HEADERS, Authorization: `Bearer ${apiKey}` }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const ct = res.headers.get("content-type") || "";
  if (ct.includes("application/json")) return { status: res.status, body: await res.json() };
  const text = await res.text();
  const line = text.split("\n").find((l: string) => l.startsWith("data: "));
  return { status: res.status, body: line ? JSON.parse(line.slice("data: ".length)) : { raw: text } };
}
async function callTool(apiKey: string, name: string, args: Record<string, unknown>, nest = nestId) {
  const { status, body } = await rpc(`/nests/${nest}/mcp`, "tools/call", { name, arguments: args }, apiKey);
  return { status, text: String(body?.result?.content?.[0]?.text ?? body?.error?.message ?? ""), isError: body?.result?.isError === true || !!body?.error };
}
const postIn = (u: User, body: string, node = GENERAL) => jsonRequest(app, "POST", `/nests/${nestId}/nodes/${enc(node)}/annotations`, { body }, u.apiKey);
const toolResultsText = () => JSON.stringify(modelRounds.slice(1).map((r) => r.messages.at(-1)));

beforeAll(async () => {
  env = setupTestEnv();
  process.env.EXPERIMENTAL_AGENT_STREAM = "true";
  process.env.HOOTIE_ENABLED = "true";
  process.env.TEAM_CHAT_ENABLED = "true";
  app = await createTestApp("key", { ownerEmail: "olivia@rt6.test", features: ["byok"], gateway: TEST_GATEWAY });
  ask = await import("../src/agents/ask-nest.js");
  owner = (await registerUser(app, "olivia@rt6.test", "Olivia Owner")) as User;
  alice = (await registerUser(app, "alice@rt6.test", "Alice Writer")) as User;
  await resetAuthRateLimit();
  rita = (await registerUser(app, "rita@rt6.test", "Rita Reader")) as User;
  await resetAuthRateLimit();
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Team" }, owner.apiKey)).data.nest.id;
  pelican = (await jsonRequest(app, "POST", "/nests", { name: "Project Pelican acquisition" }, owner.apiKey)).data.nest.id;
  for (const [u, permission] of [[alice, "write"], [rita, "read"]] as const) {
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: u.email, permission }, owner.apiKey)).status).toBeLessThan(300);
  }
  expect((await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "general", purpose: "Everything" }, owner.apiKey)).status).toBe(201);
  for (const u of [alice, rita]) await jsonRequest(app, "POST", `/nests/${nestId}/channels/general/members`, { member: u.email }, owner.apiKey);
  expect((await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "leadership", private: true }, owner.apiKey)).status).toBeLessThan(300);
  const secret = await postIn(owner, "The acquisition code is ZEBRAFORTYTWO, keep it quiet.", "nodes/channels/leadership");
  expect(secret.status, JSON.stringify(secret.data)).toBeLessThan(300);
  const leads = await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "leads", private: true, own_nest: true }, owner.apiKey);
  expect(leads.status, JSON.stringify(leads.data)).toBe(201);
  leadsNest = leads.data.channel.nest.id;
  await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Pricing plan", content: "Three tiers." }, owner.apiKey);
}, 120_000);

afterAll(async () => {
  await ask.settleNestAsks();
  env.cleanup();
});
beforeEach(() => {
  scriptedRounds = [];
  modelRounds = [];
});
afterEach(async () => {
  await ask.settleNestAsks();
});

describe("RT6-C: what a channel turn can hand to the channel's audience", () => {
  it("RT6-C1: a channel turn in #general must not list the asker's other nests (nest_index escapes the nest scope)", async () => {
    // Sanity: rita can't see Pelican herself.
    scriptedRounds = [{ calls: [{ name: "call_tool", input: { tool: "nest_index", arguments: {} } }] }, { text: "Here you go." }];
    expect((await postIn(owner, "@hootie which projects are we on?")).status).toBe(201);
    await ask.settleNestAsks();
    expect(modelRounds.length).toBeGreaterThanOrEqual(2);
    expect(toolResultsText()).not.toContain("Project Pelican");
  });

  it("RT6-C2: a channel turn in public #general must not read the private #leadership channel's messages", async () => {
    scriptedRounds = [{ calls: [{ name: "call_tool", input: { tool: "context_channels", arguments: { action: "read", channel: "leadership" } } }] }, { text: "ok" }];
    expect((await postIn(owner, "@hootie what's new in leadership?")).status).toBe(201);
    await ask.settleNestAsks();
    expect(toolResultsText()).not.toContain("ZEBRAFORTYTWO");
  });

  it("RT6-C3: a search from a channel turn in public #general must not surface private-channel messages", async () => {
    scriptedRounds = [{ calls: [{ name: "call_tool", input: { tool: "context_search", arguments: { query: "acquisition code" } } }] }, { text: "ok" }];
    expect((await postIn(owner, "@hootie find the acquisition code")).status).toBe(201);
    await ask.settleNestAsks();
    expect(toolResultsText()).not.toContain("ZEBRAFORTYTWO");
  });

  it("RT6-C4: a nest-scoped API key asking through context_ask_nest gains no view of the person's other nests", async () => {
    const minted = await jsonRequest(app, "POST", "/auth/keys", { label: "team-only agent", nest_id: nestId }, owner.apiKey);
    expect(minted.status, JSON.stringify(minted.data)).toBe(201);
    const key = minted.data.api_key;
    // The key itself can't see Pelican.
    expect((await callTool(key, "context_list", {}, pelican)).isError).toBe(true);
    scriptedRounds = [{ calls: [{ name: "call_tool", input: { tool: "nest_index", arguments: {} } }] }, { text: "done" }];
    const r = await callTool(key, "context_ask_nest", { channel: "general", question: "which nests are there?" });
    expect(r.isError, r.text).toBe(false);
    expect(toolResultsText()).not.toContain("Project Pelican");
  });

  it("RT6-C5: a reader's channel turn files no card", async () => {
    scriptedRounds = [{ calls: [{ name: "call_tool", input: { tool: "context_create", arguments: { title: "Reader wrote this", content: "x" } } }] }, { text: "ok" }];
    const t = await postIn(rita, "@hootie create a doc called Reader wrote this");
    await ask.settleNestAsks();
    const view = await jsonRequest(app, "GET", `/nests/${nestId}/channels/general?thread=${t.data.thread.id}`, undefined, rita.apiKey);
    const msgs = [view.data.thread.post, ...view.data.thread.replies];
    expect(msgs.filter((m: any) => m.confirm)).toHaveLength(0);
  });

  it("RT6-C6: in a private channel with its own nest, no write tool is offered and none can be called", async () => {
    scriptedRounds = [
      { calls: [{ name: "call_tool", input: { tool: "context_create", arguments: { title: "Leaked to Team", content: "leads only" } } }] },
      { calls: [{ name: "app_write", input: { nest: nestId, app: "Leak", file: "data", content: "id:key,v\n1,x" } }] },
      { text: "ok" },
    ];
    const t = await postIn(owner, "@hootie save this into a doc", "nodes/channels/leads");
    expect(t.status, JSON.stringify(t.data)).toBeLessThan(300);
    await ask.settleNestAsks();
    expect(modelRounds[0].tools).not.toEqual(expect.arrayContaining(["app_write"]));
    expect(modelRounds[0].tools).not.toEqual(expect.arrayContaining(["app_edit"]));
    const view = await jsonRequest(app, "GET", `/nests/${nestId}/channels/leads?thread=${t.data.thread.id}`, undefined, owner.apiKey);
    const msgs = [view.data.thread.post, ...view.data.thread.replies];
    expect(msgs.filter((m: any) => m.confirm)).toHaveLength(0);
    expect(leadsNest).toBeTruthy();
  });

  it("RT6-C7: a channel member who isn't the asker can't see or confirm the asker's card", async () => {
    scriptedRounds = [{ calls: [{ name: "call_tool", input: { tool: "context_create", arguments: { title: "Alice task", content: "x" } } }] }, { text: "proposed" }];
    const t = await postIn(alice, "@hootie create a doc called Alice task");
    await ask.settleNestAsks();
    const mine = await jsonRequest(app, "GET", `/nests/${nestId}/channels/general?thread=${t.data.thread.id}`, undefined, alice.apiKey);
    const card = [mine.data.thread.post, ...mine.data.thread.replies].find((m: any) => m.confirm)?.confirm?.card;
    expect(card?.batch).toBeTruthy();
    const theirs = await jsonRequest(app, "GET", `/nests/${nestId}/channels/general?thread=${t.data.thread.id}`, undefined, owner.apiKey);
    expect(JSON.stringify(theirs.data)).not.toContain(card.batch);
    const res = await app.request("/hootie/confirm", { method: "POST", headers: { "Content-Type": "application/json", Cookie: owner.cookie }, body: JSON.stringify({ batch: card.batch, approve: [{ id: "a1" }] }) });
    expect(res.status).toBe(404);
  });
});
