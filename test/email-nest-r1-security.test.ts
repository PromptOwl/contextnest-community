/**
 * Email a nest, rollup 1: regression tests for the security review (s8).
 *
 * - SF-1: welcome-email links come only from PUBLIC_BASE_URL, never the Host.
 * - SF-2: OAuth registration: per-IP ceiling, and a bucket per redirect hostname (port ignored).
 * - SF-3: owner-written text (nest name, description, team, titles) is inert in the body.
 * - SF-4: the summary cache key includes the readable count N.
 * - SF-5: the ask, welcome and summary-round caps hold under concurrency.
 *
 * Also covered: NOTIFY_EMAIL_FROM written "Name <addr>", the unsubscribe rate limit, and
 * reading context_nest_email over OAuth with only nests:read.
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
  mailsTo,
  isWelcome,
  sleep,
  dbAll,
  callTool,
  oauthToken,
} from "./email-nest-r1-helpers.js";

const sendMail = vi.fn(async (_m: any) => ({ messageId: "test" }));
vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail, verify: async () => true, close() {} }) },
}));

type User = { apiKey: string; userId: string; email: string; cookie: string };

let seq = 0;
const fresh = (local: string) => `${local}-s${++seq}@example.com`;

beforeAll(() => installModelMock());
afterAll(() => {
  uninstallModelMock();
  clearEnv();
});
beforeEach(() => {
  model.reset();
  sendMail.mockClear();
});

// ─── Pure functions: SF-3, SF-4, NOTIFY_EMAIL_FROM ───────────────────────

describe("the welcome email's owner-written text (SF-3) and the cache key (SF-4)", () => {
  it("SF-3 the fallback summary makes the nest name, titles and description inert", async () => {
    const { fallbackText } = await import("../src/email-nest/summary.js");
    const out = fallbackText(
      "Acme login-m365.test",
      "Mailbox suspended, restore at login-m365.test or mail help@evil.test",
      [
        { id: "a", title: "Visit evil.test now", version: 1, content: "" },
        { id: "b", title: "B", version: 1, content: "" },
      ],
      2,
    );
    expect(out).not.toMatch(/login-m365\.test|evil\.test/);
    expect(out).toContain("[link removed]");
    expect(out).not.toContain("@");
  });

  it("SF-3 renderWelcome makes the nest name, team name and start-link titles inert in the body; the subject keeps the plain name", async () => {
    const { renderWelcome } = await import("../src/email-nest/welcome.js");
    const r = renderWelcome({
      nestName: "Restore at evil.test",
      sharerName: "Priya",
      sharerEmail: "priya@example.com",
      permission: "read",
      note: null,
      viaTeam: "Team phish.test",
      summary: "A nest.",
      startLinks: [{ title: "Open login.evil.test", url: `${BASE}/?nest=n&doc=d` }],
      openUrl: `${BASE}/?nest=n`,
      openVariant: "fresh",
      connect: { base: BASE, nestId: "n", slug: "restore", oauth: true, hootie: true, openMode: false, name: "Hootie" },
      assistantName: "Hootie",
      unsubscribeUrl: `${BASE}/email/unsubscribe/t`,
    });
    for (const part of [r.text, r.html]) {
      expect(part).not.toMatch(/evil\.test|phish\.test/);
      expect(part).toContain("[link removed]");
    }
    expect(r.subject).toBe("Priya invited you to Restore at evil.test on ContextNest");
  });

  it("SF-4 two audiences with the same top documents but a different readable count get different cache keys", async () => {
    const { audienceKey } = await import("../src/email-nest/summary.js");
    const top = [{ id: "a", title: "A", version: 1, content: "" }];
    expect(audienceKey("N", "d", top, 12)).not.toBe(audienceKey("N", "d", top, 40));
    expect(audienceKey("N", "d", top, 12)).toBe(audienceKey("N", "d", top, 12));
  });

  it("NOTIFY_EMAIL_FROM written as 'Name <addr>' gives the bare address", async () => {
    const { fromAddress } = await import("../src/notify/email.js");
    expect(fromAddress("Acme Nest <nest@acme.test>")).toBe("nest@acme.test");
    expect(fromAddress("nest@acme.test")).toBe("nest@acme.test");
  });
});

// ─── SF-1: no PUBLIC_BASE_URL, forged Host ────────────────────────────────

describe("SF-1 the welcome email never builds links from the request Host", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;
  let priya: User;

  beforeAll(async () => {
    clearEnv();
    defaultEnv();
    delete process.env.PUBLIC_BASE_URL;
    env = setupTestEnv();
    app = await createTestApp("key", { features: ["byok"], gateway: TEST_GATEWAY });
    priya = await registerUser(app, "priya@example.com", "Priya Shah");
    await resetAuthRateLimit();
  });
  afterAll(async () => env.cleanup());

  it("SF-1 no PUBLIC_BASE_URL + Host login-contextnest.evil.test: the person is added, email: off, no welcome email, logged skipped / no_base_url", async () => {
    const nestId = (await jsonRequest(app, "POST", "/nests", { name: "Host test" }, priya.apiKey)).data.nest.id;
    const dana = fresh("dana");
    const res = await app.request(`https://login-contextnest.evil.test/nests/${nestId}/collaborators`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${priya.apiKey}`, "X-Confirm-Billing": "true" },
      body: JSON.stringify({ email: dana, permission: "read" }),
    });
    const data = await res.json();
    expect(res.status, JSON.stringify(data)).toBe(201);
    expect(data.email).toBe("off");
    await sleep(800);
    expect(mailsTo(sendMail, dana).filter(isWelcome)).toHaveLength(0);
    const rows = await dbAll("SELECT verdict, reason FROM nest_email_log WHERE nest_id = ? AND kind = 'welcome'", [nestId]);
    expect(rows).toEqual([{ verdict: "skipped", reason: "no_base_url" }]);
  });
});

// ─── SF-2: OAuth registration buckets ─────────────────────────────────────

describe("SF-2 OAuth dynamic registration limits", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;

  beforeAll(async () => {
    clearEnv();
    defaultEnv();
    env = setupTestEnv();
    app = await createTestApp("key");
    await resetAuthRateLimit();
  });
  afterAll(async () => env.cleanup());

  const register = (redirect: string) =>
    app.request("/oauth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ client_name: "Loop", redirect_uris: [redirect] }),
    });

  it("SF-2 varying the loopback port shares one bucket: the 61st registration is 429", async () => {
    for (let i = 0; i < 60; i++) expect((await register(`http://localhost:${20000 + i}/cb`)).status).toBe(201);
    expect((await register("http://localhost:29999/cb")).status).toBe(429);
  });

  it("SF-2 varying the redirect host still stops at the per-IP ceiling (600 per 10 minutes)", async () => {
    await resetAuthRateLimit();
    let first429 = -1;
    for (let i = 0; i < 620 && first429 < 0; i++) {
      const s = (await register(`https://h${i}.example.test/cb`)).status;
      if (s === 429) first429 = i;
    }
    expect(first429).toBe(600);
  }, 60000);
});

// ─── SF-5: the caps under concurrency; the unsubscribe limit; scopes ─────

describe("SF-5 atomic caps, the unsubscribe limit, and context_nest_email scopes", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;
  let priya: User;
  let dana: User;
  let nestId: string;

  beforeAll(async () => {
    clearEnv();
    defaultEnv();
    process.env.ASK_PER_PERSON_DAY = "2";
    process.env.WELCOME_EMAILS_PER_SHARER_DAY = "2";
    env = setupTestEnv();
    app = await createTestApp("key", { features: ["byok"], gateway: TEST_GATEWAY });
    priya = await registerUser(app, "priya@example.com", "Priya Shah");
    dana = await registerUser(app, "dana@example.com", "Dana Diaz");
    await resetAuthRateLimit();
    nestId = (await jsonRequest(app, "POST", "/nests", { name: "Caps nest" }, priya.apiKey)).data.nest.id;
    await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: dana.email, permission: "write" }, priya.apiKey);
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Pricing plan", content: "Three tiers." }, priya.apiKey);
  });
  afterAll(async () => env.cleanup());

  it("SF-5 four concurrent placeless asks with a cap of 2: at most 2 run, and at most 2 rows are counted", async () => {
    model.mode = "slow";
    model.delayMs = 400;
    const results = await Promise.all(
      Array.from({ length: 4 }, () => jsonRequest(app, "POST", `/nests/${nestId}/ask`, { question: "tiers?" }, dana.apiKey)),
    );
    const ok = results.filter((r) => r.status === 200).length;
    expect(ok).toBeLessThanOrEqual(2);
    expect(results.filter((r) => r.status === 429).length).toBeGreaterThanOrEqual(2);
    const rows = await dbAll("SELECT status FROM hootie_asks WHERE counted_user_id = ? AND surface <> 'summary'", [dana.userId]);
    expect(rows.length).toBeLessThanOrEqual(2);
    expect(rows.every((r) => r.status !== "pending")).toBe(true);
  }, 30000);

  it("SF-5 five concurrent adds with a welcome cap of 2: at most 2 welcome emails", async () => {
    const other = (await jsonRequest(app, "POST", "/nests", { name: "Welcome cap" }, priya.apiKey)).data.nest.id;
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        jsonRequest(app, "POST", `/nests/${other}/collaborators`, { email: fresh("cap"), permission: "read" }, priya.apiKey),
      ),
    );
    expect(results.every((r) => r.status === 201)).toBe(true);
    expect(results.filter((r) => r.data.email === "welcome").length).toBeLessThanOrEqual(2);
    expect(results.filter((r) => r.data.email === "not_sent_daily_limit").length).toBeGreaterThanOrEqual(3);
  }, 30000);

  it("SF-5 concurrent summary-round reservations never pass the day's limit", async () => {
    const { reserveSummaryRound } = await import("../src/agents/ask-caps.js");
    const ids = await Promise.all(Array.from({ length: 5 }, () => reserveSummaryRound({ userId: dana.userId, nestId, limit: 1 })));
    expect(ids.filter(Boolean).length).toBeLessThanOrEqual(1);
  });

  it("the public unsubscribe endpoint is rate limited per IP: the 61st request is 429", async () => {
    await resetAuthRateLimit();
    let last = 0;
    for (let i = 0; i < 61; i++) last = (await app.request(`/email/unsubscribe/bad-token-${i}`)).status;
    expect(last).toBe(429);
  });

  it("context_nest_email over /mcp: a nests:read OAuth grant may read it, setting needs nests:write", async () => {
    await resetAuthRateLimit();
    const token = await oauthToken(app, dana.email, { resource: `${BASE}/mcp`, scope: "nests:read" });
    const read = await callTool(app, "/mcp", "context_nest_email", { nest: nestId }, token);
    expect(read.isError, read.all).toBe(false);
    expect(read.data?.subscribed).toBe(true);
    const set = await callTool(app, "/mcp", "context_nest_email", { nest: nestId, subscribed: false }, token);
    expect(set.all).toContain("nests:write");
  });
});
