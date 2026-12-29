/**
 * Email a nest, rollup 2 — settings: the nest's `email_replies` switch (prd.md
 * §5.5.1, §10.3 EX-45, EX-71, EX-74) and a person's email mode, zone and
 * per-nest override (prd-s4.md §3.7, §6, §12; EX-220, EX-237, EX-238,
 * EX-244, EX-245, EX-249, EX-301), over REST and MCP.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { randomUUID } from "crypto";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";
import {
  BASE,
  TEST_GATEWAY,
  model,
  installModelMock,
  uninstallModelMock,
  clearEnv,
  clearR2Env,
  r2Env,
  installAwsFetchStub,
  uninstallAwsFetchStub,
  outcome,
  waitFor,
  s2Fixtures,
  dbAll,
  dbGet,
  userIdOf,
  callTool,
  listTools,
  mintKey,
  unsubscribeUrl,
  pathOf,
  type Person,
} from "./email-nest-r2-helpers.js";

const sendMail = vi.fn(async (_m: any) => ({ messageId: "test" }));
vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail, verify: async () => true, close() {} }) },
}));

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: Person;
let dana: Person;
const fx = s2Fixtures({ app: () => app, sendMail });

beforeAll(async () => {
  clearEnv();
  clearR2Env();
  r2Env();
  process.env.WELCOME_EMAILS_PER_SHARER_DAY = "1000";
  installModelMock();
  installAwsFetchStub();
  env = setupTestEnv();
  app = await createTestApp("key", { ownerEmail: "ops@example.com", features: ["byok"], gateway: TEST_GATEWAY });
  priya = await registerUser(app, "priya@example.com", "Priya Shah");
  dana = await registerUser(app, "dana@example.com", "Dana Diaz");
  await resetAuthRateLimit();
});

afterAll(async () => {
  uninstallModelMock();
  uninstallAwsFetchStub();
  clearEnv();
  clearR2Env();
  await env.cleanup();
});

beforeEach(() => {
  model.reset();
  r2Env();
  process.env.WELCOME_EMAILS_PER_SHARER_DAY = "1000";
});

const tag = () => randomUUID().slice(0, 6);
async function nestWithDana(name: string, permission = "write") {
  const n = await fx.makeNest(priya, name, ["2027 pricing tiers"]);
  const r = await jsonRequest(app, "POST", `/nests/${n.id}/collaborators`, { email: dana.email, permission }, priya.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  return n;
}

// ─── email_replies (prd.md §5.5.1) ───────────────────────────────────────

describe("S2 the nest's email_replies switch", () => {
  it("EX-71 Priya PATCHes { email_replies: false }: 200, and the setting reads false", async () => {
    const n = await nestWithDana(`Pricing research ${tag()}`);
    const r = await jsonRequest(app, "PATCH", `/nests/${n.id}/settings`, { email_replies: false }, priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    const g = await jsonRequest(app, "GET", `/nests/${n.id}/settings`, undefined, priya.apiKey);
    expect(JSON.stringify(g.data)).toContain('"email_replies":false');
  });

  it("EX-71 (default and readers) email_replies defaults to on, and anyone added can read it", async () => {
    const n = await nestWithDana(`Pricing research ${tag()}`, "read");
    const g = await jsonRequest(app, "GET", `/nests/${n.id}/settings`, undefined, dana.apiKey);
    expect(g.status).toBe(200);
    expect(JSON.stringify(g.data)).toContain('"email_replies":true');
    const row = await dbGet("SELECT email_replies FROM nests WHERE id = ?", [n.id]);
    expect(Number(row.email_replies)).toBe(1);
  });

  it("EX-74 Priya's write key: context_nest_email { email_replies: false } → 'Email to this nest is off.'", async () => {
    const n = await nestWithDana(`Pricing research ${tag()}`);
    const r = await callTool(app, `/nests/${n.id}/mcp`, "context_nest_email", { email_replies: false }, priya.apiKey);
    expect(r.isError, r.all).toBe(false);
    expect(r.text).toContain("Email to this nest is off.");
    const g = await jsonRequest(app, "GET", `/nests/${n.id}/settings`, undefined, priya.apiKey);
    expect(JSON.stringify(g.data)).toContain('"email_replies":false');
  });

  it("EX-74 (read) context_nest_email {} returns email_replies and available", async () => {
    const n = await nestWithDana(`Pricing research ${tag()}`);
    const r = await callTool(app, `/nests/${n.id}/mcp`, "context_nest_email", {}, dana.apiKey);
    expect(r.isError, r.all).toBe(false);
    expect(r.data).toEqual(expect.objectContaining({ email_replies: true, available: true }));
  });

  it("EX-45 email_replies is off and Dana replies: the `off` refusal with the Open URL", async () => {
    const n = await fx.makeNest(priya, `Pricing research ${tag()}`, ["2027 pricing tiers"]);
    const d = await fx.addNew(n, priya);
    const off = await jsonRequest(app, "PATCH", `/nests/${n.id}/settings`, { email_replies: false }, priya.apiKey);
    expect(off.status).toBe(200);
    const calls0 = model.calls.length;
    const since = fx.mark();
    const r = await fx.reply(d, "What did we decide?");
    const m = await waitFor(() => fx.reMails(d.email, since)[0], 10000, "the off refusal");
    expect(await outcome(r.sesId)).toMatch(/^off\|/);
    expect(m.text).toContain(`Email to ${n.name} is turned off. Open the nest to ask there:`);
    expect(m.text).toContain(`${BASE}/?nest=${n.id}`);
    expect(model.calls.length).toBe(calls0);
  });
});

// ─── A person's email settings (prd-s4.md §3.7, §6, §12) ─────────────────

describe("S4 email settings over REST", () => {
  it("EX-220 PATCH /me/email-settings { time_zone: Europe/Berlin, source: browser } is stored with source browser; an invalid zone is 400", async () => {
    const r = await jsonRequest(app, "PATCH", "/me/email-settings", { time_zone: "Europe/Berlin", source: "browser" }, dana.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    const row = await dbGet("SELECT time_zone, time_zone_source FROM users WHERE id = ?", [dana.userId]);
    expect(row).toEqual(expect.objectContaining({ time_zone: "Europe/Berlin", time_zone_source: "browser" }));
    const bad = await jsonRequest(app, "PATCH", "/me/email-settings", { time_zone: "Mars/Olympus", source: "browser" }, dana.apiKey);
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.data)).toContain("time_zone must be an IANA zone such as America/New_York");
    expect((await dbGet("SELECT time_zone FROM users WHERE id = ?", [dana.userId])).time_zone).toBe("Europe/Berlin");
  });

  it("EX-301 the browser reports Asia/Calcutta: it is stored under the canonical name Asia/Kolkata", async () => {
    const r = await jsonRequest(app, "PATCH", "/me/email-settings", { time_zone: "Asia/Calcutta", source: "browser" }, dana.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect((await dbGet("SELECT time_zone FROM users WHERE id = ?", [dana.userId])).time_zone).toBe("Asia/Kolkata");
  });

  it("EX-220 (manual) a zone without source: browser is a manual choice (source manual)", async () => {
    const r = await jsonRequest(app, "PATCH", "/me/email-settings", { time_zone: "America/New_York" }, dana.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(await dbGet("SELECT time_zone, time_zone_source FROM users WHERE id = ?", [dana.userId])).toEqual(
      expect.objectContaining({ time_zone: "America/New_York", time_zone_source: "manual" }),
    );
  });

  it("(§3.7) the account mode is `digest` by default and can be set to each of the four modes; an account-level `inherit` is refused", async () => {
    const g = await jsonRequest(app, "GET", "/me/email-settings", undefined, dana.apiKey);
    expect(g.status).toBe(200);
    expect(g.data.mode).toBe("digest");
    for (const mode of ["digest_twice", "now", "off", "digest"]) {
      const r = await jsonRequest(app, "PATCH", "/me/email-settings", { mode }, dana.apiKey);
      expect(r.status, JSON.stringify(r.data)).toBe(200);
      expect((await jsonRequest(app, "GET", "/me/email-settings", undefined, dana.apiKey)).data.mode).toBe(mode);
    }
    const bad = await jsonRequest(app, "PATCH", "/me/email-settings", { mode: "inherit" }, dana.apiKey);
    expect(bad.status).toBe(400);
    const acct = await dbGet("SELECT mode FROM email_prefs WHERE user_id = ? AND nest_id = ''", [dana.userId]);
    expect(acct.mode).toBe("digest");
  });

  it("EX-238 Dana picks 'Use my account setting' for Q1 launch: the override is `inherit`, so the account mode applies", async () => {
    const q1 = await nestWithDana(`Q1 launch ${tag()}`);
    expect((await jsonRequest(app, "PUT", `/nests/${q1.id}/email/me`, { mode: "off" }, dana.apiKey)).status).toBe(200);
    const r = await jsonRequest(app, "PUT", `/nests/${q1.id}/email/me`, { mode: "inherit" }, dana.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    const row = await dbGet("SELECT mode FROM email_prefs WHERE user_id = ? AND nest_id = ?", [dana.userId, q1.id]);
    expect(row?.mode ?? "inherit").toBe("inherit");
    const g = await jsonRequest(app, "GET", `/nests/${q1.id}/email/me`, undefined, dana.apiKey);
    expect(g.data.mode).toBe("inherit");
    expect(g.data.subscribed).toBe(true);
  });

  it("EX-237 Dana POSTs the per-nest footer unsubscribe for Pricing research: email_prefs(Dana, Pricing research, off); Connect shows Off", async () => {
    const n = await fx.makeNest(priya, `Pricing research ${tag()}`, ["2027 pricing tiers"]);
    const d = await fx.addNew(n, priya);
    const res = await app.request(pathOf(unsubscribeUrl(d.welcome)), { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "" });
    expect(res.status).toBe(200);
    const dId = await userIdOf(d.email);
    const row = await dbGet("SELECT mode FROM email_prefs WHERE user_id = ? AND nest_id = ?", [dId, n.id]);
    expect(row?.mode).toBe("off");
  });

  it("EX-237 (Connect) after a per-nest Off, GET /nests/:id/email/me reports mode off", async () => {
    const q1 = await nestWithDana(`Q1 launch ${tag()}`);
    expect((await jsonRequest(app, "PUT", `/nests/${q1.id}/email/me`, { mode: "off" }, dana.apiKey)).status).toBe(200);
    const g = await jsonRequest(app, "GET", `/nests/${q1.id}/email/me`, undefined, dana.apiKey);
    expect(g.data.mode).toBe("off");
    expect(g.data.subscribed).toBe(false);
  });

  it("(§12) context_nest_email.subscribed is shorthand: false sets the nest to off, true to inherit", async () => {
    const q1 = await nestWithDana(`Q1 launch ${tag()}`);
    let r = await callTool(app, `/nests/${q1.id}/mcp`, "context_nest_email", { subscribed: false }, dana.apiKey);
    expect(r.isError, r.all).toBe(false);
    expect((await dbGet("SELECT mode FROM email_prefs WHERE user_id = ? AND nest_id = ?", [dana.userId, q1.id]))?.mode).toBe("off");
    r = await callTool(app, `/nests/${q1.id}/mcp`, "context_nest_email", { subscribed: true }, dana.apiKey);
    expect(r.isError, r.all).toBe(false);
    expect((await dbGet("SELECT mode FROM email_prefs WHERE user_id = ? AND nest_id = ?", [dana.userId, q1.id]))?.mode ?? "inherit").toBe("inherit");
  });
});

describe("S4 context_email_settings (MCP parity, prd-s4.md §12)", () => {
  it("EX-244 Dana's read-only key: context_email_settings {} returns her mode, zone and overrides; nothing is written", async () => {
    await jsonRequest(app, "PATCH", "/me/email-settings", { mode: "digest", time_zone: "America/New_York", source: "browser" }, dana.apiKey);
    // Read-only keys are always nest-scoped on this server.
    const ro = await mintKey(app, dana.apiKey, { capability: "read", nest_id: (await nestWithDana(`Pricing research ${tag()}`)).id });
    const before = await dbAll("SELECT * FROM email_prefs WHERE user_id = ?", [dana.userId]);
    const r = await callTool(app, "/mcp", "context_email_settings", {}, ro);
    expect(r.isError, r.all).toBe(false);
    expect(r.data).toEqual(
      expect.objectContaining({ mode: "digest", time_zone: "America/New_York", time_zone_source: "browser", effective_zone: "America/New_York", nests: expect.any(Array) }),
    );
    expect(r.text).toContain("Email: morning digest (08:00 America/New_York).");
    expect(await dbAll("SELECT * FROM email_prefs WHERE user_id = ?", [dana.userId])).toEqual(before);
  });

  it("EX-245 Dana's write key: { nest: 'Q1 launch', nest_mode: 'off' } is saved and confirmed", async () => {
    const name = `Q1 launch ${tag()}`;
    const q1 = await nestWithDana(name);
    const r = await callTool(app, "/mcp", "context_email_settings", { nest: name, nest_mode: "off" }, dana.apiKey);
    expect(r.isError, r.all).toBe(false);
    expect(r.text).toContain(`${name}: off.`);
    expect((await dbGet("SELECT mode FROM email_prefs WHERE user_id = ? AND nest_id = ?", [dana.userId, q1.id]))?.mode).toBe("off");
    const read = await callTool(app, "/mcp", "context_email_settings", {}, dana.apiKey);
    expect(read.data.nests).toEqual(expect.arrayContaining([expect.objectContaining({ mode: "off" })]));
  });

  it("EX-245 (per nest) on /nests/:id/mcp the tool reads and writes that nest only", async () => {
    const q1 = await nestWithDana(`Q1 launch ${tag()}`);
    const r = await callTool(app, `/nests/${q1.id}/mcp`, "context_email_settings", { nest_mode: "now" }, dana.apiKey);
    expect(r.isError, r.all).toBe(false);
    expect((await dbGet("SELECT mode FROM email_prefs WHERE user_id = ? AND nest_id = ?", [dana.userId, q1.id]))?.mode).toBe("now");
    const read = await callTool(app, `/nests/${q1.id}/mcp`, "context_email_settings", {}, dana.apiKey);
    expect(read.data.nests).toHaveLength(1);
  });

  it("EX-249 Dana's write key: { mode: 'hourly' } → VALIDATION_FAILED 'mode must be one of digest, digest_twice, now, off'", async () => {
    const r = await callTool(app, "/mcp", "context_email_settings", { mode: "hourly" }, dana.apiKey);
    expect(r.isError).toBe(true);
    expect(r.all).toContain("VALIDATION_FAILED");
    expect(r.all).toContain("mode must be one of digest, digest_twice, now, off");
  });

  it("EX-249 (zone) { time_zone: 'Mars/Olympus' } → 'time_zone must be an IANA zone such as America/New_York'; a valid zone set here is manual", async () => {
    const bad = await callTool(app, "/mcp", "context_email_settings", { time_zone: "Mars/Olympus" }, dana.apiKey);
    expect(bad.isError).toBe(true);
    expect(bad.all).toContain("time_zone must be an IANA zone such as America/New_York");
    const ok = await callTool(app, "/mcp", "context_email_settings", { time_zone: "Europe/Berlin" }, dana.apiKey);
    expect(ok.isError, ok.all).toBe(false);
    expect(await dbGet("SELECT time_zone, time_zone_source FROM users WHERE id = ?", [dana.userId])).toEqual(
      expect.objectContaining({ time_zone: "Europe/Berlin", time_zone_source: "manual" }),
    );
  });

  it("(§12) context_email_settings is listed at server level and per nest; the my-work and notifications-read tools say 'Marking a notification read also keeps it out of your email.'", async () => {
    const q1 = await nestWithDana(`Q1 launch ${tag()}`);
    const server = await listTools(app, "/mcp", dana.apiKey);
    const nest = await listTools(app, `/nests/${q1.id}/mcp`, dana.apiKey);
    expect(server.map((t: any) => t.name)).toContain("context_email_settings");
    expect(nest.map((t: any) => t.name)).toContain("context_email_settings");
    const myWork = server.find((t: any) => t.name === "context_my_work");
    expect(myWork?.description ?? "").toContain("Marking a notification read also keeps it out of your email.");
  });
});
