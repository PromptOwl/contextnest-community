/**
 * Email a nest, rollup 1: regression tests for the evaluation (s10) defects.
 *
 * - D1: the Connect modal leads with the deep link, from the shared copy (source checks; the modal is a Radix portal).
 * - D2: a read-only key on /mcp/nests/<id> gets the read-only refusal for context_ask_nest, not "Tool not found".
 * - D4: the fallback summary says "1 document".
 * - D5: the welcome HTML matches the mock-up (note label, quoted note, no repeated raw URLs, role badge).
 * - D7: the unsubscribe pages link to the nest (Connect) and to the account.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { readFileSync } from "fs";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";
import { BASE, TEST_GATEWAY, installModelMock, uninstallModelMock, defaultEnv, clearEnv, callTool, mintKey } from "./email-nest-r1-helpers.js";

vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail: async () => ({ messageId: "t" }), verify: async () => true, close() {} }) },
}));

type User = { apiKey: string; userId: string; email: string; cookie: string };

beforeAll(() => installModelMock());
afterAll(() => {
  uninstallModelMock();
  clearEnv();
});

const welcomeInput = (over: Record<string, unknown> = {}) => ({
  nestName: "Pricing research",
  sharerName: "Priya Shah",
  sharerEmail: "priya@example.com",
  permission: "write",
  note: "Start with the tiers doc.",
  viaTeam: null,
  summary: "A nest about prices.",
  startLinks: [
    { title: "2027 pricing tiers", url: `${BASE}/?nest=n1&doc=nodes%2Ftiers` },
    { title: "Decision log", url: `${BASE}/?nest=n1&doc=nodes%2Flog` },
  ],
  openUrl: `${BASE}/?nest=n1&invite=dana%40example.com`,
  openVariant: "fresh" as const,
  connect: { base: BASE, nestId: "n1", slug: "pricing-research", oauth: true, hootie: true, openMode: false, name: "Hootie" },
  assistantName: "Hootie",
  unsubscribeUrl: `${BASE}/email/unsubscribe/tok`,
  ...over,
});
const count = (hay: string, needle: string) => hay.split(needle).length - 1;

describe("D4 and D5: the welcome email's words and HTML", () => {
  it("D4 one readable document is '1 document'; more are 'documents'", async () => {
    const { fallbackText } = await import("../src/email-nest/summary.js");
    expect(fallbackText("Launch plan", "", [{ id: "a", title: "Launch dates", version: 1, content: "" }], 1)).toBe(
      "Launch plan holds 1 document you can read: Launch dates.",
    );
    expect(fallbackText("N", "", [{ id: "a", title: "A", version: 1, content: "" }], 2)).toContain("holds 2 documents");
  });

  it("D5 the note label is not uppercased, the note is quoted, and the role badge is 'Editor' then 'read and edit'", async () => {
    const { renderWelcome } = await import("../src/email-nest/welcome.js");
    const { html, text } = renderWelcome(welcomeInput() as any);
    expect(html).not.toMatch(/text-transform:\s*uppercase/);
    expect(html).toContain("Note from Priya Shah (priya@example.com)");
    expect(html).toContain("&ldquo;Start with the tiers doc.&rdquo;");
    expect(html).toMatch(/>Editor<\/span> <span[^>]*>read and edit<\/span>/);
    // The plain-text part keeps the PRD §7.1 line.
    expect(text).toContain("Your access: Editor (read and edit).");
  });

  it("D5 no raw URL is repeated under its link: each link URL appears once in the HTML (its href)", async () => {
    const { renderWelcome } = await import("../src/email-nest/welcome.js");
    const { html } = renderWelcome(welcomeInput() as any);
    const esc = (u: string) => u.replace(/&/g, "&amp;");
    for (const u of [`${BASE}/?nest=n1&doc=nodes%2Ftiers`, `${BASE}/?nest=n1&invite=dana%40example.com`, `${BASE}/email/unsubscribe/tok`, `${BASE}/?nest=n1&connect=1`]) {
      expect(count(html, esc(u)), u).toBe(1);
    }
  });

  it("D1 (copy source) the email and the Connect modal use the same connect-copy words", async () => {
    const { CONNECT_COPY } = await import("../src/shared/connect-copy.js");
    const { renderWelcome } = await import("../src/email-nest/welcome.js");
    const { html } = renderWelcome(welcomeInput() as any);
    const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    for (const s of [CONNECT_COPY.claudeCodeThen, CONNECT_COPY.claudeAiSteps, CONNECT_COPY.title]) expect(html).toContain(esc(s));
    const section = readFileSync("ui/src/components/ConnectAgentSection.tsx", "utf8");
    expect(section).toMatch(/from "\.\.\/\.\.\/\.\.\/src\/shared\/connect-copy"/);
    for (const k of ["claudeCodeThen", "claudeAiSteps", "othersSteps", "keyFallback", "askLead"]) expect(section).toContain(`CONNECT_COPY.${k}`);
    const modal = readFileSync("ui/src/components/ConnectModal.tsx", "utf8");
    // The agent section comes before any API-key copy, and keys sit under "Use an API key instead".
    expect(modal.indexOf("<ConnectAgentSection")).toBeGreaterThan(-1);
    expect(modal.indexOf("<ConnectAgentSection")).toBeLessThan(modal.indexOf("External-client API key"));
    expect(modal).toContain("CONNECT_COPY.keyMore");
    // With sign-in on, the Claude Code command is the deep link, with no Bearer header.
    expect(modal).toMatch(/claudeCodeAddCommand\(connectSlug\(nestName\), nestDeepLink\(serverUrl, nestId\)\)/);
    // A1: no literal "Hootie" left in what the modal renders.
    expect(modal.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "")).not.toMatch(/Hootie/);
  });
});

describe("D2 and D7 on a running server", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;
  let priya: User;
  let dana: User;
  let nestId: string;

  beforeAll(async () => {
    clearEnv();
    defaultEnv();
    env = setupTestEnv();
    app = await createTestApp("key", { features: ["byok"], gateway: TEST_GATEWAY });
    priya = await registerUser(app, "priya@example.com", "Priya Shah");
    dana = await registerUser(app, "dana@example.com", "Dana Diaz");
    await resetAuthRateLimit();
    nestId = (await jsonRequest(app, "POST", "/nests", { name: "Pricing research" }, priya.apiKey)).data.nest.id;
    await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: dana.email, permission: "write" }, priya.apiKey);
  });
  afterAll(async () => env.cleanup());

  it("D2 a read-only key calling context_ask_nest gets the read-only refusal on the deep link, the per-nest MCP and /mcp alike", async () => {
    const { askReadOnlyRefusal } = await import("../src/mcp/nest-agent-tools.js");
    const ro = await mintKey(app, dana.apiKey, { nest_id: nestId, capability: "read" });
    for (const path of [`/mcp/nests/${nestId}`, `/nests/${nestId}/mcp`]) {
      const r = await callTool(app, path, "context_ask_nest", { question: "tiers?" }, ro);
      expect(r.isError, `${path}: ${r.all}`).toBe(true);
      expect(r.all, path).toContain(askReadOnlyRefusal("key"));
      expect(r.all, path).not.toMatch(/not found/i);
    }
    const r = await callTool(app, "/mcp", "context_ask_nest", { nest: nestId, question: "tiers?" }, ro);
    expect(r.all).toContain(askReadOnlyRefusal("key"));
  });

  it("D7 the unsubscribe confirm and done pages link to the nest's Connect panel and to the account", async () => {
    const { unsubscribeToken } = await import("../src/email-nest/address.js");
    const token = await unsubscribeToken(nestId, dana.userId);
    expect(token).toBeTruthy();
    const connect = `${BASE}/?nest=${nestId}&amp;connect=1`;
    const get = await app.request(`/email/unsubscribe/${token}`);
    const getHtml = await get.text();
    expect(get.status).toBe(200);
    expect(getHtml).toContain(`href="${connect}"`);
    expect(getHtml).toContain('href="/account"');
    const post = await app.request(`/email/unsubscribe/${token}`, { method: "POST" });
    const postHtml = await post.text();
    expect(post.status).toBe(200);
    expect(postHtml).toContain(`href="${connect}"`);
    expect(postHtml).toContain('href="/account"');
    expect(postHtml).toContain(">Open the nest<");
  });
});
