/**
 * Email a nest, rollup 2 — S2 caps and refusal limits (prd.md §5.3.10, §5.4,
 * §10.3 EX-42–EX-44, EX-100, EX-138).
 *
 * Daily caps count `hootie_asks` rows (§5.4); the suites seed them with ISO
 * UTC `created_at` and status 'answered', as rollup 1's cap suite does.
 * EX-138 runs last: it uses up this server's hourly refusal budget.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { randomUUID } from "crypto";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";
import {
  MARKER,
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
  sleep,
  waitFor,
  s2Fixtures,
  mailsSince,
  mailsTo,
  isInvite,
  header,
  replyAddressOf,
  seedAsks,
  clearSeededAsks,
  userIdOf,
  callTool,
  type Mail,
  type Person,
} from "./email-nest-r2-helpers.js";

const sendMail = vi.fn(async (_m: any) => ({ messageId: "test" }));
vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail, verify: async () => true, close() {} }) },
}));

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: Person;
const fx = s2Fixtures({ app: () => app, sendMail });
const QUIET_MS = 500;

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
  model.text = "Three tiers. See [[2027 pricing tiers]].";
  r2Env();
  process.env.WELCOME_EMAILS_PER_SHARER_DAY = "1000";
});

const tag = () => randomUUID().slice(0, 6);
const nestFor = () => fx.makeNest(priya, `Pricing research ${tag()}`, ["2027 pricing tiers", "Decision log"]);
const reTo = (email: string, since: number, label = "a reply") => waitFor(() => fx.reMails(email, since)[0], 12000, `${label} to ${email}`);

describe("S2 the email sub-caps (§5.4)", () => {
  it("EX-42 Dana has had 20 email answers in N today and sends a 21st: the email sub-cap refusal (with Reply-To and the marker), no turn", async () => {
    const n = await nestFor();
    const dana = await fx.addNew(n, priya);
    await seedAsks(20, { surface: "email", userId: await userIdOf(dana.email), nestId: n.id });
    const calls0 = model.calls.length;
    const since = fx.mark();
    const r = await fx.reply(dana, "One more question?");
    const m = await reTo(dana.email, since, "the capped refusal");
    expect(await outcome(r.sesId)).toMatch(/^capped\|/);
    expect(m.text).toContain("You've asked 20 questions by email today. Ask again tomorrow, or open the nest.");
    expect(m.subject).toBe(`Re: ${dana.subject}`);
    expect(replyAddressOf(m)).toBe(dana.address);
    expect(m.text).toContain(MARKER);
    expect(header(m, "Auto-Submitted")).toBe("auto-replied");
    expect(model.calls.length).toBe(calls0);
  });

  it("EX-42 (control) 19 email answers today: the 20th is answered", async () => {
    const n = await nestFor();
    const dana = await fx.addNew(n, priya);
    await seedAsks(19, { surface: "email", userId: await userIdOf(dana.email), nestId: n.id });
    const since = fx.mark();
    const r = await fx.reply(dana, "Question twenty?");
    await reTo(dana.email, since);
    expect(await outcome(r.sesId)).toMatch(/^answered\|/);
  });

  it("EX-42 (per nest) 20 email answers in another nest do not cap Dana in N", async () => {
    const n = await nestFor();
    const other = await nestFor();
    const dana = await fx.addNew(n, priya);
    await seedAsks(20, { surface: "email", userId: await userIdOf(dana.email), nestId: other.id });
    const since = fx.mark();
    const r = await fx.reply(dana, "Fresh nest question?");
    await reTo(dana.email, since);
    expect(await outcome(r.sesId)).toMatch(/^answered\|/);
  });

  it("EX-43 Dana got a `capped` refusal 10 min ago and sends another: nothing is sent, `refusal_suppressed`", async () => {
    const n = await nestFor();
    const dana = await fx.addNew(n, priya);
    await seedAsks(20, { surface: "email", userId: await userIdOf(dana.email), nestId: n.id });
    let since = fx.mark();
    const r1 = await fx.reply(dana, "One more question?");
    await reTo(dana.email, since, "the first capped refusal");
    expect(await outcome(r1.sesId)).toMatch(/^capped\|/);
    since = fx.mark();
    const r2 = await fx.reply(dana, "And another?", { messageId: `<${randomUUID()}@mail.example.org>` });
    expect(await outcome(r2.sesId)).toContain("refusal_suppressed");
    await sleep(QUIET_MS);
    expect(mailsSince(sendMail, since)).toHaveLength(0);
  });

  it("EX-44 N has had 200 email answers today; Lee asks: the nest sub-cap refusal", async () => {
    const n = await nestFor();
    const lee = await fx.addNew(n, priya, { email: fx.fresh("lee") });
    for (let i = 0; i < 10; i++) await seedAsks(20, { surface: "email", userId: randomUUID(), nestId: n.id });
    const calls0 = model.calls.length;
    const since = fx.mark();
    const r = await fx.reply(lee, "What did we decide?");
    const m = await reTo(lee.email, since, "the nest sub-cap refusal");
    expect(await outcome(r.sesId)).toMatch(/^capped\|/);
    expect(m.text).toContain("This nest has answered all the email questions it can today. Try tomorrow, or open the nest.");
    expect(model.calls.length).toBe(calls0);
  });

  it("EX-44 (per server) 1,000 email answers on the server today: the same refusal", async () => {
    const n = await nestFor();
    const lee = await fx.addNew(n, priya, { email: fx.fresh("lee") });
    const other = await nestFor();
    // TD-3: one seed user, deleted afterwards, so the server's day is not used up for EX-100.
    const seedUser = randomUUID();
    try {
      for (let i = 0; i < 50; i++) await seedAsks(20, { surface: "email", userId: seedUser, nestId: i < 5 ? randomUUID() : other.id });
      const since = fx.mark();
      const r = await fx.reply(lee, "What did we decide?");
      const m = await reTo(lee.email, since, "the server sub-cap refusal");
      expect(await outcome(r.sesId)).toMatch(/^capped\|/);
      expect(m.text).toContain("This nest has answered all the email questions it can today. Try tomorrow, or open the nest.");
    } finally {
      await clearSeededAsks(seedUser);
    }
  });

  it("EX-44 (config) EMAIL_ASK_PER_NEST_DAY=2: the third email question in N is refused", async () => {
    process.env.EMAIL_ASK_PER_NEST_DAY = "2";
    const n = await nestFor();
    const lee = await fx.addNew(n, priya, { email: fx.fresh("lee") });
    await seedAsks(2, { surface: "email", userId: randomUUID(), nestId: n.id });
    const r = await fx.reply(lee, "What did we decide?");
    expect(await outcome(r.sesId)).toMatch(/^capped\|/);
  });
});

describe("S2 the burst limit is shared with MCP (§5.4)", () => {
  it("EX-100 30 asks over MCP in 5 min, then Dana emails: the email burst refusal, no turn", async () => {
    const n = await nestFor();
    const dana = await fx.addNew(n, priya);
    // Dana claims her invited account (temp password → sign in) and mints a key.
    const invite = await waitFor(() => mailsTo(sendMail, dana.email).find(isInvite), 5000, "invite email");
    const temp = invite.text.match(/Temporary password:\s*(\S+)/)?.[1];
    expect(temp).toBeTruthy();
    await resetAuthRateLimit();
    const login = await app.request("/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email: dana.email, password: temp }) });
    expect(login.status).toBe(200);
    const cookie = (login.headers.get("set-cookie") || "").split(";")[0];
    const keyRes = await app.request("/auth/keys", { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify({ label: "dana" }) });
    const keyData: any = await keyRes.json();
    const key = keyData.key ?? keyData.apiKey ?? keyData.api_key;
    expect(key).toBeTruthy();
    for (let i = 0; i < 30; i++) {
      const r = await callTool(app, `/nests/${n.id}/mcp`, "context_ask_nest", { question: `mcp question ${i}` }, key);
      expect(r.isError, r.all).toBe(false);
    }
    const calls0 = model.calls.length;
    const since = fx.mark();
    const r = await fx.reply(dana, "And by email?");
    const m = await reTo(dana.email, since, "the burst refusal");
    expect(await outcome(r.sesId)).toMatch(/^capped\|/);
    expect(m.text).toContain("You've asked a lot of questions in a short time. Try again in a few minutes.");
    expect(model.calls.length).toBe(calls0);
  }, 90000);
});

describe("S2 refusal limits (§5.3.10) — runs last", () => {
  it("EX-138 101 DMARC-passing senders write to one address within an hour: the 101st gets no refusal, `refusal_suppressed`", async () => {
    const n = await nestFor();
    const dana = await fx.addNew(n, priya);
    let firstRefusals = 0;
    for (let i = 0; i < 100; i++) {
      const since = fx.mark();
      const r = await fx.reply(dana, "hello?", { from: `stranger${i}@s${i}.test`, messageId: `<${randomUUID()}@s${i}.test>` });
      expect(r.status).toBe(200);
      await outcome(r.sesId);
      if (i < 5) firstRefusals += mailsSince(sendMail, since, `stranger${i}@s${i}.test`).length;
    }
    // The first sender to an address gets the not_yours refusal.
    expect(firstRefusals).toBeGreaterThanOrEqual(1);
    const since = fx.mark();
    const r = await fx.reply(dana, "hello?", { from: "stranger100@s100.test", messageId: `<${randomUUID()}@s100.test>` });
    expect(await outcome(r.sesId)).toContain("refusal_suppressed");
    await sleep(QUIET_MS);
    expect(mailsSince(sendMail, since)).toHaveLength(0);
  }, 240000);
});
