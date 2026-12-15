/**
 * S2 (po-1865) — out of credits: one message, one step to fix. Also S1 EX-3,
 * EX-4, EX-5 (which key a call uses when the wallet is empty).
 *
 * The block applies only to calls on PromptOwl credits (credential source
 * "promptowl"): decided by credits.empty from the licence check, or by the
 * gateway answering a LiteLLM budget error mid-call. REST: 402
 * { code: "out_of_credits", error, top_up_url (admins only) }. MCP: isError,
 * the same text, code out_of_credits, top_up_url in structured data for admins.
 *
 * The model is the one thing mocked (src/hootie/model.js), as in
 * hootie-chat.test.ts / agents-c7-nest-in-conversation.test.ts.
 * Contract: .claude/scratch/contract.md (S1, S2).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import {
  describeModelError as realDescribeModelError,
  ModelRefusedError as RealModelRefusedError,
  ToolsRejectedError as RealToolsRejectedError,
} from "../src/hootie/model.js";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

const ADMIN_MSG = "This server has used all its PromptOwl credits. Top up to keep using AI. Nothing else is wrong.";
const MEMBER_MSG = "AI is paused on this server until your admin adds credits. They've been told.";
const TOP_UP = "https://app.promptowl.ai/billing/top-up?k=wxyz";
const GATEWAY = { baseUrl: "http://127.0.0.1:9", key: "sk-po-credits", defaultModel: "default-claude/claude-sonnet-5" };
const OWN_KEY = "sk-litellm-own-KEY";
const OWNER = "owner@credits.test";

/** What LiteLLM answers once a virtual key's budget is spent, as the SDK throws it. */
const BUDGET_BODY = {
  error: { message: "Budget has been exceeded! Current cost: 5.61, Max budget: 5.6", type: "budget_exceeded", param: null, code: "400" },
};
const budgetError = () =>
  Object.assign(new Error(`400 ${JSON.stringify(BUDGET_BODY)}`), { status: 400, error: BUDGET_BODY });

// ─── The mocked model ────────────────────────────────────────────────────
let scriptedError: (() => unknown) | null = null;
let roundKeys: Array<string | undefined> = [];
beforeAll(() => {
  vi.doMock("../src/hootie/model.js", () => ({
    streamRound: async function* (params: { apiKey?: string }) {
      roundKeys.push(params.apiKey);
      if (scriptedError) throw scriptedError();
      yield "Hoot.";
      return { toolCalls: [], assistant: [{ type: "text", text: "Hoot." }] };
    },
    streamAnswer: async function* (params: { apiKey?: string }) {
      roundKeys.push(params.apiKey);
      if (scriptedError) throw scriptedError();
      yield "Hoot.";
    },
    describeModelError: realDescribeModelError,
    ModelRefusedError: RealModelRefusedError,
    ToolsRejectedError: RealToolsRejectedError,
  }));
});
afterAll(() => vi.doUnmock("../src/hootie/model.js"));

// ─── Helpers ─────────────────────────────────────────────────────────────
type U = { apiKey: string; userId: string; email: string; cookie: string };

function parseSse(text: string): Array<{ event: string; data: any }> {
  return text
    .split("\n\n")
    .map((c) => c.trim())
    .filter(Boolean)
    .map((chunk) => {
      let event = "message";
      const data: string[] = [];
      for (const line of chunk.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data.push(line.slice(5).trim());
      }
      try {
        return { event, data: JSON.parse(data.join("\n")) };
      } catch {
        return { event, data: data.join("\n") };
      }
    });
}

/** One answer from a model-backed REST route: JSON (status + body) or SSE (events). */
async function call(app: any, path: string, u: U, body: unknown, via: "cookie" | "key") {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (via === "cookie") headers.Cookie = u.cookie;
  else headers.Authorization = `Bearer ${u.apiKey}`;
  const res = await app.request(path, { method: "POST", headers, body: JSON.stringify(body) });
  const text = await res.text();
  const sse = (res.headers.get("content-type") || "").includes("text/event-stream");
  let json: any = null;
  if (!sse) {
    try {
      json = JSON.parse(text);
    } catch {}
  }
  return { status: res.status as number, json, events: sse ? parseSse(text) : [] };
}

/** The out_of_credits answer, wherever the route put it: a 402 body, or (mid-stream) an error event. */
function refusal(r: { status: number; json: any; events: Array<{ event: string; data: any }> }) {
  if (r.json) return { status: r.status, ...r.json };
  const err = r.events.find((e) => e.event === "error");
  return err ? { status: r.status, ...(typeof err.data === "object" ? err.data : { error: err.data }) } : { status: r.status };
}

async function mcp(app: any, nestId: string, apiKey: string, name: string, args: Record<string, unknown>) {
  const res = await app.request(`/nests/${nestId}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const ct = res.headers.get("content-type") || "";
  const body = ct.includes("application/json")
    ? await res.json()
    : JSON.parse((await res.text()).split("\n").find((l: string) => l.startsWith("data: "))!.slice(6));
  const r = body.result ?? {};
  return { isError: r.isError === true, text: String(r.content?.[0]?.text ?? ""), data: r.structuredContent, rpcError: body.error };
}

// ─── One server: PromptOwl gateway, an empty-able wallet ────────────────
const wallet = { balance: 0, low: true, empty: true, topUpUrl: TOP_UP };
let env: ReturnType<typeof setupTestEnv>;
let app: any;
let admin: U; // the licence owner
let member: U; // a write collaborator, not an admin
let nestId: string;

const SURFACES = (n: () => string) =>
  [
    { name: "Hootie in the nest", path: () => `/nests/${n()}/chat`, body: { message: "hi" }, via: "cookie" as const },
    { name: "home Hootie", path: () => "/hootie/chat", body: { message: "hi" }, via: "cookie" as const },
    { name: "agent ask (REST)", path: () => `/nests/${n()}/ask`, body: { channel: "general", question: "hi" }, via: "key" as const },
  ] as const;

beforeAll(async () => {
  env = setupTestEnv();
  process.env.HOOTIE_ENABLED = "true";
  process.env.EXPERIMENTAL_AGENT_STREAM = "true";
  delete process.env.HOOTIE_MODEL;
  app = await createTestApp("key", { ownerEmail: OWNER, gateway: GATEWAY, credits: wallet });
  admin = await registerUser(app, OWNER, "Owner");
  member = await registerUser(app, "member@credits.test", "Member");
  await resetAuthRateLimit();
  const n = await jsonRequest(app, "POST", "/nests", { name: "Wallet" }, admin.apiKey);
  expect(n.status).toBe(201);
  nestId = n.data.nest.id;
  expect((await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: member.email, permission: "write" }, admin.apiKey)).status).toBeLessThan(300);
  const ch = await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "general", purpose: "Everything" }, admin.apiKey);
  expect(ch.status, JSON.stringify(ch.data)).toBe(201);
});

afterAll(async () => {
  const ask = await import("../src/agents/ask-nest.js");
  await ask.settleNestAsks?.();
  delete process.env.HOOTIE_ENABLED;
  delete process.env.EXPERIMENTAL_AGENT_STREAM;
  env.cleanup();
});

beforeEach(async () => {
  Object.assign(wallet, { balance: 0, low: true, empty: true, topUpUrl: TOP_UP });
  scriptedError = null;
  roundKeys = [];
  await resetAuthRateLimit();
});

describe("S2: the shared copy", () => {
  it("S2 copy: credits-copy.ts holds the two sentences, picks by audience, and spots a LiteLLM budget error", async () => {
    const copy = await import("../src/shared/credits-copy.js");
    expect(copy.OUT_OF_CREDITS_ADMIN).toBe(ADMIN_MSG);
    expect(copy.OUT_OF_CREDITS_MEMBER).toBe(MEMBER_MSG);
    expect(copy.outOfCreditsMessage(true)).toBe(ADMIN_MSG);
    expect(copy.outOfCreditsMessage(false)).toBe(MEMBER_MSG);
    expect(copy.isBudgetExceededError(budgetError())).toBe(true);
    for (const status of [402, 429]) {
      expect(copy.isBudgetExceededError(Object.assign(new Error("ExceededBudget: key over"), { status }))).toBe(true);
    }
    // Not a budget error: other 400s, a budget word on a 500, nothing at all.
    expect(copy.isBudgetExceededError(Object.assign(new Error("400 max_tokens too large"), { status: 400 }))).toBe(false);
    expect(copy.isBudgetExceededError(Object.assign(new Error("budget_exceeded"), { status: 500 }))).toBe(false);
    expect(copy.isBudgetExceededError(null)).toBe(false);
    expect(copy.isBudgetExceededError("Budget has been exceeded")).toBe(false);
  });
});

describe("S2 EX-1 / S1 EX-3: credits.empty refuses every AI surface with one answer", () => {
  it("S2 EX-1 / S1 EX-3: the licence owner gets 402 out_of_credits with the admin message and top_up_url on every REST model route; the model is never called", async () => {
    for (const s of SURFACES(() => nestId)) {
      const r = refusal(await call(app, s.path(), admin, s.body, s.via));
      expect(r.status, s.name).toBe(402);
      expect(r.code, s.name).toBe("out_of_credits");
      expect(r.error, s.name).toBe(ADMIN_MSG);
      expect(r.top_up_url, s.name).toBe(TOP_UP);
    }
    expect(roundKeys).toEqual([]);
  });

  it("S2 EX-2 (denied): anyone else gets the member message only: no top_up_url", async () => {
    for (const s of SURFACES(() => nestId)) {
      const r = refusal(await call(app, s.path(), member, s.body, s.via));
      expect(r.status, s.name).toBe(402);
      expect(r.code, s.name).toBe("out_of_credits");
      expect(r.error, s.name).toBe(MEMBER_MSG);
      expect(r, s.name).not.toHaveProperty("top_up_url");
    }
    expect(roundKeys).toEqual([]);
  });
});

describe("S2 EX-7: MCP model-backed tools at 0", () => {
  it("S2 EX-7: context_ask_nest is a tool error with code out_of_credits; top_up_url for the admin only", async () => {
    const a = await mcp(app, nestId, admin.apiKey, "context_ask_nest", { channel: "general", question: "hi" });
    expect(a.isError).toBe(true);
    expect(a.text).toContain(ADMIN_MSG);
    expect(a.data).toMatchObject({ code: "out_of_credits", top_up_url: TOP_UP });

    const m = await mcp(app, nestId, member.apiKey, "context_ask_nest", { channel: "general", question: "hi" });
    expect(m.isError).toBe(true);
    expect(m.text).toContain(MEMBER_MSG);
    expect(m.data?.code).toBe("out_of_credits");
    expect(m.data ?? {}).not.toHaveProperty("top_up_url");
    expect(m.text).not.toContain(TOP_UP);
    expect(roundKeys).toEqual([]);
  });
});

describe("S2 EX-6: documents keep working at 0", () => {
  it("S2 EX-6: create, read and search over REST and MCP all work while credits.empty", async () => {
    const created = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Still here", content: "walrus notes", type: "document" }, member.apiKey);
    expect(created.status).toBeLessThan(300);
    const id = created.data.node.id;
    expect((await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${id}`, undefined, member.apiKey)).status).toBe(200);
    expect((await jsonRequest(app, "GET", `/nests/${nestId}/search?q=walrus`, undefined, member.apiKey)).status).toBe(200);
    const mc = await mcp(app, nestId, member.apiKey, "context_create", { title: "Via MCP", content: "x" });
    expect(mc.isError).toBe(false);
    const ms = await mcp(app, nestId, member.apiKey, "context_search", { query: "walrus" });
    expect(ms.isError).toBe(false);
  });
});

describe("S2 EX-4: a top-up clears the block on the next poll", () => {
  it("S2 EX-4: refused while empty; once the licence check says empty: false the next call works, same key", async () => {
    const before = refusal(await call(app, `/nests/${nestId}/chat`, admin, { message: "hi" }, "cookie"));
    expect(before.status).toBe(402);
    expect(before.code).toBe("out_of_credits");
    wallet.empty = false;
    wallet.balance = 20;
    const after = await call(app, `/nests/${nestId}/chat`, admin, { message: "hi" }, "cookie");
    expect(after.status).toBe(200);
    expect(after.events.some((e) => e.event === "error")).toBe(false);
    expect(roundKeys.length).toBeGreaterThan(0);
    expect(roundKeys.every((k) => k === GATEWAY.key)).toBe(true);
  });
});

describe("S2 EX-7b: the gateway's budget error mid-call", () => {
  it("S2 EX-7b: credits not empty, LiteLLM answers budget_exceeded: Hootie maps it to out_of_credits (admin message + top_up_url), not a generic failure", async () => {
    wallet.empty = false;
    wallet.balance = 0.01;
    scriptedError = budgetError;
    const r = refusal(await call(app, `/nests/${nestId}/chat`, admin, { message: "hi" }, "cookie"));
    expect(r.status).not.toBe(500);
    expect(r.code).toBe("out_of_credits");
    expect(r.error).toBe(ADMIN_MSG);
    expect(r.top_up_url).toBe(TOP_UP);
  });

  it("S2 EX-7b: the same on an agent ask, by audience (member: member message, no top_up_url)", async () => {
    wallet.empty = false;
    scriptedError = budgetError;
    const r = refusal(await call(app, `/nests/${nestId}/ask`, member, { channel: "general", question: "hi" }, "key"));
    expect(r.status).not.toBe(500);
    expect(r.code).toBe("out_of_credits");
    expect(r.error).toBe(MEMBER_MSG);
    expect(r).not.toHaveProperty("top_up_url");
  });
});

// ─── Keys that don't spend PromptOwl credits, and a lapsed licence ──────
describe("S1 EX-5 / S1 EX-4: which key, and which refusal", () => {
  let env2: ReturnType<typeof setupTestEnv> | null = null;
  afterEach(() => {
    env2?.cleanup();
    env2 = null;
    delete process.env.ANTHROPIC_BASE_URL;
    delete process.env.ANTHROPIC_API_KEY;
  });

  it("S1 EX-5: Enterprise byok with the server's own gateway and credits.empty: the own key answers, no out_of_credits", async () => {
    env2 = setupTestEnv();
    process.env.HOOTIE_ENABLED = "true";
    const app2 = await createTestApp("key", {
      ownerEmail: OWNER,
      features: ["byok"],
      gateway: GATEWAY,
      credits: { balance: 0, low: true, empty: true, topUpUrl: TOP_UP },
    });
    process.env.ANTHROPIC_BASE_URL = "http://litellm:4000";
    process.env.ANTHROPIC_API_KEY = OWN_KEY;
    const owner = await registerUser(app2, OWNER);
    const nest = (await jsonRequest(app2, "POST", "/nests", { name: "Own" }, owner.apiKey)).data.nest.id;
    const r = await call(app2, `/nests/${nest}/chat`, owner, { message: "hi" }, "cookie");
    expect(r.status).toBe(200);
    expect(r.events.find((e) => e.event === "error")).toBeUndefined();
    expect(roundKeys[0]).toBe(OWN_KEY);
    expect(roundKeys).not.toContain(GATEWAY.key);
  });

  it("S1 EX-4: a lapsed licence (no gateway, no credits) refuses with the no-model-key answer, never out_of_credits", async () => {
    env2 = setupTestEnv();
    process.env.HOOTIE_ENABLED = "true";
    const app2 = await createTestApp("key", { ownerEmail: OWNER, gateway: null, credits: null });
    const owner = await registerUser(app2, OWNER);
    const nest = (await jsonRequest(app2, "POST", "/nests", { name: "Lapsed" }, owner.apiKey)).data.nest.id;
    const r = refusal(await call(app2, `/nests/${nest}/chat`, owner, { message: "hi" }, "cookie"));
    expect(r.status).not.toBe(402);
    expect(r.code).not.toBe("out_of_credits");
    expect(r.reason).toBe("no_api_key");
    // The license module never reports a wallet without a valid licence (unit: credits-license.test.ts).
    expect(String(r.error)).not.toBe(ADMIN_MSG);
  });
});
