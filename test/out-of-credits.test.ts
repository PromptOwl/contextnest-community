/**
 * S2 (po-1865) and S7 EX-7 (po-1871): out of PromptOwl credits on a
 * self-hosted server.
 *
 * A fake PromptOwl gateway on 127.0.0.1 answers exactly what LiteLLM answers
 * for an exhausted key: HTTP 429 with error.type "budget_exceeded". The real
 * Anthropic SDK and the real Hootie route call it; nothing else is mocked but
 * the licence (test/helpers.ts).
 *
 *  - the license owner gets the admin text, top_up_url and auto_top_up_url; a
 *    server admin who is not the owner gets the admin text, the owner's email
 *    and no link (PromptOwl tops up whoever is signed in); everyone else gets
 *    the neutral line
 *  - MCP: OUT_OF_CREDITS with the same text; REST: 402 with the same body
 *  - reads, search and writes never look at credits
 *  - never latched: the next call tries the gateway again
 *  - a plain 429 stays a rate limit; an own (BYOK) key's budget error is not ours
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers";

const ADMIN_TEXT = "This server has used all its PromptOwl credits. Top up to keep using AI. Nothing else is wrong.";
const NEUTRAL_TEXT = "AI is paused on this server until your admin adds credits. They've been told.";
const PO = "https://po.test";
const TOP_UP = `${PO}/credits?topup=open`;
const AUTO_TOP_UP = `${PO}/credits?autotopup=1`;

/** LiteLLM's real answer for an exhausted key (probed 2026-12-15). */
const BUDGET_BODY =
  '{"error":{"message":"Budget has been exceeded! Key=x Current cost: 0.1, Max budget: 0.1","type":"budget_exceeded","param":null,"code":"429"}}';
const RATE_BODY = JSON.stringify({ type: "error", error: { type: "rate_limit_error", message: "Number of request tokens has exceeded your per-minute rate limit" } });

const OWNER = "tst-s2-owner@promptowl.ai";
const ADMIN = "tst-s2-admin@promptowl.ai";
const MEMBER = "tst-s2-member@promptowl.ai";

let mode: "budget" | "rate" | "ok" = "budget";
let hits = 0;
let server: Server;
let base = "";

function sse(model: string, text: string): string {
  const ev = (type: string, data: unknown) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  return [
    ev("message_start", { type: "message_start", message: { id: "msg_stub", type: "message", role: "assistant", model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 11, output_tokens: 1 } } }),
    ev("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
    ev("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } }),
    ev("content_block_stop", { type: "content_block_stop", index: 0 }),
    ev("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 7 } }),
    ev("message_stop", { type: "message_stop" }),
  ].join("");
}

beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      hits++;
      let body: any = null;
      try {
        body = JSON.parse(raw || "null");
      } catch {
        /* not JSON */
      }
      // retry-after-ms only keeps the SDK's own 429 retries fast.
      if (mode === "budget") {
        res.writeHead(429, { "content-type": "application/json", "retry-after-ms": "1" });
        res.end(BUDGET_BODY);
      } else if (mode === "rate") {
        res.writeHead(429, { "content-type": "application/json", "retry-after-ms": "1" });
        res.end(RATE_BODY);
      } else if (body?.stream) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end(sse(body?.model ?? "m", "Back again."));
      } else {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: "msg_stub", type: "message", role: "assistant", model: body?.model ?? "m", content: [{ type: "text", text: "Back again." }], stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 11, output_tokens: 7 } }));
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

interface SseEvent {
  event: string;
  data: any;
}
function parseSse(text: string): SseEvent[] {
  return text
    .split("\n\n")
    .map((c) => c.trim())
    .filter(Boolean)
    .map((chunk) => {
      let event = "message";
      const lines: string[] = [];
      for (const line of chunk.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) lines.push(line.slice(5).trim());
      }
      let data: any = lines.join("\n");
      try {
        data = JSON.parse(data);
      } catch {
        /* keep raw */
      }
      return { event, data };
    });
}

type U = { apiKey: string; userId: string; email: string; cookie: string };

describe("S2 out of credits on PromptOwl's gateway", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;
  let owner: U, admin: U, member: U;
  let nestId: string;
  let docId: string;
  const credits: Record<string, any> = {
    state: "out",
    balance: 0,
    top_up_url: TOP_UP,
    manage_billing_url: `${PO}/api/billing/portal`,
    auto_top_up: { enabled: false, threshold: 0, amount_usd: 0, monthly_cap_usd: 0, failed: false },
  };
  const saved = { api: process.env.PROMPTOWL_API_URL, hootie: process.env.HOOTIE_ENABLED, stream: process.env.EXPERIMENTAL_AGENT_STREAM };

  beforeAll(async () => {
    env = setupTestEnv();
    process.env.PROMPTOWL_API_URL = PO;
    process.env.HOOTIE_ENABLED = "true";
    process.env.EXPERIMENTAL_AGENT_STREAM = "true";
    app = await createTestApp("key", {
      ownerEmail: OWNER,
      superAdmins: [ADMIN],
      gateway: { baseUrl: base, key: "sk-po-licence", defaultModel: "default-claude/claude-sonnet-5" },
      credits,
    });
    owner = await registerUser(app, OWNER, "Owner");
    admin = await registerUser(app, ADMIN, "Admin");
    member = await registerUser(app, MEMBER, "Member");
    await resetAuthRateLimit();
    const n = await jsonRequest(app, "POST", "/nests", { name: "Team" }, owner.apiKey);
    expect(n.status, JSON.stringify(n.data)).toBe(201);
    nestId = n.data.nest.id;
    for (const u of [admin, member]) {
      const r = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: u.email, permission: "write" }, owner.apiKey);
      expect(r.status, JSON.stringify(r.data)).toBe(201);
    }
    const doc = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Pricing", content: "Heron pricing has three tiers." }, owner.apiKey);
    expect(doc.status, JSON.stringify(doc.data)).toBeLessThan(300);
    docId = doc.data.node.id;
    const ch = await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "general", purpose: "Everything" }, owner.apiKey);
    expect(ch.status, JSON.stringify(ch.data)).toBe(201);
  });
  afterAll(async () => {
    for (const [k, v] of [["PROMPTOWL_API_URL", saved.api], ["HOOTIE_ENABLED", saved.hootie], ["EXPERIMENTAL_AGENT_STREAM", saved.stream]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await env.cleanup();
  });
  beforeEach(() => {
    mode = "budget";
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  async function chat(u: U, message = "What are the pricing tiers?") {
    const res = await app.request(`/nests/${nestId}/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: u.cookie },
      body: JSON.stringify({ message }),
    });
    const text = await res.text();
    return { status: res.status, events: parseSse(text) };
  }
  const errorOf = (events: SseEvent[]) => events.find((e) => e.event === "error")?.data;

  async function callTool(apiKey: string, name: string, args: Record<string, unknown>) {
    const res = await app.request(`/nests/${nestId}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
    });
    const ct = res.headers.get("content-type") || "";
    const body = ct.includes("application/json")
      ? await res.json()
      : JSON.parse((await res.text()).split("\n").find((l: string) => l.startsWith("data: "))!.slice(6));
    return {
      text: String(body?.result?.content?.[0]?.text ?? ""),
      data: body?.result?.structuredContent,
      isError: body?.result?.isError === true,
    };
  }

  it("S2 EX-1 the license owner asking Hootie at 0 gets the admin message and top_up_url", async () => {
    const { status, events } = await chat(owner);
    expect(status).toBe(200);
    expect(errorOf(events)).toMatchObject({ code: "out_of_credits", error: ADMIN_TEXT, top_up_url: TOP_UP });
  });

  it("S2 EX-1 a server admin who is not the owner gets the admin message, the owner's email and no Top up link", async () => {
    const { events } = await chat(admin);
    const err = errorOf(events);
    expect(err).toMatchObject({ code: "out_of_credits", error: `${ADMIN_TEXT} Only the license owner, ${OWNER}, can top up.` });
    expect(err).not.toHaveProperty("top_up_url"); // PromptOwl would top up the admin's own account
  });

  it("S7 EX-7 the owner's out-of-credits message also offers Turn on auto top-up; a server admin's does not", async () => {
    expect(errorOf((await chat(owner)).events)?.auto_top_up_url).toBe(AUTO_TOP_UP);
    const err = errorOf((await chat(admin)).events);
    expect(err?.code).toBe("out_of_credits");
    expect(err).not.toHaveProperty("auto_top_up_url");
  });

  it("S2 EX-2 a plain member at 0 gets the one neutral line and no URL", async () => {
    const { events } = await chat(member);
    const err = errorOf(events);
    expect(err).toMatchObject({ code: "out_of_credits", error: NEUTRAL_TEXT });
    expect(err).not.toHaveProperty("top_up_url");
    expect(err).not.toHaveProperty("auto_top_up_url");
  });

  it("S2 EX-6 at 0, reads, search and writes all still work", async () => {
    for (const u of [owner, member]) {
      expect((await jsonRequest(app, "GET", `/nests/${nestId}/nodes`, undefined, u.apiKey)).status).toBe(200);
      expect((await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${docId}`, undefined, u.apiKey)).status).toBe(200);
      expect((await jsonRequest(app, "GET", `/nests/${nestId}/search?q=heron`, undefined, u.apiKey)).status).toBe(200);
      const w = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: `Note ${u.email}`, content: "Written at 0 credits." }, u.apiKey);
      expect(w.status, JSON.stringify(w.data)).toBeLessThan(300);
    }
  });

  it("S2 EX-7 an MCP tool that calls a model returns OUT_OF_CREDITS; top_up_url only for the owner's key", async () => {
    const asAdmin = await callTool(owner.apiKey, "context_ask_nest", { channel: "general", question: "What are the pricing tiers?" });
    expect(asAdmin.isError, asAdmin.text).toBe(true);
    expect(asAdmin.text).toBe(ADMIN_TEXT);
    expect(asAdmin.data).toMatchObject({ code: "OUT_OF_CREDITS", message: ADMIN_TEXT, top_up_url: TOP_UP });

    const asMember = await callTool(member.apiKey, "context_ask_nest", { channel: "general", question: "What are the pricing tiers?" });
    expect(asMember.isError, asMember.text).toBe(true);
    expect(asMember.text).toBe(NEUTRAL_TEXT);
    expect(asMember.data).toMatchObject({ code: "OUT_OF_CREDITS", message: NEUTRAL_TEXT });
    expect(asMember.data).not.toHaveProperty("top_up_url");
  });

  it("S2 EX-7 a REST call that runs a model answers 402 out_of_credits with the same text", async () => {
    const asAdmin = await jsonRequest(app, "POST", `/nests/${nestId}/ask`, { channel: "general", question: "Tiers?" }, owner.apiKey);
    expect(asAdmin.status, JSON.stringify(asAdmin.data)).toBe(402);
    expect(asAdmin.data).toMatchObject({ code: "out_of_credits", error: ADMIN_TEXT, top_up_url: TOP_UP });
    const asMember = await jsonRequest(app, "POST", `/nests/${nestId}/ask`, { channel: "general", question: "Tiers?" }, member.apiKey);
    expect(asMember.status, JSON.stringify(asMember.data)).toBe(402);
    expect(asMember.data).toMatchObject({ code: "out_of_credits", error: NEUTRAL_TEXT });
    expect(asMember.data).not.toHaveProperty("top_up_url");
  });

  it("S2 EX-4 not latched: every turn tries the gateway, and the first one after a top-up answers", async () => {
    const first = await chat(owner, "First try?");
    expect(errorOf(first.events)?.code).toBe("out_of_credits");
    const afterFirst = hits;
    const second = await chat(owner, "Second try?");
    expect(errorOf(second.events)?.code).toBe("out_of_credits");
    expect(hits).toBeGreaterThan(afterFirst);
    // The owner tops up. The licence poll has not run yet: the cached state still says "out".
    mode = "ok";
    const third = await chat(owner, "Third try?");
    expect(errorOf(third.events)).toBeUndefined();
    const done = third.events.find((e) => e.event === "done");
    expect(done?.data?.answer).toContain("Back again.");
  });

  it("S2 regression: a 429 without budget_exceeded is still a rate limit, not out of credits", async () => {
    mode = "rate";
    const err = errorOf((await chat(owner, "Rate limited?")).events);
    expect(err).toBeTruthy();
    expect(err.code).not.toBe("out_of_credits");
    expect(err.error).not.toBe(ADMIN_TEXT);
    expect(err.error).not.toBe(NEUTRAL_TEXT);
    expect(err.error).toMatch(/rate-limit/i);
  });
});

describe("S2 isOutOfCredits: only PromptOwl's gateway budget error", () => {
  /** The SDK's own error for one fake reply. */
  async function sdkError(reply: "budget" | "rate"): Promise<unknown> {
    mode = reply;
    const { default: Anthropic } = await import("@anthropic-ai/sdk");
    const client = new Anthropic({ apiKey: "sk-any", baseURL: base, maxRetries: 0 });
    try {
      await client.messages.create({ model: "m", max_tokens: 8, messages: [{ role: "user", content: "hi" }] });
    } catch (err) {
      return err;
    }
    throw new Error("the fake gateway answered");
  }

  it("S2 isOutOfCredits: LiteLLM's 429 budget_exceeded on PromptOwl's gateway is out of credits", async () => {
    const { isOutOfCredits } = await import("../src/shared/out-of-credits.js");
    expect(isOutOfCredits(await sdkError("budget"), "promptowl")).toBe(true);
  });

  it("S2 regression: a budget error from the customer's own BYOK key is not out_of_credits", async () => {
    const { isOutOfCredits } = await import("../src/shared/out-of-credits.js");
    expect(isOutOfCredits(await sdkError("budget"), "own")).toBe(false);
  });

  it("S2 regression: a plain 429 rate limit on PromptOwl's gateway is not out_of_credits", async () => {
    const { isOutOfCredits } = await import("../src/shared/out-of-credits.js");
    expect(isOutOfCredits(await sdkError("rate"), "promptowl")).toBe(false);
  });

  it("S2 the shared copy is the approved wording", async () => {
    const m = await import("../src/shared/out-of-credits.js");
    expect(m.OUT_OF_CREDITS_ADMIN).toBe(ADMIN_TEXT);
    expect(m.OUT_OF_CREDITS_NEUTRAL).toBe(NEUTRAL_TEXT);
    expect(new m.OutOfCreditsError().code).toBe("out_of_credits");
  });
});
