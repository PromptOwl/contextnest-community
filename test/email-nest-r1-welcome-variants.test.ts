/**
 * Email a nest, rollup 1 — welcome-email cases that need a server of their own:
 * no model (the fallback text), no email transport, AUTH_MODE=open, no
 * PUBLIC_BASE_URL, the default sharer cap, and the brandable assistant name
 * (amendment A1, §18).
 *
 * Each describe builds its own app in its own beforeAll (createTestApp resets
 * the module graph), so they run one after another.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";
import {
  BASE,
  FROM_ADDR,
  TEST_GATEWAY,
  model,
  installModelMock,
  uninstallModelMock,
  defaultEnv,
  clearEnv,
  mailsTo,
  isWelcome,
  fromOf,
  header,
  waitFor,
  sleep,
  dbGet,
  dbAll,
  callTool,
  type Mail,
} from "./email-nest-r1-helpers.js";

const sendMail = vi.fn(async (_m: any) => ({ messageId: "test" }));
vi.mock("nodemailer", () => ({
  default: {
    createTransport: () => ({ sendMail, verify: async () => true, close() {} }),
  },
}));

type User = { apiKey: string; userId: string; email: string; cookie: string };
const SUMMARY_HEAD = "HOOTIE'S SUMMARY (AI, from documents you can read)";

beforeAll(() => installModelMock());
afterAll(() => {
  uninstallModelMock();
  clearEnv();
});
beforeEach(() => {
  model.reset();
  sendMail.mockClear();
});

let seq = 0;
const fresh = (local: string) => `${local}-v${++seq}@example.com`;

async function makeNest(app: any, owner: User, name: string, docs: string[] = [], description?: string) {
  const r = await jsonRequest(app, "POST", "/nests", { name, ...(description ? { description } : {}) }, owner.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  const id = r.data.nest.id as string;
  for (const title of docs) {
    const n = await jsonRequest(app, "POST", `/nests/${id}/nodes`, { title, content: `# ${title}\n\nAbout ${title}.` }, owner.apiKey);
    expect(n.status, JSON.stringify(n.data)).toBeLessThan(300);
    // Distinct updated_at per document, so "most recently updated" has one order.
    await sleep(1100);
  }
  return { id, name };
}
async function welcomeFor(email: string, nestName: string, ms = 8000): Promise<Mail> {
  return waitFor(
    () => mailsTo(sendMail, email).find((m) => isWelcome(m) && m.subject.includes(` ${nestName} on ContextNest`)),
    ms,
    `welcome email to ${email}`,
  );
}
const summaryOf = (text: string) => {
  const i = text.indexOf(SUMMARY_HEAD + "\n");
  expect(i, "the text part has the summary block").toBeGreaterThanOrEqual(0);
  const rest = text.slice(i + SUMMARY_HEAD.length + 1);
  const end = rest.indexOf("\n\n");
  return (end >= 0 ? rest.slice(0, end) : rest).trim();
};

// ─── No model: the fallback ───────────────────────────────────────────────

describe("no model configured: the fallback summary", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;
  let priya: User;
  let paula: User;

  beforeAll(async () => {
    clearEnv();
    defaultEnv();
    delete process.env.ANTHROPIC_API_KEY;
    env = setupTestEnv();
    app = await createTestApp("key"); // no gateway, no key: no model
    priya = await registerUser(app, "priya@example.com", "Priya Shah");
    await resetAuthRateLimit();
    paula = await registerUser(app, "paula@example.com", "Paula Park");
    await resetAuthRateLimit();
  });
  afterAll(async () => env.cleanup());

  it("EX-9 no model, N holds A, B and C described 'How we price': exactly the ≤3 fallback line, stored with source='fallback'", async () => {
    // Created C, B, A: the most recently updated first gives A, B, C (§5.2.6 candidate order).
    const n = await makeNest(app, priya, "Pricing research", ["C", "B", "A"], "How we price");
    const dana = fresh("dana");
    const r = await jsonRequest(app, "POST", `/nests/${n.id}/collaborators`, { email: dana, permission: "read" }, priya.apiKey);
    expect(r.status).toBe(201);
    const m = await welcomeFor(dana, n.name);
    expect(summaryOf(m.text)).toBe("Pricing research holds 3 documents you can read: A, B and C. How we price");
    const row = await dbGet("SELECT source FROM nest_summaries WHERE nest_id = ?", [n.id]);
    expect(row?.source).toBe("fallback");
    expect(model.calls).toHaveLength(0);
  }, 30000);

  it("EX-26 no model, Dana reads 14 approved docs whose first candidates are A, B, C: the >3 fallback line", async () => {
    const fillers = Array.from({ length: 11 }, (_, i) => `Filler ${String(i + 1).padStart(2, "0")}`);
    const n = await makeNest(app, paula, "Pricing research", [...fillers, "C", "B", "A"], "How we price");
    const dana = fresh("dana");
    await jsonRequest(app, "POST", `/nests/${n.id}/collaborators`, { email: dana, permission: "read" }, paula.apiKey);
    const m = await welcomeFor(dana, n.name);
    expect(summaryOf(m.text)).toBe("Pricing research holds 14 documents you can read, including A, B and C. How we price");
  }, 60000);
});

// ─── No email transport ───────────────────────────────────────────────────

describe("no email transport", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;
  let priya: User;

  beforeAll(async () => {
    clearEnv();
    defaultEnv();
    delete process.env.SMTP_URL;
    delete process.env.NOTIFY_EMAIL_FROM;
    installModelMock();
    env = setupTestEnv();
    app = await createTestApp("key", { features: ["byok"], gateway: TEST_GATEWAY });
    priya = await registerUser(app, "priya@example.com", "Priya Shah");
    await resetAuthRateLimit();
  });
  afterAll(async () => env.cleanup());

  it("EX-15 with no email transport the add is 201 with email: off, and nothing is sent", async () => {
    const n = await makeNest(app, priya, "No transport nest", ["A"]);
    const dana = fresh("dana");
    const r = await jsonRequest(app, "POST", `/nests/${n.id}/collaborators`, { email: dana, permission: "read" }, priya.apiKey);
    expect(r.status).toBe(201);
    expect(r.data.email).toBe("off");
    await sleep(1200);
    expect(sendMail).not.toHaveBeenCalled();
  });
});

// ─── AUTH_MODE=open ───────────────────────────────────────────────────────

describe("AUTH_MODE=open", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;

  beforeAll(async () => {
    clearEnv();
    defaultEnv();
    installModelMock();
    env = setupTestEnv();
    app = await createTestApp("open", { features: ["byok"], gateway: TEST_GATEWAY });
  });
  afterAll(async () => env.cleanup());

  it("EX-29 the connect block says 'Your agent connects without signing in:' then the per-nest MCP URL, then the Connect link", async () => {
    const r = await jsonRequest(app, "POST", "/nests", { name: "Open nest" });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    const id = r.data.nest.id;
    await jsonRequest(app, "POST", `/nests/${id}/nodes`, { title: "A", content: "# A" });
    const dana = fresh("dana");
    const add = await jsonRequest(app, "POST", `/nests/${id}/collaborators`, { email: dana, permission: "read" });
    expect(add.status, JSON.stringify(add.data)).toBe(201);
    const m = await welcomeFor(dana, "Open nest");
    expect(m.text).toContain(`Your agent connects without signing in:\n  ${BASE}/nests/${id}/mcp`);
    expect(m.text).toContain(`  ${BASE}/?nest=${id}&connect=1`);
    expect(m.text).not.toContain("/mcp/nests/");
  });
});

// ─── OAuth on, PUBLIC_BASE_URL unset ──────────────────────────────────────

describe("OAuth on but PUBLIC_BASE_URL unset", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;
  let priya: User;

  beforeAll(async () => {
    clearEnv();
    defaultEnv();
    delete process.env.PUBLIC_BASE_URL;
    installModelMock();
    env = setupTestEnv();
    app = await createTestApp("key", { features: ["byok"], gateway: TEST_GATEWAY });
    priya = await registerUser(app, "priya@example.com", "Priya Shah");
    await resetAuthRateLimit();
  });
  afterAll(async () => env.cleanup());

  // Amendment A2 (§19): welcome links come only from PUBLIC_BASE_URL, never the request base
  // (the Host header is client-controlled). The without-OAuth copy (key URL + connect page) is
  // covered with OAuth off and PUBLIC_BASE_URL set by EX-16 in email-nest-r1-welcome.test.ts.
  it("EX-131 (A2) a share made over MCP with OAuth on and PUBLIC_BASE_URL unset: email: off, no welcome email, logged skipped / no_base_url", async () => {
    const reqBase = "https://share.example.test";
    const n = await makeNest(app, priya, "No base nest", ["A"]);
    const dana = fresh("dana");
    const r = await callTool(app, `${reqBase}/nests/${n.id}/mcp`, "context_share_nest", { email: dana, confirm_billing: true }, priya.apiKey);
    expect(r.status).toBe(200);
    expect(r.isError, r.all).toBe(false);
    expect(r.data?.email, r.all).toBe("off");
    const roster = await jsonRequest(app, "GET", `/nests/${n.id}/collaborators`, undefined, priya.apiKey);
    expect((roster.data.collaborators as any[]).some((c) => c.email === dana), "the person is still added").toBe(true);
    await sleep(800);
    expect(mailsTo(sendMail, dana).filter(isWelcome)).toHaveLength(0);
    const all = sendMail.mock.calls.map((c) => JSON.stringify(c[0]));
    expect(all.filter((t) => t.includes(dana) && / invited you to .+ on ContextNest/.test(t))).toHaveLength(0);
    const log = await dbAll("SELECT verdict, reason FROM nest_email_log WHERE nest_id = ? AND kind = 'welcome'", [n.id]);
    expect(log).toEqual([{ verdict: "skipped", reason: "no_base_url" }]);
  });
});

// ─── The sharer cap (default 20) ──────────────────────────────────────────

describe("the welcome-email cap per sharer per day (default 20)", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;
  let mallory: User;

  beforeAll(async () => {
    clearEnv();
    defaultEnv();
    installModelMock();
    env = setupTestEnv();
    app = await createTestApp("key", { features: ["byok"], gateway: TEST_GATEWAY });
    mallory = await registerUser(app, "mallory@example.com", "Mallory");
    await resetAuthRateLimit();
  });
  afterAll(async () => env.cleanup());

  it("EX-127 a new self-registered owner adds 21 new addresses in one day: all are added, the first 20 get welcome emails, the 21st is not_sent_daily_limit", async () => {
    const n = await makeNest(app, mallory, "Mallory nest", ["A"]);
    const results: string[] = [];
    const emails: string[] = [];
    for (let i = 0; i < 21; i++) {
      const e = fresh("target");
      emails.push(e);
      const r = await jsonRequest(app, "POST", `/nests/${n.id}/collaborators`, { email: e, permission: "read" }, mallory.apiKey);
      expect(r.status, JSON.stringify(r.data)).toBe(201);
      results.push(r.data.email);
    }
    expect(results.slice(0, 20).every((x) => x === "welcome"), JSON.stringify(results)).toBe(true);
    expect(results[20]).toBe("not_sent_daily_limit");
    await waitFor(() => sendMail.mock.calls.filter((c) => isWelcome(c[0])).length >= 20, 20000, "20 welcome emails");
    await sleep(1200);
    expect(sendMail.mock.calls.filter((c) => isWelcome(c[0]))).toHaveLength(20);
    expect(mailsTo(sendMail, emails[20]).filter(isWelcome)).toHaveLength(0);
    const roster = await jsonRequest(app, "GET", `/nests/${n.id}/collaborators`, undefined, mallory.apiKey);
    expect(roster.data.collaborators).toHaveLength(21);
  }, 60000);
});

// ─── Amendment A1: the brandable assistant name ───────────────────────────

describe("A1 the assistant's name is brandable (enterprise)", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;
  let priya: User;

  beforeAll(async () => {
    clearEnv();
    defaultEnv();
    installModelMock();
    env = setupTestEnv();
    app = await createTestApp("key", { tier: "enterprise", ownerEmail: "admin@example.com", features: ["byok", "hootie_branding"], gateway: TEST_GATEWAY });
    priya = await registerUser(app, "priya@example.com", "Priya Shah");
    await resetAuthRateLimit();
  });
  afterAll(async () => env.cleanup());
  beforeEach(() => {
    process.env.HOOTIE_NAME = "Atlas";
  });

  it("EX-190 HOOTIE_NAME=Atlas: the welcome email says ATLAS'S SUMMARY and 'your agent can ask Atlas: context_ask_nest'; no user-facing text contains Hootie", async () => {
    const n = await makeNest(app, priya, "Atlas nest", ["A", "B"]);
    const dana = fresh("dana");
    await jsonRequest(app, "POST", `/nests/${n.id}/collaborators`, { email: dana, permission: "read" }, priya.apiKey);
    const m = await welcomeFor(dana, n.name);
    expect(m.text).toContain("ATLAS'S SUMMARY (AI, from documents you can read)");
    expect(m.text).toContain("Once connected, your agent can ask Atlas: context_ask_nest");
    // Rollup 1: the ask-by-email paragraph ("Atlas, the nest's assistant, answers…") is absent.
    expect(m.text).not.toContain("ASK THE NEST BY EMAIL");
    for (const part of [m.text, m.html, m.subject]) expect(part).not.toMatch(/hootie/i);
    expect(fromOf(m)).toEqual({ name: "ContextNest", address: FROM_ADDR });
  });

  it("EX-193 HOOTIE_NAME='<b>Ops</b>\\nBot': the HTML shows the name escaped, and the subject and headers carry no line break", async () => {
    process.env.HOOTIE_NAME = "<b>Ops</b>\nBot";
    const n = await makeNest(app, priya, "Escaped name nest", ["A"]);
    const dana = fresh("dana");
    await jsonRequest(app, "POST", `/nests/${n.id}/collaborators`, { email: dana, permission: "read" }, priya.apiKey);
    const m = await welcomeFor(dana, n.name);
    expect(m.html).not.toContain("<b>Ops</b>");
    expect(m.html).toContain("&lt;b&gt;Ops&lt;/b&gt;");
    expect(m.subject).not.toMatch(/[\r\n]/);
    for (const h of ["List-Unsubscribe", "List-Unsubscribe-Post", "Message-ID"]) expect(header(m, h) ?? "").not.toMatch(/[\r\n]/);
    expect(fromOf(m).name).toBe("ContextNest");
  });

  it("EX-195 a summary cached under 'Hootie' is reused after a rename to 'Atlas', and the next email says ATLAS'S SUMMARY", async () => {
    delete process.env.HOOTIE_NAME;
    const n = await makeNest(app, priya, "Rename nest", ["A", "B"]);
    const d1 = fresh("dana");
    await jsonRequest(app, "POST", `/nests/${n.id}/collaborators`, { email: d1, permission: "read" }, priya.apiKey);
    const first = await welcomeFor(d1, n.name);
    expect(first.text).toContain("HOOTIE'S SUMMARY");
    const calls = model.calls.length;
    process.env.HOOTIE_NAME = "Atlas";
    const d2 = fresh("dana");
    await jsonRequest(app, "POST", `/nests/${n.id}/collaborators`, { email: d2, permission: "read" }, priya.apiKey);
    const second = await welcomeFor(d2, n.name);
    expect(second.text).toContain("ATLAS'S SUMMARY");
    expect(model.calls.length).toBe(calls);
    expect(summaryOf(second.text.replace("ATLAS'S SUMMARY", "HOOTIE'S SUMMARY"))).toBe(summaryOf(first.text));
  });

  it("EX-194 (description) HOOTIE_NAME=Atlas: context_ask_nest keeps its name and its description says 'Ask Atlas…'", async () => {
    const n = await makeNest(app, priya, "Tool name nest", ["A"]);
    const r = await app.request(`/nests/${n.id}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${priya.apiKey}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    const raw = await r.text();
    const body = raw.startsWith("{") ? JSON.parse(raw) : JSON.parse(raw.split("\n").find((l: string) => l.startsWith("data: "))!.slice(6));
    const tool = (body.result?.tools ?? []).find((t: any) => t.name === "context_ask_nest");
    expect(tool, "context_ask_nest is offered with team chat off").toBeTruthy();
    expect(tool.description).toMatch(/^Ask Atlas, this nest's assistant\./);
    expect(tool.description).not.toMatch(/Hootie/);
  });
});

describe("A1 a lapsed entitlement falls back to Hootie", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;
  let priya: User;

  beforeAll(async () => {
    clearEnv();
    defaultEnv();
    process.env.HOOTIE_NAME = "Atlas";
    installModelMock();
    env = setupTestEnv();
    app = await createTestApp("key", { tier: "community", features: ["byok"], gateway: TEST_GATEWAY });
    priya = await registerUser(app, "priya@example.com", "Priya Shah");
    await resetAuthRateLimit();
  });
  afterAll(async () => env.cleanup());

  it("EX-192 HOOTIE_NAME=Atlas stored but the entitlement lapsed: nest emails and MCP asks say Hootie, and the stored value is kept", async () => {
    const n = await makeNest(app, priya, "Lapsed nest", ["A"]);
    const dana = fresh("dana");
    await jsonRequest(app, "POST", `/nests/${n.id}/collaborators`, { email: dana, permission: "read" }, priya.apiKey);
    const m = await welcomeFor(dana, n.name);
    expect(m.text).toContain("HOOTIE'S SUMMARY");
    expect(m.text).toContain("your agent can ask Hootie: context_ask_nest");
    expect(m.text).not.toContain("Atlas");
    const ask = await callTool(app, `/nests/${n.id}/mcp`, "context_ask_nest", { question: "What is here?" }, priya.apiKey);
    expect(ask.isError, ask.all).toBe(false);
    expect(ask.all).not.toContain("Atlas");
    expect(process.env.HOOTIE_NAME).toBe("Atlas");
  });
});
