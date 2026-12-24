/**
 * PO-1811 EX-3: email reaches the right people, through the real nodemailer.
 *
 * Given SMTP set to a mail sink that listens on 127.0.0.1 (the e2e launcher's
 * own sink, tests/e2e-server/smtp-sink.mjs, which records and delivers
 * nothing), when an admin invites a person by email and an author asks the
 * reviewers to review a draft, each recipient gets exactly one email with a
 * working link. A review request is a "needs you" email: the email gate sends
 * it when its 15-minute window closes (Email a nest, PO-1936), one per person. Nothing is mocked between the app and the SMTP socket, so the
 * address parsing, the envelope, the header encoding and the transport options
 * are nodemailer's own: the parts the upgrade changes.
 *
 * Stored state is read back through REST: the invited person signs in with
 * the emailed password, and the message log (GET /admin/messages) holds one
 * sent row per message.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import net from "node:net";
import type { AddressInfo } from "node:net";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";
import { startSmtpSink } from "../tests/e2e-server/smtp-sink.mjs";
import { readMessage } from "../tests/src/lib/mail_sink_api.js";

const ADMIN = "po1811-mail-admin@example.com";
const FROM = "nest@po1811-mail.test";
const ENV_KEYS = ["SMTP_URL", "NOTIFY_EMAIL_FROM", "NOTIFY_EMAIL_TO", "NOTIFY_DEBOUNCE_MS", "EMAIL_PROVIDER", "PUBLIC_BASE_URL"] as const;

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let adminKey: string;
let sink: Awaited<ReturnType<typeof startSmtpSink>>;
let sinkUrl: string;
const saved: Record<string, string | undefined> = {};

const settle = (ms = 400) => new Promise((r) => setTimeout(r, ms));
const addressedTo = (email: string) => sink.messages.filter((m) => m.to.some((a) => a.toLowerCase() === email.toLowerCase()));

/** Run `submit` on a weekday mid-morning (outside quiet hours), then close the "needs you" window. */
async function throughTheGate(submit: () => Promise<void>) {
  const at = new Date(Date.now() + 24 * 3_600_000);
  at.setUTCHours(15, 0, 0, 0); // 10:00 or 11:00 in New York, the default zone
  while ([0, 6].includes(at.getUTCDay())) at.setUTCDate(at.getUTCDate() + 1);
  vi.useFakeTimers({ toFake: ["Date"], now: at });
  try {
    await submit();
    await settle();
    expect(sink.messages.map((m) => m.to), "nothing is mailed at the event").toEqual([]);
    vi.setSystemTime(new Date(at.getTime() + 16 * 60_000));
    const { emailGateTick } = await import("../src/notify/email-gate.js");
    await emailGateTick();
  } finally {
    vi.useRealTimers();
  }
}

/** The message log's email rows matching `q` (subject or recipient). */
async function loggedEmails(q: string) {
  const { status, data } = await jsonRequest(app, "GET", `/admin/messages?channel=email&q=${encodeURIComponent(q)}&limit=50`, undefined, adminKey);
  expect(status, JSON.stringify(data).slice(0, 200)).toBe(200);
  return (data.messages ?? data.items ?? []) as Array<{ status: string; recipients: string[] | string; subject: string | null; error?: string | null }>;
}

const recipientsOf = (row: { recipients: string[] | string }) =>
  (Array.isArray(row.recipients) ? row.recipients : String(row.recipients).split(/[,\s]+/)).filter(Boolean).map((r) => r.toLowerCase());

beforeAll(async () => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  sink = await startSmtpSink(0);
  sinkUrl = `smtp://127.0.0.1:${(sink.address() as AddressInfo).port}`;
  process.env.SMTP_URL = sinkUrl;
  process.env.NOTIFY_EMAIL_FROM = FROM;
  process.env.PUBLIC_BASE_URL = "http://localhost"; // the gate sends nothing without it
  delete process.env.NOTIFY_EMAIL_TO;
  delete process.env.EMAIL_PROVIDER;
  process.env.NOTIFY_DEBOUNCE_MS = "10";
  env = setupTestEnv();
  app = await createTestApp("key", { ownerEmail: ADMIN, superAdmins: [ADMIN] });
  adminKey = (await registerUser(app, ADMIN, "Mail Admin")).apiKey;
});

afterAll(async () => {
  await new Promise<void>((r) => sink.close(() => r()));
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  await env?.cleanup();
});

describe("PO-1811 email delivery over real SMTP", () => {
  it("EX-3 an admin invite sends one email to the invitee with a working sign-in link", async () => {
    // Given SMTP pointed at the sink. When the admin invites a person by email.
    const invitee = "po1811-invitee@example.com";
    sink.clearMessages();
    const res = await jsonRequest(app, "POST", "/auth/invite", { email: invitee }, adminKey);
    expect(res.status, JSON.stringify(res.data)).toBe(201);
    expect(res.data.emailed).toBe(true);
    await vi.waitFor(() => expect(addressedTo(invitee).length).toBeGreaterThan(0), { timeout: 15_000 });
    await settle();

    // Then exactly one email went out, to the invitee alone.
    expect(sink.messages.map((m) => m.to), "every envelope since the invite").toEqual([[invitee]]);
    const mail = readMessage(sink.messages[0]);
    expect(mail.envelopeFrom).toBe(FROM);
    expect(mail.to).toContain(invitee);
    expect(mail.subject).toMatch(/invited/i);
    // With the password and a sign-in link to this server that names them.
    const password = res.data.temporary_password as string;
    expect(mail.text).toContain(password);
    const link = mail.links.find((l) => l.includes("invite="));
    expect(link, `links in the email: ${mail.links.join(", ")}`).toBeTruthy();
    const url = new URL(link!);
    expect(url.origin).toBe("http://localhost");
    expect(url.pathname).toBe("/");
    expect(url.searchParams.get("invite")).toBe(invitee);
    expect(mail.html).toContain(`href="${link!.replace(/&/g, "&amp;")}"`);

    // And the link works: the person signs in with the emailed password.
    const login = await app.request("/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: url.searchParams.get("invite"), password }),
    });
    expect(login.status, await login.clone().text()).toBe(200);
    // And the message log holds one sent email to them.
    const rows = (await loggedEmails(invitee)).filter((r) => recipientsOf(r).includes(invitee));
    expect(rows.map((r) => r.status)).toEqual(["sent"]);
  });

  it("EX-3 a review request sends each reviewer one message of their own, when their needs-you window closes", async () => {
    // Given a nest whose two reviewers already have accounts.
    await resetAuthRateLimit();
    const r1 = "po1811-reviewer-one@example.com";
    const r2 = "po1811-reviewer-two@example.com";
    await registerUser(app, r1);
    await registerUser(app, r2);
    const nest = await jsonRequest(app, "POST", "/nests", { name: "PO-1811 review mail" }, adminKey);
    const nestId = nest.data.nest.id as string;
    const stewards = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/stewards`,
      { scope: "nest", users: [{ email: r1, role: "reviewer" }, { email: r2, role: "reviewer" }] },
      adminKey,
    );
    expect(stewards.status, JSON.stringify(stewards.data)).toBe(201);
    const doc = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Release plan", content: "# Release plan\n\nDraft.\n" }, adminKey);
    expect(doc.status).toBeLessThan(300);
    await settle(800);
    sink.clearMessages();

    // When the author asks for review.
    await throughTheGate(async () => {
      const submit = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${encodeURIComponent(doc.data.node.id)}/submit-review`, { note: "ready" }, adminKey);
      expect(submit.status, JSON.stringify(submit.data)).toBeLessThan(300);
    });
    await vi.waitFor(() => expect([r1, r2].map((r) => addressedTo(r).length)).toEqual([1, 1]), { timeout: 15_000 });
    await settle();

    // Then each reviewer got exactly one message, addressed to them alone.
    expect(sink.messages.map((m) => m.to.map((a) => a.toLowerCase())).sort()).toEqual([[r1], [r2]]);
    for (const [reviewer, other] of [[r1, r2], [r2, r1]]) {
      const raw = addressedTo(reviewer)[0];
      const mail = readMessage(raw);
      expect(mail.subject).toBe('Mail Admin needs you: review "Release plan"');
      expect(mail.to).toContain(reviewer);
      // No reviewer sees another's address.
      expect(mail.headers.bcc).toBeUndefined();
      expect(mail.headers.cc).toBeUndefined();
      expect(raw.data.toLowerCase()).not.toContain(other);
      expect(`${mail.text}${mail.html}`.toLowerCase()).not.toContain(other);
      // And its link opens the document in the nest.
      const link = mail.links.find((l) => decodeURIComponent(l).includes(doc.data.node.id));
      expect(link, `links in the email: ${mail.links.join(", ")}`).toBeTruthy();
      expect(new URL(link!).origin).toBe("http://localhost");
      expect(link).toContain(nestId);
      // And the message log holds it once, as sent, to that reviewer, without the nest's words (PO-1933 EX-68).
      const rows = (await loggedEmails(reviewer)).filter((r) => recipientsOf(r).includes(reviewer));
      expect(rows.map((r) => [r.status, recipientsOf(r), r.subject ?? null]), JSON.stringify(rows)).toEqual([["sent", [reviewer], null]]);
    }
  });

  it("EX-3 the transport built from SMTP_URL carries the timeout and pool settings, and a non-ASCII subject decodes intact", async () => {
    const nodemailer = ((await import("nodemailer")) as any).default;
    const built = vi.spyOn(nodemailer, "createTransport");
    try {
      // Given SMTP_URL changed at runtime (the transport is rebuilt from it).
      process.env.SMTP_URL = `${sinkUrl}?name=po1811-client`;
      sink.clearMessages();
      // When two invites go out back to back.
      const a = "po1811-pool-a@example.com";
      const b = "po1811-pool-b@example.com";
      expect((await jsonRequest(app, "POST", "/auth/invite", { email: a }, adminKey)).status).toBe(201);
      expect((await jsonRequest(app, "POST", "/auth/invite", { email: b }, adminKey)).status).toBe(201);
      await vi.waitFor(() => expect(addressedTo(b).length).toBe(1), { timeout: 15_000 });

      // Then the transport nodemailer built carries the pool and timeout settings, as numbers.
      const transport = built.mock.results.map((r) => r.value).find((t: any) => t?.transporter?.options?.host === "127.0.0.1");
      expect(transport, "nodemailer built a transport for the SMTP_URL").toBeTruthy();
      expect(transport.transporter.options).toMatchObject({
        host: "127.0.0.1",
        port: (sink.address() as AddressInfo).port,
        secure: false,
        pool: true,
        maxConnections: 1,
        rateDelta: 1000,
        rateLimit: 8,
        connectionTimeout: 5000,
        greetingTimeout: 5000,
        socketTimeout: 10000,
      });
      // And the pool is real: both messages rode one SMTP connection.
      const [ma, mb] = [addressedTo(a)[0], addressedTo(b)[0]];
      expect(ma.connection).toBe(mb.connection);

      // When a review request carries a non-ASCII document title.
      await resetAuthRateLimit();
      const reviewer = "po1811-reviewer-intl@example.com";
      await registerUser(app, reviewer);
      const nest = await jsonRequest(app, "POST", "/nests", { name: "PO-1811 intl" }, adminKey);
      const nestId = nest.data.nest.id as string;
      await jsonRequest(app, "POST", `/nests/${nestId}/stewards`, { scope: "nest", users: [{ email: reviewer, role: "reviewer" }] }, adminKey);
      const title = "Überprüfung — 日本語 ✓ 🚀 «plan»";
      const doc = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title, content: `# ${title}\n\nText.\n` }, adminKey);
      await settle(800);
      sink.clearMessages();
      await throughTheGate(async () => {
        await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${encodeURIComponent(doc.data.node.id)}/submit-review`, {}, adminKey);
      });
      await vi.waitFor(() => expect(addressedTo(reviewer).length).toBeGreaterThan(0), { timeout: 15_000 });
      const raw = addressedTo(reviewer)[0];
      const subjectLine = /^Subject:.*(?:\r\n[ \t].*)*/im.exec(raw.data)?.[0] ?? "";
      // Then the header travels as 7-bit text and decodes to the exact title.
      expect(/^[\x20-\x7e\r\n\t]*$/.test(subjectLine), `raw header: ${subjectLine}`).toBe(true);
      expect(readMessage(raw).subject).toBe(`Mail Admin needs you: review "${title}"`);
    } finally {
      built.mockRestore();
      process.env.SMTP_URL = sinkUrl;
    }

    // And the connection timeout is live: a mail server that never greets
    // fails the send within the 5 s greeting timeout (nodemailer's default is 30 s).
    const silent = net.createServer(() => {});
    await new Promise<void>((r) => silent.listen(0, "127.0.0.1", () => r()));
    try {
      process.env.SMTP_URL = `smtp://127.0.0.1:${(silent.address() as AddressInfo).port}`;
      const c = "po1811-timeout@example.com";
      const started = Date.now();
      expect((await jsonRequest(app, "POST", "/auth/invite", { email: c }, adminKey)).status).toBe(201);
      await vi.waitFor(
        async () => {
          const rows = (await loggedEmails(c)).filter((r) => recipientsOf(r).includes(c));
          expect(rows.map((r) => r.status)).toEqual(["failed"]);
        },
        { timeout: 20_000, interval: 500 },
      );
      expect(Date.now() - started, "the send gave up within the greeting timeout").toBeLessThan(15_000);
    } finally {
      process.env.SMTP_URL = sinkUrl;
      silent.close();
    }
  }, 90_000);
});
