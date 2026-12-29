/**
 * Email a nest, rollup 1 — the durable ask caps in `hootie_asks` (PRD §5.4, §8)
 * and the no-model refusal.
 *
 * Earlier asks are seeded as `hootie_asks` rows (the table and columns §8
 * names), created today (ISO timestamps, UTC). The cap is then exercised by a
 * real `context_ask_nest` call. A hired agent's ask is made for real, to prove
 * it is counted against the person who hired it.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { randomUUID } from "crypto";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit, seedPeople } from "./helpers.js";
import {
  TEST_GATEWAY,
  model,
  installModelMock,
  uninstallModelMock,
  defaultEnv,
  clearEnv,
  callTool,
  dbAll,
  db,
} from "./email-nest-r1-helpers.js";

vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail: async () => ({ messageId: "t" }), verify: async () => true, close() {} }) },
}));

type User = { apiKey: string; userId: string; email: string; cookie: string };

const PERSON_CAP = "You've reached today's Hootie limit (100 questions). It resets at 00:00 UTC.";
const NEST_CAP = "This nest has reached today's Hootie limit. It resets at 00:00 UTC.";
const SERVER_CAP = "Hootie has reached today's limit on this server. It resets at 00:00 UTC.";

/** Seed `n` asks made today. */
async function seedAsks(n: number, row: { user_id: string; counted_user_id: string; nest_id: string; surface?: string }) {
  const d = await db();
  const now = new Date().toISOString();
  for (let i = 0; i < n; i++) {
    await d.run(
      "INSERT INTO hootie_asks (id, surface, user_id, counted_user_id, nest_id, model, input_tokens, output_tokens, status, created_at) VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, 'answered', ?)",
      [randomUUID(), row.surface ?? "mcp", row.user_id, row.counted_user_id, row.nest_id, now],
    );
  }
}

beforeAll(() => installModelMock());
afterAll(() => {
  uninstallModelMock();
  clearEnv();
});
beforeEach(() => {
  model.reset();
});

describe("durable caps (defaults 100 / 500 / 2,000)", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;
  let priya: User;
  let dana: User;
  let rita: User;
  let nestId: string;

  beforeAll(async () => {
    clearEnv();
    defaultEnv();
    env = setupTestEnv();
    app = await createTestApp("key", { features: ["byok"], gateway: TEST_GATEWAY });
    priya = await registerUser(app, "priya@example.com", "Priya Shah");
    dana = await registerUser(app, "dana@example.com", "Dana Diaz");
    rita = await registerUser(app, "rita@example.com", "Rita Reader");
    await resetAuthRateLimit();
    nestId = (await jsonRequest(app, "POST", "/nests", { name: "Pricing research" }, priya.apiKey)).data.nest.id;
    for (const u of [dana, rita]) await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: u.email, permission: "read" }, priya.apiKey);
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Pricing plan", content: "Three tiers." }, priya.apiKey);
  });
  afterAll(async () => env.cleanup());

  it("EX-124 Dana has 100 asks today: context_ask_nest gets the per-person daily-limit text, with no model call", async () => {
    await seedAsks(100, { user_id: dana.userId, counted_user_id: dana.userId, nest_id: nestId });
    const r = await callTool(app, `/nests/${nestId}/mcp`, "context_ask_nest", { question: "tiers?" }, dana.apiKey);
    expect(r.isError).toBe(true);
    expect(r.all).toContain(PERSON_CAP);
    expect(model.calls).toHaveLength(0);
  });

  it("EX-125 after a server restart Dana is still refused (the cap is durable)", async () => {
    // Same DATA_ROOT and DB, fresh module graph: every in-memory counter is gone.
    app = await createTestApp("key", { features: ["byok"], gateway: TEST_GATEWAY });
    const r = await callTool(app, `/nests/${nestId}/mcp`, "context_ask_nest", { question: "tiers?" }, dana.apiKey);
    expect(r.isError).toBe(true);
    expect(r.all).toContain(PERSON_CAP);
  });

  it("EX-126 a hired agent's asks count against the person who hired it: Priya is refused once her agent's asks reach 100", async () => {
    process.env.TEAM_CHAT_ENABLED = "true";
    process.env.EXPERIMENTAL_AGENT_STREAM = "true";
    const hire = await jsonRequest(app, "POST", `/nests/${nestId}/hire`, { kind: "key", handle: "scout" }, priya.apiKey);
    expect(hire.status, JSON.stringify(hire.data)).toBe(201);
    process.env.TEAM_CHAT_ENABLED = "false";
    process.env.EXPERIMENTAL_AGENT_STREAM = "false";
    // 99 earlier asks counted to Priya; the agent's one real ask makes 100.
    await seedAsks(99, { user_id: priya.userId, counted_user_id: priya.userId, nest_id: nestId });
    const agentAsk = await callTool(app, `/nests/${nestId}/mcp`, "context_ask_nest", { question: "tiers?" }, hire.data.api_key);
    expect(agentAsk.isError, agentAsk.all).toBe(false);
    const rows = await dbAll("SELECT user_id, counted_user_id FROM hootie_asks WHERE nest_id = ? AND user_id <> ? AND user_id <> ?", [nestId, priya.userId, dana.userId]);
    expect(rows.length).toBeGreaterThanOrEqual(1);
    expect(rows[rows.length - 1].counted_user_id).toBe(priya.userId);
    const r = await callTool(app, `/nests/${nestId}/mcp`, "context_ask_nest", { question: "tiers?" }, priya.apiKey);
    expect(r.isError).toBe(true);
    expect(r.all).toContain(PERSON_CAP);
  });

  it("EX-109 N has 500 asks today: Dana's colleague Rita (0 asks) gets the per-nest text", async () => {
    await seedPeople(5, "asker", { viewers: true });
    const askers = await dbAll("SELECT id FROM users WHERE email LIKE 'asker-%'");
    for (const a of askers) await seedAsks(100, { user_id: a.id, counted_user_id: a.id, nest_id: nestId });
    const r = await callTool(app, `/nests/${nestId}/mcp`, "context_ask_nest", { question: "tiers?" }, rita.apiKey);
    expect(r.isError).toBe(true);
    expect(r.all).toContain(NEST_CAP);
    expect(model.calls).toHaveLength(0);
  });

  it("EX-110 the server has 2,000 asks today: anyone asking in any nest gets the server text", async () => {
    const other = (await jsonRequest(app, "POST", "/nests", { name: "Other nest" }, rita.apiKey)).data.nest.id;
    // Each seeded person owns a nest of their own, so no single nest passes its own cap.
    await seedPeople(15, "busy");
    const busy = await dbAll("SELECT u.id AS id, n.id AS nest_id FROM users u JOIN nests n ON n.user_id = u.id WHERE u.email LIKE 'busy-%'");
    // 500+ already in N (EX-109); 1,500 more elsewhere ≥ 2,000, none of them Rita's.
    for (const b of busy) await seedAsks(100, { user_id: b.id, counted_user_id: b.id, nest_id: b.nest_id });
    const r = await callTool(app, `/nests/${other}/mcp`, "context_ask_nest", { question: "anything?" }, rita.apiKey);
    expect(r.isError).toBe(true);
    expect(r.all).toContain(SERVER_CAP);
  }, 60000);
});

describe("no model configured", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;
  let priya: User;

  beforeAll(async () => {
    clearEnv();
    defaultEnv();
    delete process.env.ANTHROPIC_API_KEY;
    env = setupTestEnv();
    app = await createTestApp("key");
    priya = await registerUser(app, "priya@example.com", "Priya Shah");
    await resetAuthRateLimit();
  });
  afterAll(async () => env.cleanup());

  it("EX-102 with no model context_ask_nest (no place) returns UNAUTHORIZED_ACTION with the no-model text", async () => {
    const nestId = (await jsonRequest(app, "POST", "/nests", { name: "No model nest" }, priya.apiKey)).data.nest.id;
    const r = await callTool(app, `/nests/${nestId}/mcp`, "context_ask_nest", { question: "tiers?" }, priya.apiKey);
    expect(r.isError).toBe(true);
    expect(r.all).toContain("UNAUTHORIZED_ACTION");
    expect(model.calls).toHaveLength(0);
  });
});
