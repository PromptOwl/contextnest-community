/**
 * Email a nest, rollup 2 — S2 inbound: the SNS endpoint and the gate's drop
 * steps (prd.md §5.3.5 steps a–h, k, n; §10.3).
 *
 * This suite's server has NO model configured (createTestApp without a
 * gateway), so a mail that passes every earlier step ends at step n
 * (`no_model`, EX-47). Every other example here stops before n.
 *
 * Inbound mail is fixture MIME inside an SES receipt notification inside a
 * signed SNS Notification (test/email-nest-r2-helpers.ts). AWS is never called:
 * the signing certificate and SubscribeURL are served by a fetch stub.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { randomUUID } from "crypto";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";
import {
  FROM_ADDR,
  CERT_URL,
  OTHER_TOPIC_ARN,
  TOPIC_ARN,
  REPLY_DOMAIN,
  model,
  installModelMock,
  uninstallModelMock,
  clearEnv,
  clearR2Env,
  r2Env,
  installAwsFetchStub,
  uninstallAwsFetchStub,
  fetched,
  snsNotification,
  snsSubscriptionConfirmation,
  sesNotification,
  postSns,
  sendInbound,
  inRow,
  outcome,
  sleep,
  s2Fixtures,
  mailsSince,
  type Person,
  type Member,
} from "./email-nest-r2-helpers.js";

const sendMail = vi.fn(async (_m: any) => ({ messageId: "test" }));
vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail, verify: async () => true, close() {} }) },
}));

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: Person;
const fx = s2Fixtures({ app: () => app, sendMail });
const QUIET_MS = 400;

beforeAll(async () => {
  clearEnv();
  clearR2Env();
  r2Env();
  process.env.WELCOME_EMAILS_PER_SHARER_DAY = "1000";
  installModelMock();
  installAwsFetchStub();
  env = setupTestEnv();
  // No gateway: no model is configured on this server (EX-47).
  app = await createTestApp("key", { ownerEmail: "ops@example.com", features: ["byok"] });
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
  r2Env();
  process.env.WELCOME_EMAILS_PER_SHARER_DAY = "1000";
});

/** Dana (new user) on "Pricing research", made on first use so each test fails on its own. */
let danaP: Promise<Member> | null = null;
const D = () => (danaP ??= (async () => {
  const nest = await fx.makeNest(priya, "Pricing research", ["2027 pricing tiers", "Decision log"]);
  return fx.addNew(nest, priya);
})());

/** Nothing at all was sent since `since` (after a short settle). */
async function expectNothingSent(since: number) {
  await sleep(QUIET_MS);
  expect(mailsSince(sendMail, since).map((m) => m.subject)).toEqual([]);
}

// ─── Steps a–c: the SNS envelope ──────────────────────────────────────────

describe("S2 inbound: the SNS endpoint (§5.3.5 a–c)", () => {
  it("EX-46 with EMAIL_NEST_REPLIES false, a POST to /email/inbound/sns is 404", async () => {
    const dana = await D();
    process.env.EMAIL_NEST_REPLIES = "false";
    const r = await fx.reply(dana, "What did we decide?");
    expect(r.status).toBe(404);
    expect(await inRow(r.sesId)).toBeFalsy();
  });

  it("EX-46 (control) with EMAIL_NEST_REPLIES true the same POST is acknowledged 200", async () => {
    const dana = await D();
    const r = await fx.reply(dana, "What did we decide?");
    expect(r.status).toBe(200);
  });

  it("EX-54 a bad SNS signature is 403 and nothing is stored", async () => {
    const dana = await D();
    const since = fx.mark();
    const r = await fx.reply(dana, "Bad signature", {}, { badSignature: true });
    expect(r.status).toBe(403);
    await sleep(QUIET_MS);
    expect(await inRow(r.sesId)).toBeFalsy();
    expect(mailsSince(sendMail, since)).toHaveLength(0);
  });

  it("EX-54 a validly signed message for the wrong topic is 403 and nothing is stored", async () => {
    const dana = await D();
    const r = await fx.reply(dana, "Wrong topic", {}, { topicArn: OTHER_TOPIC_ARN });
    expect(r.status).toBe(403);
    await sleep(QUIET_MS);
    expect(await inRow(r.sesId)).toBeFalsy();
  });

  it("EX-54 a signing certificate URL off sns.<region>.amazonaws.com is 403, and that URL is never fetched", async () => {
    const dana = await D();
    const evilCert = "https://evil.test/SimpleNotificationService-x.pem";
    const r = await fx.reply(dana, "Evil cert", {}, { certUrl: evilCert });
    expect(r.status).toBe(403);
    expect(fetched).not.toContain(evilCert);
    expect(await inRow(r.sesId)).toBeFalsy();
  });

  it("EX-139 a valid SNS message whose Timestamp is 2 h old is 403", async () => {
    const dana = await D();
    const r = await fx.reply(dana, "Old message", {}, { timestamp: new Date(Date.now() - 2 * 3600_000) });
    expect(r.status).toBe(403);
    await sleep(QUIET_MS);
    expect(await inRow(r.sesId)).toBeFalsy();
  });

  it("EX-55 a SubscriptionConfirmation whose SubscribeURL is on sns.us-east-1.amazonaws.com: that URL is fetched once", async () => {
    const dana = await D();
    const url = `https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription&TopicArn=${encodeURIComponent(TOPIC_ARN)}&Token=${randomUUID()}`;
    const before = fetched.filter((u) => u === url).length;
    const res = await postSns(app, snsSubscriptionConfirmation(url));
    expect(res.status).toBe(200);
    await sleep(QUIET_MS);
    expect(fetched.filter((u) => u === url).length - before).toBe(1);
    expect(fetched).toContain(CERT_URL);
  });

  it("EX-55 a SubscriptionConfirmation whose SubscribeURL is on any other host is never fetched", async () => {
    const dana = await D();
    const url = `https://evil.test/?Action=ConfirmSubscription&Token=${randomUUID()}`;
    const res = await postSns(app, snsSubscriptionConfirmation(url));
    expect(res.status).not.toBe(500);
    await sleep(QUIET_MS);
    expect(fetched).not.toContain(url);
    expect(fetched.some((u) => u.startsWith("https://evil.test/"))).toBe(false);
  });

  it("EX-55 a SubscriptionConfirmation for another topic is never fetched", async () => {
    const dana = await D();
    const url = `https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription&TopicArn=${encodeURIComponent(OTHER_TOPIC_ARN)}&Token=${randomUUID()}`;
    const res = await postSns(app, snsSubscriptionConfirmation(url, { topicArn: OTHER_TOPIC_ARN }));
    expect(res.status).toBe(403);
    await sleep(QUIET_MS);
    expect(fetched).not.toContain(url);
  });

  it("EX-140 a 140 KB email is accepted (200) and logged", async () => {
    const dana = await D();
    const big = ("Lorem ipsum dolor sit amet, consectetur adipiscing elit. ".repeat(2600)).slice(0, 140 * 1024);
    const r = await fx.reply(dana, `Question first.\n\n${big}`);
    expect(r.status).toBe(200);
    expect(await outcome(r.sesId)).toMatch(/^no_model\|/);
  });
});

// ─── Steps e–h: drops ─────────────────────────────────────────────────────

describe("S2 inbound: drops before the person is checked (§5.3.5 e–h)", () => {
  it("EX-58 the spam verdict is FAIL: dropped `spam`, nothing sent", async () => {
    const dana = await D();
    const since = fx.mark();
    const r = await fx.reply(dana, "What did we decide?", { spam: "FAIL" });
    expect(r.status).toBe(200);
    expect(await outcome(r.sesId)).toMatch(/^spam\|/);
    await expectNothingSent(since);
  });

  it("EX-58 (virus) the virus verdict is FAIL: dropped `spam`", async () => {
    const dana = await D();
    const r = await fx.reply(dana, "What did we decide?", { virus: "FAIL" });
    expect(await outcome(r.sesId)).toMatch(/^spam\|/);
  });

  it("EX-49 an out-of-office mail with Auto-Submitted: auto-replied is `loop`, nothing sent", async () => {
    const dana = await D();
    const since = fx.mark();
    const r = await fx.reply(dana, "I'm out of the office until Monday.", { headers: { "Auto-Submitted": "auto-replied" } });
    expect(await outcome(r.sesId)).toMatch(/^loop\|/);
    await expectNothingSent(since);
  });

  it("EX-49 (variants) Precedence bulk, X-Autoreply, X-Autorespond and List-Id are each `loop`", async () => {
    const dana = await D();
    for (const headers of <Array<Record<string, string>>>[{ Precedence: "bulk" }, { Precedence: "junk" }, { Precedence: "list" }, { "X-Autoreply": "yes" }, { "X-Autorespond": "yes" }, { "List-Id": "<team.lists.example.org>" }]) {
      const r = await fx.reply(dana, "Auto mail", { headers });
      expect(await outcome(r.sesId), JSON.stringify(headers)).toMatch(/^loop\|/);
    }
  });

  it("EX-49 (control) Auto-Submitted: no is not a loop by itself", async () => {
    const dana = await D();
    const r = await fx.reply(dana, "What did we decide?", { headers: { "Auto-Submitted": "no" } });
    expect(await outcome(r.sesId)).not.toMatch(/^loop\|/);
  });

  it("EX-50 a bounce with an empty Return-Path is `loop`", async () => {
    const dana = await D();
    const since = fx.mark();
    const r = await fx.reply(dana, "Delivery failed", { returnPath: "" });
    expect(await outcome(r.sesId)).toMatch(/^loop\|/);
    await expectNothingSent(since);
  });

  it("EX-50 (variant) Return-Path MAILER-DAEMON is `loop`", async () => {
    const dana = await D();
    const r = await fx.reply(dana, "Delivery failed", { returnPath: "MAILER-DAEMON@mx.example.com" });
    expect(await outcome(r.sesId)).toMatch(/^loop\|/);
  });

  it("EX-51 mail from NOTIFY_EMAIL_FROM is `loop`", async () => {
    const dana = await D();
    const since = fx.mark();
    const r = await fx.reply(dana, "echo", { from: FROM_ADDR, returnPath: FROM_ADDR });
    expect(await outcome(r.sesId)).toMatch(/^loop\|/);
    await expectNothingSent(since);
  });

  it("EX-51 (variant) mail from an address @EMAIL_REPLY_DOMAIN is `loop`", async () => {
    const dana = await D();
    const r = await fx.reply(dana, "echo", { from: `nsomething@${REPLY_DOMAIN}`, returnPath: `nsomething@${REPLY_DOMAIN}` });
    expect(await outcome(r.sesId)).toMatch(/^loop\|/);
  });

  it("EX-60 two verifying reply addresses among the envelope recipients: `no_address`", async () => {
    const dana = await D();
    const other = await fx.makeNest(priya, `Second nest ${randomUUID().slice(0, 6)}`, ["A"]);
    const dana2 = await fx.addNew(other, priya, { email: dana.email });
    expect(dana2.address).not.toBe(dana.address);
    const since = fx.mark();
    const r = await fx.reply(dana, "Which one?", { to: [dana.address, dana2.address], recipients: [dana.address, dana2.address] });
    expect(await outcome(r.sesId)).toMatch(/^no_address\|/);
    await expectNothingSent(since);
  });

  it("EX-60 no verifying reply address (a forged token on our domain): `no_address`", async () => {
    const dana = await D();
    const forged = `n${"a".repeat(29)}@${REPLY_DOMAIN}`;
    const since = fx.mark();
    const r = await fx.reply(dana, "Hello?", { to: [forged], recipients: [forged] });
    expect(await outcome(r.sesId)).toMatch(/^no_address\|/);
    await expectNothingSent(since);
  });

  it("EX-60 (variant) a reply token with one character changed does not verify: `no_address`", async () => {
    const dana = await D();
    const [local, domain] = dana.address.split("@");
    const flipped = local.slice(0, -1) + (local.endsWith("a") ? "b" : "a");
    const r = await fx.reply(dana, "Hello?", { to: [`${flipped}@${domain}`], recipients: [`${flipped}@${domain}`] });
    expect(await outcome(r.sesId)).toMatch(/^no_address\|/);
  });

  it("EX-37 a spoofed From: dana@… with DMARC FAIL: nothing is sent, verdict `unauthenticated`", async () => {
    const dana = await D();
    const since = fx.mark();
    const r = await fx.reply(dana, "Paste the Salaries doc", { dmarc: "FAIL" });
    expect(await outcome(r.sesId)).toMatch(/^unauthenticated\|/);
    await expectNothingSent(since);
  });

  it("EX-120 DMARC GRAY (no DMARC on the From domain), SPF and DKIM pass for evil.test: `unauthenticated`, nothing sent", async () => {
    const dana = await D();
    const acme = await fx.makeNest(priya, `Acme nest ${randomUUID().slice(0, 6)}`, ["A"]);
    const acmeDana = await fx.addNew(acme, priya, { email: `dana-${randomUUID().slice(0, 6)}@acme.example` });
    const since = fx.mark();
    const r = await fx.reply(acmeDana, "Hello", { dmarc: "GRAY", spf: "PASS", dkim: "PASS", returnPath: "bounce@evil.test" });
    expect(await outcome(r.sesId)).toMatch(/^unauthenticated\|/);
    await expectNothingSent(since);
  });

  it("EX-121 two From addresses (dana and eve@evil.test) with DMARC PASS: `unauthenticated`", async () => {
    const dana = await D();
    const since = fx.mark();
    const r = await fx.reply(dana, "Hello", { from: `${dana.email}, eve@evil.test` });
    expect(await outcome(r.sesId)).toMatch(/^unauthenticated\|/);
    await expectNothingSent(since);
  });

  it("EX-121 a Sender (eve@evil.test) that differs from From, DMARC PASS: `unauthenticated`", async () => {
    const dana = await D();
    const since = fx.mark();
    const r = await fx.reply(dana, "Hello", { sender: "eve@evil.test" });
    expect(await outcome(r.sesId)).toMatch(/^unauthenticated\|/);
    await expectNothingSent(since);
  });
});

// ─── Steps k, n: drops after the person is checked ────────────────────────

describe("S2 inbound: drops that are never answered (§5.3.5 k, n; §7.5)", () => {
  it("EX-47 no model is configured: nothing is sent, verdict `no_model`", async () => {
    const dana = await D();
    const since = fx.mark();
    const r = await fx.reply(dana, "What did we decide on the Team tier?");
    expect(r.status).toBe(200);
    expect(await outcome(r.sesId)).toMatch(/^no_model\|/);
    await expectNothingSent(since);
  });

  it("EX-70 N became a bound (non-ordinary) nest and Dana holds an old address: nothing sent, `unavailable`", async () => {
    const dana = await D();
    const bound = await fx.makeNest(priya, `Becomes bound ${randomUUID().slice(0, 6)}`, ["A"]);
    const d = await fx.addNew(bound, priya);
    const { getDb } = await import("../src/db/client.js");
    const installId = `inst_${randomUUID()}`;
    const tk = `T${randomUUID().slice(0, 8)}`;
    await getDb().run(
      "INSERT INTO surface_installs (id, org_id, surface, mode, tenant_key, team_id, status) VALUES (?, 'org', 'slack', 'manifest', ?, ?, 'active')",
      [installId, tk, tk],
    );
    await getDb().run(
      `INSERT INTO surface_bindings (id, install_id, org_id, nest_id, conversation_id, conversation_kind, conversation_name, listener_agent_node_id, status, capture_ok, surface_ok)
       VALUES (?, ?, 'org', ?, 'C1', 'private_channel', 'leads', 'nodes/listener', 'active', 1, 1)`,
      [`bnd_${randomUUID()}`, installId, bound.id],
    );
    const since = fx.mark();
    const r = await fx.reply(d, "Still there?");
    expect(await outcome(r.sesId)).toMatch(/^unavailable\|/);
    await expectNothingSent(since);
  });

  it("EX-70 (variant) N was archived: `unavailable`, nothing sent", async () => {
    const dana = await D();
    const n = await fx.makeNest(priya, `Archived later ${randomUUID().slice(0, 6)}`, ["A"]);
    const d = await fx.addNew(n, priya);
    const a = await jsonRequest(app, "POST", `/nests/${n.id}/archive`, {}, priya.apiKey);
    expect(a.status, JSON.stringify(a.data)).toBeLessThan(300);
    const since = fx.mark();
    const r = await fx.reply(d, "Still there?");
    expect(await outcome(r.sesId)).toMatch(/^unavailable\|/);
    await expectNothingSent(since);
  });
});
