/**
 * Shared helpers for the "Email a nest" rollup-2 suites (email-nest-r2-*.test.ts):
 * S2 (email ↔ nest, replies to Hootie) and S4 (no email flood).
 *
 * Public surfaces only:
 * - inbound mail goes through `POST /email/inbound/sns` (prd.md §5.3.5) as a
 *   signed SNS Notification wrapping an SES receipt notification whose
 *   `content` is fixture MIME (base64). The SNS signing certificate and any
 *   `SubscribeURL` are served by a stub of the global `fetch`; AWS is never
 *   called;
 * - outbound mail is captured from the nodemailer transport stub each suite
 *   installs (as rollup 1 does);
 * - DB rows are the ones prd.md §8 and prd-s4.md §8 name;
 * - time is the JS clock (`Date`), faked with vitest (`toFake: ["Date"]`) for
 *   the S4 gate; timers stay real;
 * - the S4 loop is `startEmailGateLoop` (prd-s4.md §9). When the module also
 *   exports a one-tick function (`emailGateTick`, like review-sla's
 *   `reviewSlaTick`), it is called directly; otherwise the loop runs on a
 *   25 ms interval and a "tick" is a short real wait.
 */
import { expect, vi } from "vitest";
import { createSign, randomUUID, randomBytes } from "crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { defaultEnv, header, mailsTo, model, type Mail } from "./email-nest-r1-helpers.js";

export * from "./email-nest-r1-helpers.js";

// ─── Env ──────────────────────────────────────────────────────────────────

export const REPLY_DOMAIN = "reply.nest.example.com";
export const TOPIC_ARN = "arn:aws:sns:us-east-1:123456789012:nest-inbound";
export const OTHER_TOPIC_ARN = "arn:aws:sns:us-east-1:123456789012:someone-else";
export const REPLY_SECRET = "test-reply-secret-0123456789abcdef0123";
export const CERT_URL = "https://sns.us-east-1.amazonaws.com/SimpleNotificationService-01d088a6f77103d0fe307c0069e40ed6.pem";
export const MARKER = "— Reply above this line —";
export const READ_ONLY_LINE = "Hootie can't change anything by email. To make changes, open the nest:";
export const WRITTEN_BY = "Written by Hootie from the nest's documents. Check the sources.";

/** §10 defaults plus "S2 rows also assume EMAIL_NEST_REPLIES is configured". */
export function r2Env() {
  defaultEnv();
  process.env.EMAIL_NEST_REPLIES = "true";
  process.env.EMAIL_REPLY_DOMAIN = REPLY_DOMAIN;
  process.env.EMAIL_INBOUND_TOPIC_ARN = TOPIC_ARN;
  process.env.EMAIL_REPLY_SECRET = REPLY_SECRET;
}
export const R2_ENV_KEYS = [
  "EMAIL_NEST_REPLIES",
  "EMAIL_REPLY_DOMAIN",
  "EMAIL_INBOUND_TOPIC_ARN",
  "EMAIL_REPLY_SECRET",
  "EMAIL_ASK_PER_PERSON_DAY",
  "EMAIL_ASK_PER_NEST_DAY",
  "EMAIL_ASK_PER_SERVER_DAY",
  "EMAIL_REFUSALS_PER_SERVER_HOUR",
];
export function clearR2Env() {
  for (const k of R2_ENV_KEYS) delete process.env[k];
}

// ─── Clock-independent waiting (the S4 suites freeze Date) ────────────────

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Poll until `fn` returns truthy, or fail after `ms` of REAL time (works with a frozen Date). */
export async function waitFor<T>(fn: () => T | Promise<T>, ms = 8000, label = "condition"): Promise<NonNullable<T>> {
  const start = performance.now();
  for (;;) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (performance.now() - start > ms) throw new Error(`timed out waiting for ${label}`);
    await sleep(40);
  }
}

// ─── The SNS signing certificate (test-only key pair) ─────────────────────

/** Test-only RSA key + self-signed certificate, used to sign fixture SNS messages. Not a secret. */
export const TEST_SNS_KEY = `-----BEGIN PRIVATE KEY-----
MIIEvwIBADANBgkqhkiG9w0BAQEFAASCBKkwggSlAgEAAoIBAQDA7ubd2cuZrJdk
1YCj4ru6vHtHu3Vpsqbpt/k+i7Ygtf3s4Cff+/jiqyFcB2ANnJ/wNzhmyqna2oAx
f5C5VgSaMYgXDKXZ68byXhT0kYLh7RMSoWCqJBPCeJJrSgluNmph/m8FejP04MVz
aX2GfDR8khg60knL1d6YtaI0ON6mQDjLP/sXalcJgMtdtfaZe21AVJ8VmS3bdqnP
FgxNT33dU0WrLIP7sE7Sgtw2BChB23e9HPfgjEeN+XJBaRW/ffhsvFQq9fCrcCmR
ePSKmBX7Yuv52LP1VFsHGD3LDyG/KdZIkaDCM0R5cmD7Aeue8uYUznA1F32EVzJM
mbTUFjJ5AgMBAAECggEAAhGdvqPC++Ueo3lpnXhFMJGsVb7UGbvNb+Sl4s6PN6cT
77oQm2WBi/avTyQSGttC2MnSzEFglGTy6nT2eZJLTtb4oVykm6NcWQV6vouf5mnL
IlBCL9jesF9oHIfo9XpWZjIbASlIDNhrLZtkOfCzhGFxqpHOMkYbErKh6GLyukAh
x5fi9OTqzk3eidBslWxZeDe/Oi0bmv43VQcguG72yK44aMI6K+/2SHyXr4iF3PlO
mjc0bnIi+GZkmGQ8NXNUz6bKvpRvi70pEjDbWExGTnaezO2W4A9/sBWmfvRcy2of
xA5MeGvwS7koTKTf+2fKGr5xU6gLqu+1LuDbeKjfXQKBgQDfvWiliGbfbBCddGQU
Z8rA23NQnmkzpXPd0ZGWZf1fsvq7HojZ+mvR96zP484q37sc0aoh5D9UytHKqlZH
bzNbAUCKN9BxwR4IAGjA+YXbYcQiL4dJ7H3rkIdu+I0H/YHTjaySoHJ7DOvSmP+v
ccd00N9DwpJneGXq5VlIUaotHQKBgQDcwF7UUWeSfcXX364VnRZBonTFKKdEwt8R
2ALGwIxqP3kFUgf1WgNKsYkH0BX4d3dMy6TfCanHrCnu4tCm50WxXuDTAzNK8Pwj
cTb8DFZnI1iRTwxc9PBkI9dbwvyXVU/J1hn1MHLXkm2YMyKE7lKwusO1BHY27gaL
xCEPJ90IDQKBgQCkmL4kkP1FPkXW3+pETLsPOCJUW8V/FifwNp1JLIzC23OzNtps
qdqqI/ABHFDun5sSr3fe6QBiS7ccxkUk1jzMpVYqmLcDCJQkRNDLroV4CCt3DsoT
aySTqMbJr5ZpG2loDeC4Gcs+lRnj22S2WBjo6kRln/1+m0c3EDSnjFSKTQKBgQCr
Ellq6Hr/R4DevnVGQqpQyvj7IXofC3Wbem8MX4NxgybiPKP2O395jwPGjje4ibxm
QxrNzctI9d65RgS0k12rCv/oBv7lAMQlI0OdKGJ9IyMr2LqX/ymcMTpf3kepb2+Z
1tXe8WDONqe/30DNC3QBiXrI+WAzSVrBTYjhGd9ssQKBgQCxvr7uCqPfD16VUcTD
edOiLaDiGrAaK0MbBg4ifF1T9gBh5gck+2uzTQ0MC3dqfKxnHCDH5samGVzNlmmG
jF9vYjFpwCU5OIOgzIOIjqR4DSWzCYajdbygrvJgyXmEzqOk+3vhMyOO5fS5w+Op
M6d4icHhPLE73OyQGOasWwEY4g==
-----END PRIVATE KEY-----
`;
export const TEST_SNS_CERT = `-----BEGIN CERTIFICATE-----
MIIDLzCCAhegAwIBAgIUOo6qpjXUualvqUEw7ATxIxp79kIwDQYJKoZIhvcNAQEL
BQAwJjEkMCIGA1UEAwwbc25zLnVzLWVhc3QtMS5hbWF6b25hd3MuY29tMCAXDTI2
MTIxOTE0NTgwNloYDzIxMjYxMTI1MTQ1ODA2WjAmMSQwIgYDVQQDDBtzbnMudXMt
ZWFzdC0xLmFtYXpvbmF3cy5jb20wggEiMA0GCSqGSIb3DQEBAQUAA4IBDwAwggEK
AoIBAQDA7ubd2cuZrJdk1YCj4ru6vHtHu3Vpsqbpt/k+i7Ygtf3s4Cff+/jiqyFc
B2ANnJ/wNzhmyqna2oAxf5C5VgSaMYgXDKXZ68byXhT0kYLh7RMSoWCqJBPCeJJr
SgluNmph/m8FejP04MVzaX2GfDR8khg60knL1d6YtaI0ON6mQDjLP/sXalcJgMtd
tfaZe21AVJ8VmS3bdqnPFgxNT33dU0WrLIP7sE7Sgtw2BChB23e9HPfgjEeN+XJB
aRW/ffhsvFQq9fCrcCmRePSKmBX7Yuv52LP1VFsHGD3LDyG/KdZIkaDCM0R5cmD7
Aeue8uYUznA1F32EVzJMmbTUFjJ5AgMBAAGjUzBRMB0GA1UdDgQWBBQ+az7dhbB3
RExGKwgVc75wHV2K6DAfBgNVHSMEGDAWgBQ+az7dhbB3RExGKwgVc75wHV2K6DAP
BgNVHRMBAf8EBTADAQH/MA0GCSqGSIb3DQEBCwUAA4IBAQC5gggUyk80spA8D8+7
POn7WwFXwLGBqUy4wY5ZK4b8XLXam7l19BEErzxERMadxq8u1+UqiJn//mwHYx19
YyjDzFmQ/O2kWaOnrZ7MfEiDlzoZwQBu3RCrNsAVe7orY5KDLDupOlH/rTqZnIH8
8o8SKMbhZbxd4brFwE4iuwEjo+dX+DRZLGgO3DPullwRGPoa1tfBOZWLLLne95/n
7LczHRPRZ1Oh7/ZyPyjjcNh2zDZlRCWVmsRh7Jhx57xHcjwT+CcC+Cv18cq7X9ZN
IoezIgiiB2OiIZiMijTlj0uuKNHaWF6lumq7WNRmySAKVnrI2WwzJgjebDCj4tJv
JjVD
-----END CERTIFICATE-----
`;

// ─── The fetch stub (SNS cert and SubscribeURL; never AWS) ────────────────

/** Every URL the server fetched through the global `fetch` while the stub was installed. */
export const fetched: string[] = [];
let realFetch: typeof fetch | null = null;
/** Serve the SNS signing cert and confirm subscriptions locally; record every fetch. Install BEFORE createTestApp. */
export function installAwsFetchStub() {
  if (realFetch) return;
  realFetch = globalThis.fetch;
  const passthrough = realFetch;
  vi.stubGlobal("fetch", async (input: any, init?: any) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : String(input?.url ?? input);
    if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(url)) return passthrough(input, init);
    fetched.push(url);
    if (/\.pem(\?.*)?$/.test(url)) return new Response(TEST_SNS_CERT, { status: 200, headers: { "content-type": "application/x-x509-ca-cert" } });
    return new Response("<ConfirmSubscriptionResponse><ConfirmSubscriptionResult><SubscriptionArn>arn:ok</SubscriptionArn></ConfirmSubscriptionResult></ConfirmSubscriptionResponse>", {
      status: 200,
      headers: { "content-type": "text/xml" },
    });
  });
}
export function uninstallAwsFetchStub() {
  vi.unstubAllGlobals();
  realFetch = null;
}

// ─── SNS envelope ─────────────────────────────────────────────────────────

const NOTIFICATION_KEYS = ["Message", "MessageId", "Subject", "Timestamp", "TopicArn", "Type"];
const SUBSCRIBE_KEYS = ["Message", "MessageId", "SubscribeURL", "Timestamp", "Token", "TopicArn", "Type"];
/** SNS SignatureVersion 1: SHA1withRSA over "Key\nValue\n" for the type's keys, in order (AWS docs). */
export function signSns(msg: Record<string, string>): string {
  const keys = msg.Type === "Notification" ? NOTIFICATION_KEYS : SUBSCRIBE_KEYS;
  const canonical = keys.filter((k) => msg[k] !== undefined).map((k) => `${k}\n${msg[k]}\n`).join("");
  const s = createSign("RSA-SHA1");
  s.update(canonical, "utf8");
  return s.sign(TEST_SNS_KEY, "base64");
}

export type SnsOpts = { timestamp?: Date; topicArn?: string; certUrl?: string; badSignature?: boolean };
export function snsNotification(message: string, o: SnsOpts = {}): Record<string, string> {
  const msg: Record<string, string> = {
    Type: "Notification",
    MessageId: randomUUID(),
    TopicArn: o.topicArn ?? TOPIC_ARN,
    Subject: "Amazon SES Email Receipt Notification",
    Message: message,
    Timestamp: (o.timestamp ?? new Date()).toISOString(),
    SignatureVersion: "1",
    SigningCertURL: o.certUrl ?? CERT_URL,
    UnsubscribeURL: `https://sns.us-east-1.amazonaws.com/?Action=Unsubscribe&SubscriptionArn=${o.topicArn ?? TOPIC_ARN}:sub`,
  };
  msg.Signature = signSns(msg);
  if (o.badSignature) msg.Signature = randomBytes(256).toString("base64");
  return msg;
}
export function snsSubscriptionConfirmation(subscribeUrl: string, o: SnsOpts = {}): Record<string, string> {
  const msg: Record<string, string> = {
    Type: "SubscriptionConfirmation",
    MessageId: randomUUID(),
    Token: randomBytes(32).toString("hex"),
    TopicArn: o.topicArn ?? TOPIC_ARN,
    Message: `You have chosen to subscribe to the topic ${o.topicArn ?? TOPIC_ARN}.`,
    SubscribeURL: subscribeUrl,
    Timestamp: (o.timestamp ?? new Date()).toISOString(),
    SignatureVersion: "1",
    SigningCertURL: o.certUrl ?? CERT_URL,
  };
  msg.Signature = signSns(msg);
  return msg;
}
/** POST an SNS message the way SNS does (text/plain body, x-amz-sns-message-type). */
export async function postSns(app: any, msg: Record<string, string>, rawBody?: string) {
  return app.request("/email/inbound/sns", {
    method: "POST",
    headers: {
      "Content-Type": "text/plain; charset=UTF-8",
      "x-amz-sns-message-type": msg.Type,
      "x-amz-sns-message-id": msg.MessageId,
      "x-amz-sns-topic-arn": msg.TopicArn,
    },
    body: rawBody ?? JSON.stringify(msg),
  });
}

// ─── Fixture MIME and the SES receipt notification ────────────────────────

export type Inbound = {
  /** The From header, verbatim (may hold two addresses for EX-121). */
  from: string;
  sender?: string;
  to?: string[];
  cc?: string[];
  /** Envelope recipients (receipt.recipients): the reply address(es) SES accepted. */
  recipients: string[];
  subject?: string;
  messageId?: string;
  inReplyTo?: string;
  references?: string;
  text?: string;
  html?: string;
  attachment?: { filename: string; contentType: string; content: Buffer };
  /** Extra headers, e.g. { "Auto-Submitted": "auto-replied" }. */
  headers?: Record<string, string>;
  /** Envelope MAIL FROM (mail.source and Return-Path). Defaults to the From address; "" is an empty Return-Path. */
  returnPath?: string;
  dmarc?: "PASS" | "FAIL" | "GRAY" | "PROCESSING_FAILED";
  spam?: "PASS" | "FAIL" | "GRAY";
  virus?: "PASS" | "FAIL" | "GRAY";
  spf?: "PASS" | "FAIL" | "GRAY";
  dkim?: "PASS" | "FAIL" | "GRAY";
  /** SES mail.messageId (→ nest_email_log.ses_message_id). */
  sesId?: string;
};

const addrOnly = (s: string) => (s.match(/<([^>]+)>/)?.[1] ?? s).trim();

export function buildMime(i: Inbound): { mime: string; messageId: string } {
  const messageId = i.messageId ?? `<${randomUUID()}@mail.example.org>`;
  const rp = i.returnPath === undefined ? addrOnly(i.from.split(",")[0]) : i.returnPath;
  const h: string[] = [
    `Return-Path: <${rp}>`,
    `From: ${i.from}`,
    ...(i.sender ? [`Sender: ${i.sender}`] : []),
    `To: ${(i.to ?? i.recipients).join(", ")}`,
    ...(i.cc?.length ? [`Cc: ${i.cc.join(", ")}`] : []),
    `Subject: ${i.subject ?? "Re: your nest"}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: ${messageId}`,
    ...(i.inReplyTo ? [`In-Reply-To: ${i.inReplyTo}`] : []),
    ...(i.references ? [`References: ${i.references}`] : []),
    "MIME-Version: 1.0",
    ...Object.entries(i.headers ?? {}).map(([k, v]) => `${k}: ${v}`),
  ];
  const textPart = (t: string) => ["Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: 8bit", "", t].join("\r\n");
  const htmlPart = (t: string) => ["Content-Type: text/html; charset=UTF-8", "Content-Transfer-Encoding: 8bit", "", t].join("\r\n");
  let body: string;
  const alt = i.text !== undefined && i.html !== undefined;
  const inner = alt
    ? (() => {
        const b = `alt-${randomBytes(6).toString("hex")}`;
        return { head: `Content-Type: multipart/alternative; boundary="${b}"`, body: [`--${b}`, textPart(i.text!), `--${b}`, htmlPart(i.html!), `--${b}--`, ""].join("\r\n") };
      })()
    : i.html !== undefined
      ? { head: "Content-Type: text/html; charset=UTF-8\r\nContent-Transfer-Encoding: 8bit", body: i.html }
      : { head: "Content-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: 8bit", body: i.text ?? "" };
  if (i.attachment) {
    const b = `mix-${randomBytes(6).toString("hex")}`;
    const att = [
      `Content-Type: ${i.attachment.contentType}; name="${i.attachment.filename}"`,
      `Content-Disposition: attachment; filename="${i.attachment.filename}"`,
      "Content-Transfer-Encoding: base64",
      "",
      i.attachment.content.toString("base64").replace(/(.{76})/g, "$1\r\n"),
    ].join("\r\n");
    h.push(`Content-Type: multipart/mixed; boundary="${b}"`);
    body = [`--${b}`, inner.head, "", inner.body, `--${b}`, att, `--${b}--`, ""].join("\r\n");
  } else {
    h.push(inner.head);
    body = inner.body;
  }
  return { mime: h.join("\r\n") + "\r\n\r\n" + body, messageId };
}

/** The SES "Received" notification (SNS action, BASE64 content) for one fixture mail. */
export function sesNotification(i: Inbound): { message: string; sesId: string; messageId: string } {
  const sesId = i.sesId ?? `ses-${randomBytes(10).toString("hex")}`;
  const { mime, messageId } = buildMime(i);
  const rp = i.returnPath === undefined ? addrOnly(i.from.split(",")[0]) : i.returnPath;
  const headerList: Array<{ name: string; value: string }> = [];
  for (const line of mime.split("\r\n\r\n")[0].split("\r\n")) {
    const k = line.indexOf(":");
    if (k > 0) headerList.push({ name: line.slice(0, k), value: line.slice(k + 1).trim() });
  }
  const now = new Date().toISOString();
  const verdict = (s?: string) => ({ status: s ?? "PASS" });
  const message = {
    notificationType: "Received",
    mail: {
      timestamp: now,
      source: rp,
      messageId: sesId,
      destination: i.recipients,
      headersTruncated: false,
      headers: headerList,
      commonHeaders: {
        returnPath: rp,
        from: i.from.split(",").map((s) => s.trim()),
        ...(i.sender ? { sender: i.sender } : {}),
        to: i.to ?? i.recipients,
        ...(i.cc?.length ? { cc: i.cc } : {}),
        messageId,
        subject: i.subject ?? "Re: your nest",
        date: new Date().toUTCString(),
      },
    },
    receipt: {
      timestamp: now,
      processingTimeMillis: 412,
      recipients: i.recipients,
      spamVerdict: verdict(i.spam),
      virusVerdict: verdict(i.virus),
      spfVerdict: verdict(i.spf),
      dkimVerdict: verdict(i.dkim),
      dmarcVerdict: verdict(i.dmarc),
      dmarcPolicy: "reject",
      action: { type: "SNS", topicArn: TOPIC_ARN, encoding: "BASE64" },
    },
    content: Buffer.from(mime, "utf8").toString("base64"),
  };
  return { message: JSON.stringify(message), sesId, messageId };
}

/** Send one fixture mail through the public ingest. Returns the HTTP status and the ids. */
export async function sendInbound(app: any, i: Inbound, o: SnsOpts = {}) {
  const { message, sesId, messageId } = sesNotification(i);
  const res = await postSns(app, snsNotification(message, o));
  return { status: res.status as number, sesId, messageId, body: await res.text().catch(() => "") };
}

// ─── Outcome (nest_email_log) ─────────────────────────────────────────────

export const FINAL_VERDICTS = [
  "answered",
  "failed",
  "access_lost",
  "duplicate",
  "spam",
  "loop",
  "no_address",
  "unauthenticated",
  "not_yours",
  "no_access",
  "expired",
  "unavailable",
  "off",
  "no_model",
  "capped",
  "empty",
  "refusal_suppressed",
];

async function dbLazy() {
  const { getDb } = await import("../src/db/client.js");
  return getDb();
}
export async function inRow(sesId: string): Promise<any> {
  return (await dbLazy()).get("SELECT * FROM nest_email_log WHERE ses_message_id = ?", [sesId]);
}
/** Wait until the inbound row for `sesId` carries a final verdict; returns "verdict|reason". */
export async function outcome(sesId: string, ms = 10000): Promise<string> {
  const row = await waitFor(
    async () => {
      const r = await inRow(sesId).catch(() => null);
      return r && FINAL_VERDICTS.includes(String(r.verdict)) ? r : null;
    },
    ms,
    `a final verdict on inbound ${sesId}`,
  );
  return `${row.verdict}|${row.reason ?? ""}`;
}

// ─── Reply addresses and threads ──────────────────────────────────────────

/** The `n<token>@<domain>` address from a mail's Reply-To. */
export function replyAddressOf(m: Mail): string {
  const h = header(m, "Reply-To") ?? "";
  const a = h.match(new RegExp(`(n[a-z0-9]+@${REPLY_DOMAIN.replace(/\./g, "\\.")})`, "i"))?.[1];
  expect(a, `the email carries a Reply-To on ${REPLY_DOMAIN} (got ${JSON.stringify(h)})`).toBeTruthy();
  return a!.toLowerCase();
}
export function messageIdOf(m: Mail): string {
  const id = header(m, "Message-ID");
  expect(id, "the email has a Message-ID").toBeTruthy();
  const v = String(id).trim();
  return v.startsWith("<") ? v : `<${v}>`;
}
/** Answers and refusals threaded on our mail: `Re: …` subjects. */
export const isRe = (m: Mail) => /^Re: /.test(m.subject ?? "");

/** Mail sent to `email` after `since` calls (index into sendMail.mock.calls). */
export function mailsSince(sendMail: { mock: { calls: any[][] } }, since: number, email?: string): Mail[] {
  const all = sendMail.mock.calls.slice(since).map((c) => c[0] as Mail);
  if (!email) return all;
  const e = email.toLowerCase();
  return mailsTo({ mock: { calls: all.map((m) => [m]) } }, e);
}

/** Every href in an HTML part. */
export const hrefsIn = (html: string) => [...(html ?? "").matchAll(/href\s*=\s*"([^"]*)"/gi)].map((m) => m[1].replace(/&amp;/g, "&"));

/** Opted out of one nest: rollup 1's nest_email_optouts, or prd-s4 §8's email_prefs(…,'off') (C4). */
export async function optedOut(nestId: string, userId: string): Promise<boolean> {
  const db = await dbLazy();
  const a = await db.get("SELECT 1 AS x FROM nest_email_optouts WHERE nest_id = ? AND user_id = ?", [nestId, userId]).catch(() => null);
  const b = await db.get("SELECT 1 AS x FROM email_prefs WHERE nest_id = ? AND user_id = ? AND mode = 'off'", [nestId, userId]).catch(() => null);
  return !!(a || b);
}

/** Seed `n` counted asks (prd.md §5.4: caps count hootie_asks), as rollup 1's suites do. */
export async function seedAsks(n: number, row: { surface: string; userId: string | null; nestId: string | null; at?: Date }) {
  const db = await dbLazy();
  const at = (row.at ?? new Date()).toISOString();
  for (let i = 0; i < n; i++) {
    await db.run(
      "INSERT INTO hootie_asks (id, surface, user_id, counted_user_id, nest_id, model, status, created_at) VALUES (?, ?, ?, ?, ?, NULL, 'answered', ?)",
      [randomUUID(), row.surface, row.userId, row.userId, row.nestId, at],
    );
  }
}

/** Delete the asks seeded for `userId` (TD-3: keeps a server-wide seed from leaking into later examples). */
export async function clearSeededAsks(userId: string) {
  const db = await dbLazy();
  await db.run("DELETE FROM hootie_asks WHERE user_id = ?", [userId]);
}

// ─── Time (S4) ────────────────────────────────────────────────────────────

/** Offset (ms) of `tz` from UTC at instant `t`. */
function offsetAt(t: number, tz: string): number {
  const f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const p = Object.fromEntries(f.formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return asUtc - Math.floor(t / 1000) * 1000;
}
/** The instant of a local wall-clock time "YYYY-MM-DDTHH:MM[:SS]" in `tz` (the earlier one when ambiguous). */
export function zoned(local: string, tz = "America/New_York"): Date {
  const [d, t] = local.split("T");
  const [Y, M, D] = d.split("-").map(Number);
  const [h, m, s] = (t ?? "00:00").split(":").map(Number);
  const guess = Date.UTC(Y, M - 1, D, h, m, s || 0);
  let t1 = guess - offsetAt(guess, tz);
  t1 = guess - offsetAt(t1, tz);
  return new Date(t1);
}
/** Local "YYYY-MM-DD" of `iso` days after `day`. */
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** Monday of week `k` (k = 0 is 2026-11-02, the first Monday after the 2026 US DST end). */
export const monday = (k: number) => addDays("2026-11-02", 7 * k);
/** The S4 suites start their clock here, before the migration, so email_gate_since precedes every scenario. */
export const SUITE_START = new Date("2026-10-26T12:00:00Z");

export function freezeClock(at: Date) {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(at);
}
export function setNow(at: Date) {
  vi.setSystemTime(at);
}

// ─── The gate (S4) ────────────────────────────────────────────────────────

export type Gate = { tick: () => Promise<void>; stop: () => void };
/** Load the gate on the app's (post-resetModules) module graph. Call AFTER createTestApp. */
export async function startGate(): Promise<Gate> {
  const mod: any = await import("../src/notify/email-gate.js");
  if (typeof mod.emailGateTick === "function") {
    return {
      tick: async () => {
        await mod.emailGateTick();
      },
      stop() {},
    };
  }
  expect(typeof mod.startEmailGateLoop, "src/notify/email-gate.ts exports startEmailGateLoop").toBe("function");
  const realSetInterval = globalThis.setInterval;
  const realSetTimeout = globalThis.setTimeout;
  const handles: any[] = [];
  (globalThis as any).setInterval = (fn: any, ms: any, ...a: any[]) => {
    const h = realSetInterval(fn, ms, ...a);
    handles.push(h);
    return h;
  };
  let ret: any;
  try {
    ret = mod.startEmailGateLoop(25);
  } finally {
    globalThis.setInterval = realSetInterval;
    globalThis.setTimeout = realSetTimeout;
  }
  return {
    tick: async () => {
      await sleep(200);
    },
    stop() {
      for (const h of handles) clearInterval(h);
      if (typeof ret === "function") ret();
      else if (ret && typeof ret.stop === "function") ret.stop();
    },
  };
}
/** Move the clock to `at` and let the gate run (two ticks, so a claim and its send both happen). */
export async function tickAt(g: Gate, at: Date) {
  setNow(at);
  await g.tick();
  await g.tick();
  await sleep(30);
}

/** Write an inbox row through the one chokepoint (prd-s4 §3.1), with its actor. */
export async function inbox(row: { nestId: string | null; userEmail: string; kind: string; subjectId: string; message: string }, from?: string | null) {
  const { insertNotification } = await import("../src/notify/inbox.js");
  await insertNotification(row as any, from ? ({ from } as any) : {});
}
export async function inboxRows(email: string, kind?: string): Promise<any[]> {
  const db = await dbLazy();
  return ((await db.all(
    `SELECT * FROM notifications WHERE LOWER(user_email) = LOWER(?)${kind ? " AND kind = ?" : ""} ORDER BY created_at`,
    kind ? [email, kind] : [email],
  )) as any[]) ?? [];
}

/** Gated person mail (digests and grouped "needs you" emails, prd-s4 §7). */
export const isDigest = (m: Mail) => /^Your ContextNest digest/.test(m.subject ?? "");
export const isNeedsYou = (m: Mail) => / needs? you(: | in ContextNest)/.test(m.subject ?? "") || /^This needs you in ContextNest: /.test(m.subject ?? "");
export const isGated = (m: Mail) => isDigest(m) || isNeedsYou(m);

// ─── The policy file (S4 A1) ──────────────────────────────────────────────

export const POLICY_PATH = join(process.cwd(), "src", "notify", "email-policy.default.json");
export function readDefaultPolicy(): any {
  return JSON.parse(readFileSync(POLICY_PATH, "utf8"));
}
/**
 * Replace the policy file's content for modules loaded after this call (a
 * "restart"): the JSON module itself, and any fs read of a path ending in
 * email-policy.default.json.
 */
export function mockPolicy(policy: unknown) {
  const json = JSON.stringify(policy);
  vi.doMock("../src/notify/email-policy.default.json", () => ({ default: policy }));
  const wrapSync = (a: any) => (p: any, ...rest: any[]) =>
    String(p).endsWith("email-policy.default.json") ? (rest[0] ? json : Buffer.from(json)) : a.readFileSync(p, ...rest);
  const wrapAsync = (a: any) => async (p: any, ...rest: any[]) =>
    String(p).endsWith("email-policy.default.json") ? (rest[0] ? json : Buffer.from(json)) : a.readFile(p, ...rest);
  for (const id of ["fs", "node:fs"]) {
    vi.doMock(id, async (orig) => {
      const a: any = await orig();
      const readFileSync = wrapSync(a);
      return { ...a, readFileSync, default: { ...(a.default ?? a), readFileSync } };
    });
  }
  for (const id of ["fs/promises", "node:fs/promises"]) {
    vi.doMock(id, async (orig) => {
      const a: any = await orig();
      const readFile = wrapAsync(a);
      return { ...a, readFile, default: { ...(a.default ?? a), readFile } };
    });
  }
}
export function unmockPolicy() {
  for (const id of ["../src/notify/email-policy.default.json", "fs", "node:fs", "fs/promises", "node:fs/promises"]) vi.doUnmock(id);
}

/** The default classes from prd-s4.md §3.2 (the spec's table). */
export const SPEC_CLASSES: Record<string, "now" | "digest" | "none"> = {
  review_requested: "now",
  review_escalated: "now",
  access_requested: "now",
  deletion_requested: "now",
  mention: "now",
  pending_push: "now",
  mention_reader_review: "now",
  access_approved: "now",
  access_denied: "digest",
  review_approved: "digest",
  review_rejected: "digest",
  deletion_deleted: "digest",
  deletion_declined: "digest",
  deletion_archived: "digest",
  assigned: "digest",
  task_due: "digest",
  comment: "digest",
  comment_reply: "digest",
  external_edit: "digest",
  nest_invite: "digest",
  doc_shared: "digest",
  steward: "digest",
  agent_notify: "digest",
  agent_cost_limit: "digest",
  surfaces_notice: "digest",
  memory_notice: "digest",
  channel_nest: "none",
  dm_nest: "none",
  approve_always_saved: "none",
  approve_always_stopped: "none",
  nest_agent_name_clash: "none",
};
/** prd-s4.md §3.3, with the §3.2 classes. */
export function specPolicy(): any {
  return {
    classes: { ...SPEC_CLASSES },
    digest: { times: ["08:00"], twice_times: ["08:00", "14:00"], weekdays_only: true, retry_minutes: [10, 30, 60] },
    now: { group_minutes: 15, skip_if_active_minutes: 5, fold_into_digest_minutes: 60 },
    quiet_hours: { start: "19:00", end: "07:00" },
    caps: { per_person_per_day: 3 },
    max_age_hours: 96,
    lease_minutes: 10,
    bulk_collapse: { group_by: ["actor", "kind", "nest"] },
    lines: { per_kind: 5, nests: 6 },
    default_time_zone: "America/New_York",
    default_mode: "digest",
  };
}

// ─── S2 fixtures: a nest, a new member with a reply address, a reply ──────

export type Person = { apiKey: string; userId: string; email: string; cookie: string };
export type Member = {
  email: string;
  nestId: string;
  nestName: string;
  /** The reply address from the welcome email's Reply-To. */
  address: string;
  /** Our welcome email's Message-ID (the thread root) and subject. */
  rootId: string;
  subject: string;
  welcome: Mail;
};

export function s2Fixtures(ctx: { app: () => any; sendMail: { mock: { calls: any[][] } } }) {
  let seq = 0;
  const fresh = (local: string) => `${local}-${++seq}-${randomBytes(2).toString("hex")}@example.com`;
  const { jsonRequestLazy } = lazyHelpers();

  async function makeNest(owner: Person, name: string, docs: Array<string | { title: string; content: string }> = []) {
    const r = await jsonRequestLazy(ctx.app(), "POST", "/nests", { name }, owner.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    const id = r.data.nest.id as string;
    const nodeIds: string[] = [];
    for (const d of docs) {
      const doc = typeof d === "string" ? { title: d, content: `# ${d}\n\nNotes about ${d}.` } : d;
      const n = await jsonRequestLazy(ctx.app(), "POST", `/nests/${id}/nodes`, doc, owner.apiKey);
      expect(n.status, JSON.stringify(n.data)).toBeLessThan(300);
      nodeIds.push(n.data.node.id);
    }
    return { id, name, nodeIds };
  }

  /** Add a NEW person (never signed in) and return their reply address from the welcome email. */
  async function addNew(nest: { id: string; name: string }, owner: Person, opts: { email?: string; permission?: string; extra?: Record<string, unknown> } = {}): Promise<Member> {
    const email = opts.email ?? fresh("dana");
    const r = await jsonRequestLazy(ctx.app(), "POST", `/nests/${nest.id}/collaborators`, { email, permission: opts.permission ?? "read", ...(opts.extra ?? {}) }, owner.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    const welcome = await waitFor(
      () => mailsTo(ctx.sendMail, email).find((m) => / invited you to .+ on ContextNest$/.test(m.subject ?? "") && m.subject.includes(nest.name)),
      10000,
      `welcome email to ${email}`,
    );
    return { email, nestId: nest.id, nestName: nest.name, address: replyAddressOf(welcome), rootId: messageIdOf(welcome), subject: welcome.subject, welcome };
  }

  /** Dana's reply in her thread (DMARC pass by default). */
  async function reply(m: Member, text: string | undefined, extra: Partial<Inbound> = {}, sns: SnsOpts = {}) {
    return sendInbound(
      ctx.app(),
      {
        from: m.email,
        to: [m.address],
        recipients: [m.address],
        subject: `Re: ${m.subject}`,
        inReplyTo: m.rootId,
        references: m.rootId,
        text,
        ...extra,
      },
      sns,
    );
  }

  /** The `Re:` mails sent to `email` since call index `since`. */
  const reMails = (email: string, since = 0) => mailsSince(ctx.sendMail, since, email).filter(isRe);
  const mark = () => ctx.sendMail.mock.calls.length;

  return { fresh, makeNest, addNew, reply, reMails, mark };
}

function lazyHelpers() {
  return {
    async jsonRequestLazy(app: any, method: string, path: string, body?: any, apiKey?: string) {
      const { jsonRequest } = await import("./helpers.js");
      return jsonRequest(app, method, path, body, apiKey);
    },
  };
}

/** Everything the scripted model was shown in rounds after `from` (system + messages). */
// TD-1: read the statically imported `model`. A dynamic import after
// createTestApp's vi.resetModules() would evaluate the helper again and return
// a fresh `model` whose calls stay empty; the model mock closes over this one.
export async function modelInputSince(from: number): Promise<string> {
  return model.calls
    .slice(from)
    .map((c) => c.system + "\n" + JSON.stringify(c.messages))
    .join("\n");
}

// ─── S4 harness: one app on a frozen clock, a lazy gate, scenes ───────────

export type Scene = { priya: Person; dana: Person; nests: Array<{ id: string; name: string }> };

export function s4Harness(sendMail: { mock: { calls: any[][] } }, opts: { features?: string[]; tier?: string } = {}) {
  const h = {
    app: null as any,
    env: null as any,
    gateP: null as Promise<Gate> | null,
    n: 0,
  };
  const appOpts = () => ({ ownerEmail: "ops@example.com", tier: opts.tier, features: opts.features ?? ["byok"], gateway: TEST_GATEWAY_LOCAL });

  async function boot() {
    const { setupTestEnv, createTestApp } = await import("./helpers.js");
    freezeClock(SUITE_START);
    h.env = setupTestEnv();
    h.app = await createTestApp("key", appOpts());
  }
  /** A process restart over the same database (optionally with a different policy file). */
  async function restart(policy?: unknown) {
    const { createTestApp } = await import("./helpers.js");
    if (h.gateP) (await h.gateP.catch(() => null))?.stop();
    h.gateP = null;
    if (policy !== undefined) mockPolicy(policy);
    h.app = await createTestApp("key", appOpts());
  }
  const gate = () => (h.gateP ??= startGate());
  async function at(t: Date) {
    await tickAt(await gate(), t);
  }
  async function stop() {
    if (h.gateP) (await h.gateP.catch(() => null))?.stop();
    vi.useRealTimers();
    await h.env?.cleanup();
  }
  async function person(name: string, local?: string): Promise<Person> {
    const { registerUser, resetAuthRateLimit } = await import("./helpers.js");
    await resetAuthRateLimit();
    const email = `${local ?? name.split(" ")[0].toLowerCase()}-${++h.n}-${randomBytes(2).toString("hex")}@example.com`;
    const p = await registerUser(h.app, email, name);
    await resetAuthRateLimit();
    return p as Person;
  }
  async function req(method: string, path: string, body?: any, key?: string) {
    const { jsonRequest } = await import("./helpers.js");
    return jsonRequest(h.app, method, path, body, key);
  }
  async function makeNest(owner: Person, name: string, docs: Array<string | { title: string; content: string }> = []) {
    const r = await req("POST", "/nests", { name }, owner.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    const id = r.data.nest.id as string;
    const nodeIds: string[] = [];
    for (const d of docs) {
      const doc = typeof d === "string" ? { title: d, content: `# ${d}\n\nNotes about ${d}.` } : d;
      const nn = await req("POST", `/nests/${id}/nodes`, doc, owner.apiKey);
      expect(nn.status, JSON.stringify(nn.data)).toBeLessThan(300);
      nodeIds.push(nn.data.node.id);
    }
    return { id, name, nodeIds };
  }
  async function add(nestId: string, owner: Person, email: string, permission = "write") {
    const r = await req("POST", `/nests/${nestId}/collaborators`, { email, permission }, owner.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(201);
  }
  async function settings(p: Person, body: Record<string, unknown>) {
    const r = await req("PATCH", "/me/email-settings", body, p.apiKey);
    expect(r.status, `PATCH /me/email-settings ${JSON.stringify(body)} → ${JSON.stringify(r.data)}`).toBe(200);
  }
  async function readAll(p: Person) {
    const r = await req("POST", "/me/notifications/read", { ids: "all" }, p.apiKey);
    expect(r.status).toBe(200);
  }
  /** Priya owns the nests; Dana (existing, America/New_York from the browser) is an editor in each; her inbox starts read. */
  async function scene(o: { nests?: string[]; docs?: Array<string | { title: string; content: string }>; mode?: string; zone?: string | null; danaName?: string; permission?: string } = {}): Promise<Scene & { docs: string[][] }> {
    const priya = await person("Priya Shah");
    const dana = await person(o.danaName ?? "Dana Diaz", "dana");
    const nests: Array<{ id: string; name: string }> = [];
    const docs: string[][] = [];
    for (const name of o.nests ?? ["Pricing research"]) {
      const n = await makeNest(priya, name, o.docs ?? ["2027 pricing tiers", "Decision log"]);
      await add(n.id, priya, dana.email, o.permission ?? "write");
      nests.push({ id: n.id, name });
      docs.push(n.nodeIds);
    }
    if (o.zone !== null) await settings(dana, { time_zone: o.zone ?? "America/New_York", source: "browser" });
    if (o.mode) await settings(dana, { mode: o.mode });
    await readAll(dana);
    return { priya, dana, nests, docs };
  }
  const mark = () => sendMail.mock.calls.length;
  const gatedTo = (email: string, since = 0) => mailsSince(sendMail, since, email).filter(isGated);
  return { h, boot, restart, gate, at, stop, person, req, makeNest, add, settings, readAll, scene, mark, gatedTo };
}

const TEST_GATEWAY_LOCAL = { baseUrl: "http://127.0.0.1:9", key: "sk-po-test", defaultModel: "default-claude/claude-sonnet-5" };

/** Rows of one person, by kind, with their email state. */
export async function states(email: string, kind?: string): Promise<string[]> {
  return (await inboxRows(email, kind)).map((r) => String(r.email_state));
}
/** The lines under a group heading "<Label> (N)" in a digest's text part. */
export function groupLines(text: string, label: string): string[] {
  const lines = text.split("\n");
  const i = lines.findIndex((l) => l.startsWith(`${label} (`));
  if (i < 0) return [];
  const out: string[] = [];
  for (let k = i + 1; k < lines.length; k++) {
    if (!lines[k].startsWith("- ") && !lines[k].startsWith("  ")) break;
    // TD-4: "- and N more" (prd-s4 §7.1) is the overflow line, not an item.
    if (lines[k].startsWith("- ") && !/^- and \d+ more$/.test(lines[k])) out.push(lines[k].slice(2));
  }
  return out;
}
