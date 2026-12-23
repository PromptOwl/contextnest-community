/**
 * Email a nest, rollup 1 — S3: ask Hootie over MCP without a place.
 *
 * PRD §5.8 (one ask path), §5.4 (caps, in email-nest-r1-ask-caps), §7.7, §10.4,
 * §13. `context_ask_nest` is offered whenever HOOTIE_ENABLED, with or without
 * team chat, on `/nests/<id>/mcp` and on `/mcp` (with `nest`). Without a place
 * the ask is read-only by construction.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";
import {
  BASE,
  TEST_GATEWAY,
  model,
  installModelMock,
  uninstallModelMock,
  defaultEnv,
  clearEnv,
  callTool,
  listTools,
  mintKey,
  oauthToken,
  dbAll,
  waitFor,
} from "./email-nest-r1-helpers.js";

vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail: async () => ({ messageId: "t" }), verify: async () => true, close() {} }) },
}));

type User = { apiKey: string; userId: string; email: string; cookie: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: User; // owner
let dana: User; // read collaborator (a write-tier credential: her full key)
let ops: User; // license admin (superadmin), not added
let stranger: User;
let bea: User; // read collaborator, used only for the burst test
let nestId: string;
let pricingId: string;
let salariesId: string;

const READ_ONLY_KEY = "This key is read-only. Asking Hootie uses the server's AI model, so it needs a read-write key.";
const READ_ONLY_OAUTH = "This connection is read-only. Asking Hootie needs the nests:write permission; reconnect and approve it.";
const POST_NEEDS_PLACE = "Say where to post: pass `channel` or `thread`.";
const CHANNELS_OFF = "Channels are an experimental feature that is not enabled on this server (EXPERIMENTAL_AGENT_STREAM).";
const readOnlyLine = (id: string) => `Read-only: nothing in the nest was changed. To make changes, open the nest: ${BASE}/?nest=${id}`;

const nestMcp = () => `/nests/${nestId}/mcp`;

beforeAll(async () => {
  clearEnv();
  defaultEnv();
  installModelMock();
  env = setupTestEnv();
  app = await createTestApp("key", { ownerEmail: "ops@example.com", features: ["byok"], gateway: TEST_GATEWAY });
  priya = await registerUser(app, "priya@example.com", "Priya Shah");
  dana = await registerUser(app, "dana@example.com", "Dana Diaz");
  ops = await registerUser(app, "ops@example.com", "Ops Admin");
  await resetAuthRateLimit();
  stranger = await registerUser(app, "stranger@else.test", "Stranger");
  bea = await registerUser(app, "bea@example.com", "Bea Burst");
  await resetAuthRateLimit();

  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Pricing research" }, priya.apiKey)).data.nest.id;
  for (const u of [dana, bea]) {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: u.email, permission: "read" }, priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(201);
  }
  const p = await jsonRequest(
    app,
    "POST",
    `/nests/${nestId}/nodes`,
    { title: "Pricing plan", content: "We decided on three tiers: free, team and enterprise. Enterprise is 40 dollars per seat." },
    priya.apiKey,
  );
  pricingId = p.data.node.id;
  await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { stewardship_enabled: true }, priya.apiKey);
  const s = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Salaries", content: "SALARY_SENTINEL pricing salaries" }, priya.apiKey);
  salariesId = s.data.node.id;
});

afterAll(async () => {
  uninstallModelMock();
  clearEnv();
  await env.cleanup();
});

beforeEach(() => {
  model.reset();
  model.text = `Three tiers. See [[Pricing plan]] and [[Salaries]].`;
  defaultEnv();
});

describe("S3 context_ask_nest without a place (team chat off)", () => {
  it("EX-90 Dana's write key on /nests/N/mcp: answer, cited (only what Dana reads), proposals: [], posted: null; the text ends with Cited… then the read-only line; one hootie_asks row", async () => {
    const r = await callTool(app, nestMcp(), "context_ask_nest", { question: "What are the pricing tiers?" }, dana.apiKey);
    expect(r.isError, r.all).toBe(false);
    expect(r.data.answer).toContain("Three tiers");
    expect(r.data.cited).toEqual([{ id: pricingId, title: "Pricing plan" }]);
    expect(r.data.proposals).toEqual([]);
    expect(r.data.posted).toBeNull();
    const cited = r.text.indexOf(`Cited: Pricing plan (${pricingId}).`);
    expect(cited).toBeGreaterThan(0);
    expect(r.text.trimEnd().endsWith(readOnlyLine(nestId))).toBe(true);
    expect(r.text.indexOf(readOnlyLine(nestId))).toBeGreaterThan(cited);
    expect(r.all).not.toContain(salariesId);
    expect(r.all).not.toContain("SALARY_SENTINEL");
    const rows = await dbAll("SELECT surface, user_id, counted_user_id, nest_id FROM hootie_asks WHERE user_id = ? AND nest_id = ?", [dana.userId, nestId]);
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(rows[0]).toMatchObject({ surface: "mcp", counted_user_id: dana.userId });
  });

  it("EX-90 (REST twin) POST /nests/:id/ask without a place answers, read-only", async () => {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/ask`, { question: "What are the pricing tiers?" }, dana.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.cited).toEqual([{ id: pricingId, title: "Pricing plan" }]);
    expect(r.data.proposals).toEqual([]);
    expect(r.data.posted).toBeNull();
  });

  it("EX-91 Dana over OAuth: tools/list on /mcp includes context_ask_nest and context_init, both with nest required", async () => {
    const tok = await oauthToken(app, dana.email, { resource: `${BASE}/mcp`, scope: "nests:read nests:write" });
    const tools = await listTools(app, "/mcp", tok);
    for (const name of ["context_ask_nest", "context_init"]) {
      const t = tools.find((x) => x.name === name);
      expect(t, `${name} is offered on /mcp`).toBeTruthy();
      expect(t.inputSchema?.required ?? []).toContain("nest");
    }
  });

  it("EX-92 Dana over OAuth: context_ask_nest { nest: 'Pricing research', question } on /mcp has the EX-90 shape", async () => {
    const tok = await oauthToken(app, dana.email, { resource: `${BASE}/mcp`, scope: "nests:read nests:write" });
    const r = await callTool(app, "/mcp", "context_ask_nest", { nest: "Pricing research", question: "What are the pricing tiers?" }, tok);
    expect(r.isError, r.all).toBe(false);
    expect(r.data.cited).toEqual([{ id: pricingId, title: "Pricing plan" }]);
    expect(r.data.proposals).toEqual([]);
    expect(r.data.posted).toBeNull();
    expect(r.text).toContain(readOnlyLine(nestId));
  });

  it("EX-93 a read-only key: the tool is absent from tools/list, and a direct call gets the read-only-key text", async () => {
    const ro = await mintKey(app, dana.apiKey, { capability: "read", nest_id: nestId });
    const names = (await listTools(app, nestMcp(), ro)).map((t) => t.name);
    expect(names).not.toContain("context_ask_nest");
    const r = await callTool(app, nestMcp(), "context_ask_nest", { question: "hi" }, ro);
    expect(r.isError).toBe(true);
    expect(r.all).toContain(READ_ONLY_KEY);
    expect(model.calls).toHaveLength(0);
  });

  it("EX-94 an OAuth grant with nests:read only gets the read-only-connection text", async () => {
    const tok = await oauthToken(app, dana.email, { resource: `${BASE}/mcp`, scope: "nests:read" });
    const r = await callTool(app, "/mcp", "context_ask_nest", { nest: nestId, question: "hi" }, tok);
    expect(r.isError).toBe(true);
    expect(r.all).toContain(READ_ONLY_OAUTH);
    expect(model.calls).toHaveLength(0);
  });

  it("EX-95 post: true with no place is refused: 'Say where to post: pass `channel` or `thread`.' (MCP) and 400 (REST)", async () => {
    const r = await callTool(app, nestMcp(), "context_ask_nest", { question: "hi", post: true }, dana.apiKey);
    expect(r.isError).toBe(true);
    expect(r.all).toContain(POST_NEEDS_PLACE);
    const rest = await jsonRequest(app, "POST", `/nests/${nestId}/ask`, { question: "hi", post: true }, dana.apiKey);
    expect(rest.status).toBe(400);
    expect(JSON.stringify(rest.data)).toContain(POST_NEEDS_PLACE);
    expect(model.calls).toHaveLength(0);
  });

  it("EX-96 with team chat off, channel: 'general' gets the channels-off text and no model call", async () => {
    const r = await callTool(app, nestMcp(), "context_ask_nest", { question: "hi", channel: "general" }, dana.apiKey);
    expect(r.isError).toBe(true);
    expect(r.all).toContain(CHANNELS_OFF);
    expect(model.calls).toHaveLength(0);
  });

  it("EX-98 'Create a doc called Notes': no write, proposals: [], no propose tools offered to the model, and the fixed read-only line", async () => {
    model.text = "I would create Notes for you.";
    const r = await callTool(app, nestMcp(), "context_ask_nest", { question: "Create a doc called Notes" }, priya.apiKey);
    expect(r.isError, r.all).toBe(false);
    expect(r.data.proposals).toEqual([]);
    expect(r.text).toContain(readOnlyLine(nestId));
    expect(model.calls.length).toBeGreaterThan(0);
    for (const c of model.calls) for (const t of c.tools) expect(t).not.toMatch(/^propose_/);
    const list = await jsonRequest(app, "GET", `/nests/${nestId}/nodes`, undefined, priya.apiKey);
    expect(JSON.stringify(list.data)).not.toMatch(/"title":"Notes"/);
    const reviews = await dbAll("SELECT * FROM review_requests WHERE nest_id = ? AND requested_by = 'hootie'", [nestId]).catch(() => []);
    expect(reviews).toHaveLength(0);
  });

  it("EX-101 with HOOTIE_ENABLED off the tool is absent from tools/list and a direct call gets 'Not found'", async () => {
    process.env.HOOTIE_ENABLED = "false";
    const names = (await listTools(app, nestMcp(), dana.apiKey)).map((t) => t.name);
    expect(names).not.toContain("context_ask_nest");
    const r = await callTool(app, nestMcp(), "context_ask_nest", { question: "hi" }, dana.apiKey);
    expect(r.isError).toBe(true);
    expect(r.all).toMatch(/Not found|not found/);
  });

  it("EX-101 (control) with HOOTIE_ENABLED on and team chat off the tool IS listed on /nests/N/mcp", async () => {
    const names = (await listTools(app, nestMcp(), dana.apiKey)).map((t) => t.name);
    expect(names).toContain("context_ask_nest");
  });

  it("EX-103 a non-member superadmin over OAuth gets 'Not found' (DOCUMENT_NOT_FOUND) on /mcp, and no model call", async () => {
    const tok = await oauthToken(app, ops.email, { resource: `${BASE}/mcp`, scope: "nests:read nests:write" });
    const r = await callTool(app, "/mcp", "context_ask_nest", { nest: nestId, question: "What are the tiers?" }, tok);
    expect(r.isError).toBe(true);
    expect(r.all).toContain("DOCUMENT_NOT_FOUND");
    // Refused at the nest gate, in the same words any non-member gets.
    expect(r.all).toMatch(/not found/i);
    expect(model.calls).toHaveLength(0);
  });

  it("EX-104 a stranger over OAuth gets 'Nest not found or not accessible: \"<N>\". Use nest_index…'", async () => {
    const tok = await oauthToken(app, stranger.email, { resource: `${BASE}/mcp`, scope: "nests:read nests:write" });
    const r = await callTool(app, "/mcp", "context_ask_nest", { nest: nestId, question: "hi" }, tok);
    expect(r.isError).toBe(true);
    expect(r.all).toContain(`Nest not found or not accessible: \\"${nestId}\\". Use nest_index to see what these credentials can read.`);
  });

  it("EX-105 with 4 asks in flight in N a 5th gets 'Hootie is busy with other questions right now — try again in a moment.'", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    model.beforeRound = async () => gate;
    const inflight = [0, 1, 2, 3].map((i) => callTool(app, nestMcp(), "context_ask_nest", { question: `tiers ${i}?` }, priya.apiKey));
    await waitFor(() => model.calls.length >= 4, 8000, "4 asks in flight");
    const fifth = await callTool(app, nestMcp(), "context_ask_nest", { question: "fifth?" }, dana.apiKey);
    release();
    await Promise.all(inflight);
    expect(fifth.isError).toBe(true);
    expect(fifth.all).toContain("Hootie is busy with other questions right now — try again in a moment.");
  });

  it("EX-106 an empty question gets 'question is required'", async () => {
    const r = await callTool(app, nestMcp(), "context_ask_nest", { question: "" }, dana.apiKey);
    expect(r.isError).toBe(true);
    expect(r.all).toContain("question is required");
  });

  it("EX-107 a 4,001-character question gets 'question is too long (max 4000 characters)'", async () => {
    const r = await callTool(app, nestMcp(), "context_ask_nest", { question: "x".repeat(4001) }, dana.apiKey);
    expect(r.isError).toBe(true);
    expect(r.all).toContain("question is too long (max 4000 characters)");
  });

  it("EX-108 the same question in the panel and over MCP: both cite only what Dana can read, both run a model turn", async () => {
    const before = model.calls.length;
    const panel = await app.request(`/nests/${nestId}/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: dana.cookie },
      body: JSON.stringify({ message: "What are the pricing tiers?" }),
    });
    expect(panel.status).toBe(200);
    const sse = await panel.text();
    expect(sse).not.toContain(salariesId);
    const afterPanel = model.calls.length;
    expect(afterPanel).toBeGreaterThan(before);
    const r = await callTool(app, nestMcp(), "context_ask_nest", { question: "What are the pricing tiers?" }, dana.apiKey);
    expect(r.isError, r.all).toBe(false);
    expect(r.data.cited.map((c: any) => c.id)).not.toContain(salariesId);
    expect(model.calls.length).toBeGreaterThan(afterPanel);
    // One retrieval for one person: both turns were shown the same readable documents.
    // Retrieved documents may sit in the system prompt or in messages; compare everything shown.
    const shown = (c: { system: string; messages: any[] }) => c.system + "\n" + JSON.stringify(c.messages);
    const panelInput = shown(model.calls[afterPanel - 1]);
    const mcpInput = shown(model.calls[model.calls.length - 1]);
    for (const input of [panelInput, mcpInput]) {
      expect(input).toContain("three tiers");
      expect(input).not.toContain("SALARY_SENTINEL");
    }
  });

  it("EX-111 the server MCP module loads with context_ask_nest and context_init in SERVER_NEST_TOOLS, both defined with nest", async () => {
    await expect(import("../src/mcp/server-routes.js")).resolves.toBeTruthy();
    const tools = await listTools(app, "/mcp", dana.apiKey);
    for (const name of ["context_ask_nest", "context_init"]) {
      const t = tools.find((x) => x.name === name);
      expect(t, `${name} on /mcp`).toBeTruthy();
      expect(Object.keys(t.inputSchema?.properties ?? {})).toContain("nest");
    }
  });
});

describe("S3 the burst limit is shared with the panel", () => {
  it("EX-99 30 asks in 5 min across the panel and MCP: one more over MCP gets 'Too many questions in a short time — give it a few minutes.'", async () => {
    for (let i = 0; i < 15; i++) {
      const res = await app.request(`/nests/${nestId}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: bea.cookie },
        body: JSON.stringify({ message: `panel question ${i}` }),
      });
      expect(res.status).toBe(200);
      await res.text();
    }
    for (let i = 0; i < 15; i++) {
      const r = await callTool(app, nestMcp(), "context_ask_nest", { question: `mcp question ${i}` }, bea.apiKey);
      expect(r.isError, r.all).toBe(false);
    }
    const over = await callTool(app, nestMcp(), "context_ask_nest", { question: "one more" }, bea.apiKey);
    expect(over.isError).toBe(true);
    expect(over.all).toContain("Too many questions in a short time — give it a few minutes.");
  }, 60000);
});

describe("S3 a place still works as today (team chat on)", () => {
  it("EX-97 with team chat on, thread + post: true answers in the thread, unchanged from today", async () => {
    process.env.TEAM_CHAT_ENABLED = "true";
    process.env.EXPERIMENTAL_AGENT_STREAM = "true";
    const ch = await jsonRequest(app, "POST", `/nests/${nestId}/channels`, { name: "general", purpose: "All" }, priya.apiKey);
    expect([201, 409]).toContain(ch.status);
    const t = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/nodes/channels/general/annotations`, { body: "a thread to ask in" }, priya.apiKey);
    expect(t.status, JSON.stringify(t.data)).toBe(201);
    const r = await callTool(app, nestMcp(), "context_ask_nest", { thread: t.data.thread.id, question: "what are the tiers?", post: true }, priya.apiKey);
    expect(r.isError, r.all).toBe(false);
    expect(r.data.posted).toEqual(expect.objectContaining({ thread_id: t.data.thread.id, message_id: expect.any(String) }));
    expect(r.text).not.toContain("Read-only: nothing in the nest was changed.");
  });
});
