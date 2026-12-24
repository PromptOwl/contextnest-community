/**
 * Email a nest, rollup 2: regressions for the s8 security review
 * (run/s8-security/security-review-r2.md), SF-1 to SF-6 and the notes taken
 * (N-1 signature version, N-2 PUBLIC_BASE_URL, N-10 secret length).
 *
 * One server (the S4 harness: the clock is frozen and moved by the test), the
 * r2 inbound settings on, AWS never called (the fetch stub serves the cert).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { randomUUID } from "crypto";
import {
  BASE,
  CERT_URL,
  TOPIC_ARN,
  model,
  installModelMock,
  uninstallModelMock,
  installAwsFetchStub,
  uninstallAwsFetchStub,
  clearEnv,
  clearR2Env,
  defaultEnv,
  r2Env,
  s4Harness,
  s2Fixtures,
  monday,
  addDays,
  zoned,
  setNow,
  inbox,
  isDigest,
  fetched,
  snsNotification,
  snsSubscriptionConfirmation,
  sesNotification,
  postSns,
  inRow,
  outcome,
  sleep,
  mailsSince,
  isRe,
  dbGet,
  dbAll,
  callTool,
  mintKey,
  type Member,
  type Person,
} from "./email-nest-r2-helpers.js";

const sendMail = vi.fn(async (_m: any) => ({ messageId: "test" }));
vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail, verify: async () => true, close() {} }) },
}));

const s4 = s4Harness(sendMail);
const fx = s2Fixtures({ app: () => s4.h.app, sendMail });
let wk = 0;
const week = () => monday(wk++);
const ny = (d: string, t: string) => zoned(`${d}T${t}`, "America/New_York");
const tag = () => randomUUID().slice(0, 6);
const QUIET_MS = 300;

beforeAll(async () => {
  clearEnv();
  clearR2Env();
  defaultEnv();
  r2Env();
  installModelMock();
  installAwsFetchStub();
  await s4.boot();
});
afterAll(async () => {
  uninstallModelMock();
  uninstallAwsFetchStub();
  await s4.stop();
  clearEnv();
  clearR2Env();
});
beforeEach(() => {
  model.reset();
  defaultEnv();
  r2Env();
  delete process.env.EMAIL_SNS_SIGNATURE_VERSION;
});

/** A new member of a fresh nest, with the reply address from their welcome email. */
async function member(): Promise<{ owner: Person; m: Member }> {
  const owner = await s4.person("Priya Shah", "priya");
  const nest = await fx.makeNest(owner, `Pricing research ${tag()}`, ["2027 pricing tiers"]);
  return { owner, m: await fx.addNew(nest, owner) };
}
const logCount = async () => Number((await dbGet("SELECT COUNT(*) AS n FROM nest_email_log", []))?.n ?? 0);

// ─── SF-1 ─────────────────────────────────────────────────────────────────

describe("SF-1 the inbound body is read with a running limit", () => {
  const stream = (bytes: number) =>
    new ReadableStream<Uint8Array>({
      start(c) {
        const chunk = new Uint8Array(64 * 1024).fill(0x61);
        for (let sent = 0; sent < bytes; sent += chunk.byteLength) c.enqueue(chunk);
        c.close();
      },
    });

  it("a 1 MB streamed body with no Content-Length is 413 and nothing is stored", async () => {
    const before = await logCount();
    const certFetches = fetched.length;
    const res = await s4.h.app.request("/email/inbound/sns", { method: "POST", body: stream(1024 * 1024), duplex: "half", headers: { "Content-Type": "text/plain" } } as any);
    expect(res.status).toBe(413);
    expect(await logCount()).toBe(before);
    expect(fetched.length).toBe(certFetches);
  });

  it("a chunked request (Transfer-Encoding, no Content-Length) is refused unread", async () => {
    const res = await s4.h.app.request("/email/inbound/sns", {
      method: "POST",
      body: stream(128 * 1024),
      duplex: "half",
      headers: { "Content-Type": "text/plain", "Transfer-Encoding": "chunked" },
    } as any);
    expect([411, 413]).toContain(res.status);
  });
});

// ─── SF-2 ─────────────────────────────────────────────────────────────────

describe("SF-2 a read-only or nest-scoped key can't change account email settings", () => {
  it("REST: a read key and a nest-scoped key get 403 for { mode: 'off' }; the mode is unchanged", async () => {
    const { owner, m } = await member();
    void owner;
    const dana = await s4.person("Dana Diaz", "dana");
    const n = await s4.makeNest(owner, `Q1 ${tag()}`);
    await s4.add(n.id, owner, dana.email, "write");
    await s4.settings(dana, { mode: "digest" });
    const ro = await mintKey(s4.h.app, dana.apiKey, { capability: "read", nest_id: n.id });
    const scoped = await mintKey(s4.h.app, dana.apiKey, { nest_id: n.id });
    expect((await s4.req("PATCH", "/me/email-settings", { mode: "off" }, ro)).status).toBe(403);
    expect((await s4.req("PATCH", "/me/email-settings", { mode: "off" }, scoped)).status).toBe(403);
    expect((await s4.req("PATCH", "/me/email-settings", { time_zone: "Europe/Berlin" }, scoped)).status).toBe(403);
    expect((await s4.req("GET", "/me/email-settings", undefined, dana.apiKey)).data.mode).toBe("digest");
    void m;
  });

  it("REST: a key scoped to nest A sets nest A's own mode (PUT /nests/A/email/me), not the account's", async () => {
    const owner = await s4.person("Priya Shah", "priya");
    const dana = await s4.person("Dana Diaz", "dana");
    const n = await s4.makeNest(owner, `A ${tag()}`);
    await s4.add(n.id, owner, dana.email, "write");
    const scoped = await mintKey(s4.h.app, dana.apiKey, { nest_id: n.id });
    // Account routes refuse a nest-scoped key outright (the server's scope rule); its own nest's setting is allowed.
    expect((await s4.req("PATCH", "/me/email-settings", { nest: n.id, nest_mode: "off" }, scoped)).status).toBe(403);
    const r = await s4.req("PUT", `/nests/${n.id}/email/me`, { mode: "off" }, scoped);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect((await dbGet("SELECT mode FROM email_prefs WHERE user_id = ? AND nest_id = ?", [dana.userId, n.id]))?.mode).toBe("off");
  });

  it("MCP: a nest-scoped write key calling context_email_settings { mode: 'off' } is refused", async () => {
    const owner = await s4.person("Priya Shah", "priya");
    const dana = await s4.person("Dana Diaz", "dana");
    const n = await s4.makeNest(owner, `A ${tag()}`);
    await s4.add(n.id, owner, dana.email, "write");
    await s4.settings(dana, { mode: "digest" });
    const scoped = await mintKey(s4.h.app, dana.apiKey, { nest_id: n.id });
    for (const path of ["/mcp", `/nests/${n.id}/mcp`]) {
      const r = await callTool(s4.h.app, path, "context_email_settings", { mode: "off" }, scoped);
      expect(r.isError, `${path}: ${r.all}`).toBe(true);
    }
    expect((await s4.req("GET", "/me/email-settings", undefined, dana.apiKey)).data.mode).toBe("digest");
    // Its own nest's mode is allowed.
    const ok = await callTool(s4.h.app, "/mcp", "context_email_settings", { nest: n.id, nest_mode: "now" }, scoped);
    expect(ok.isError, ok.all).toBe(false);
  });
});

// ─── SF-3 ─────────────────────────────────────────────────────────────────

describe("SF-3 a digest request line names a document only if the person can open it", () => {
  it("a review request about a draft Dana can't open says 'a document'; the title appears nowhere", async () => {
    const mon = week();
    setNow(ny(mon, "12:00"));
    const sc = await s4.scene({ permission: "read" });
    const n = sc.nests[0];
    expect((await s4.req("PATCH", `/nests/${n.id}/settings`, { stewardship_enabled: true }, sc.priya.apiKey)).status).toBe(200);
    const TITLE = `Layoffs 2027 TITLESENTINEL${tag()}`;
    const draft = await s4.req("POST", `/nests/${n.id}/nodes`, { title: TITLE, content: "# x", status: "draft" }, sc.priya.apiKey);
    expect(draft.status, JSON.stringify(draft.data)).toBeLessThan(300);
    const nodeId = draft.data.node.id as string;
    // Precondition: Dana can't open the draft.
    const open = await s4.req("GET", `/nests/${n.id}/nodes/${nodeId}`, undefined, sc.dana.apiKey);
    expect(open.status).toBeGreaterThanOrEqual(400);
    const reviewId = randomUUID();
    const { getDb } = await import("../src/db/client.js");
    await getDb().run("INSERT INTO review_requests (id, nest_id, node_id, version, requested_by, requested_at, status) VALUES (?, ?, ?, 1, ?, ?, 'pending')", [
      reviewId,
      n.id,
      nodeId,
      sc.priya.email,
      new Date().toISOString(),
    ]);
    await inbox({ nestId: n.id, userEmail: sc.dana.email, kind: "review_requested", subjectId: reviewId, message: "Review requested" }, sc.priya.email);
    const since = s4.mark();
    await s4.at(ny(addDays(mon, 1), "08:00:30"));
    const mails = s4.gatedTo(sc.dana.email, since);
    const d = mails.find(isDigest);
    expect(d, mails.map((m) => m.subject).join(" | ")).toBeTruthy();
    expect(d!.text).toContain("a document");
    for (const part of [d!.text, d!.html, d!.subject]) expect(String(part)).not.toContain("TITLESENTINEL");
  });
});

// ─── SF-4 ─────────────────────────────────────────────────────────────────

describe("SF-4 retention of emailed questions and answers", () => {
  const row = async (o: { nestId?: string | null; userId?: string | null; daysAgo: number; verdict?: string; kind?: string }) => {
    const id = randomUUID();
    const { getDb } = await import("../src/db/client.js");
    await getDb().run(
      "INSERT INTO nest_email_log (id, kind, nest_id, user_id, verdict, question_text, answer_text, cited_json, created_at) VALUES (?, ?, ?, ?, ?, 'Q?', 'A.', '[]', ?)",
      [id, o.kind ?? "in", o.nestId ?? null, o.userId ?? null, o.verdict ?? "answered", new Date(Date.now() - o.daysAgo * 86_400_000).toISOString()],
    );
    return id;
  };
  const get = (id: string) => dbGet("SELECT * FROM nest_email_log WHERE id = ?", [id]);

  it("text is nulled after 90 days, rows go after a year, unowned junk after a week", async () => {
    const owner = await s4.person("Priya Shah", "priya");
    const n = await s4.makeNest(owner, `R ${tag()}`);
    const fresh = await row({ nestId: n.id, userId: owner.userId, daysAgo: 10 });
    const old = await row({ nestId: n.id, userId: owner.userId, daysAgo: 91 });
    const ancient = await row({ nestId: n.id, userId: owner.userId, daysAgo: 400 });
    const junk = await row({ daysAgo: 8, verdict: "no_address" });
    const junkNew = await row({ daysAgo: 1, verdict: "no_address" });
    const { sweepEmailLog } = await import("../src/email-nest/inbound.js");
    await sweepEmailLog(Date.now());
    expect((await get(fresh))?.question_text).toBe("Q?");
    const o = await get(old);
    expect(o).toBeTruthy();
    expect([o.question_text, o.answer_text, o.cited_json]).toEqual([null, null, null]);
    expect(await get(ancient)).toBeFalsy();
    expect(await get(junk)).toBeFalsy();
    expect(await get(junkNew)).toBeTruthy();
  });

  it("deleting the nest deletes its log rows and reply addresses", async () => {
    const { owner, m } = await member();
    const id = await row({ nestId: m.nestId, userId: owner.userId, daysAgo: 1 });
    expect(await get(id)).toBeTruthy();
    const del = await s4.req("DELETE", `/nests/${m.nestId}`, undefined, owner.apiKey);
    expect(del.status, JSON.stringify(del.data)).toBeLessThan(300);
    expect(await get(id)).toBeFalsy();
    expect(await dbAll("SELECT id FROM nest_email_log WHERE nest_id = ?", [m.nestId])).toEqual([]);
    expect(await dbAll("SELECT id FROM nest_email_addresses WHERE nest_id = ?", [m.nestId])).toEqual([]);
  });

  it("mail with no valid reply address keeps no owner and is purged by the weekly sweep", async () => {
    const { m } = await member();
    const r = await fx.reply({ ...m, address: `nforged${"a".repeat(28)}@${m.address.split("@")[1]}` }, "Hello");
    expect(await outcome(r.sesId)).toMatch(/^no_address\|/);
    const row1 = await inRow(r.sesId);
    expect(row1.user_id ?? null).toBeNull();
    expect(row1.question_text ?? null).toBeNull();
    const { sweepEmailLog } = await import("../src/email-nest/inbound.js");
    await sweepEmailLog(Date.now() + 8 * 86_400_000);
    expect(await inRow(r.sesId)).toBeFalsy();
  });
});

// ─── SF-6 ─────────────────────────────────────────────────────────────────

describe("SF-6 exactly one raw From, the one SES reports", () => {
  for (const order of ["eve first", "dana first"] as const) {
    it(`two From headers (${order}) with DMARC PASS: unauthenticated, nothing sent`, async () => {
      const { m } = await member();
      const eve = "eve@evil.test";
      const [first, second] = order === "eve first" ? [eve, m.email] : [m.email, eve];
      const n = sesNotification({
        from: first,
        headers: { From: second },
        to: [m.address],
        recipients: [m.address],
        subject: `Re: ${m.subject}`,
        inReplyTo: m.rootId,
        references: m.rootId,
        text: "What did we decide?",
      });
      const msg = JSON.parse(n.message);
      msg.mail.commonHeaders.from = [m.email];
      const since = fx.mark();
      const calls = model.calls.length;
      const res = await postSns(s4.h.app, snsNotification(JSON.stringify(msg)));
      expect(res.status).toBe(200);
      expect(await outcome(n.sesId)).toMatch(/^unauthenticated\|/);
      await sleep(QUIET_MS);
      expect(mailsSince(sendMail, since).filter(isRe)).toHaveLength(0);
      expect(model.calls.length).toBe(calls);
    });
  }
});

// ─── Notes ────────────────────────────────────────────────────────────────

describe("N-1, N-2, N-10", () => {
  it("N-1 EMAIL_SNS_SIGNATURE_VERSION=2 refuses a SignatureVersion 1 message", async () => {
    const { m } = await member();
    process.env.EMAIL_SNS_SIGNATURE_VERSION = "2";
    const r = await fx.reply(m, "Hello");
    expect(r.status).toBe(403);
    expect(await inRow(r.sesId)).toBeFalsy();
  });

  it("N-2 PUBLIC_BASE_URL unset: an emailed question spends no model call", async () => {
    const { m } = await member();
    delete process.env.PUBLIC_BASE_URL;
    const calls = model.calls.length;
    const r = await fx.reply(m, "What are the 2027 pricing tiers?");
    expect(await outcome(r.sesId)).toBe("failed|no_base_url");
    expect(model.calls.length).toBe(calls);
  });

  it("N-2 PUBLIC_BASE_URL unset: the gate sends no digest and records no_base_url", async () => {
    const mon = week();
    setNow(ny(mon, "12:00"));
    const sc = await s4.scene();
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "comment", subjectId: sc.docs[0][0], message: "commented" }, sc.priya.email);
    delete process.env.PUBLIC_BASE_URL;
    const since = s4.mark();
    await s4.at(ny(addDays(mon, 1), "08:00:30"));
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(0);
    const b = await dbGet("SELECT status, skip_reason FROM email_batches WHERE user_id = ? ORDER BY due_at DESC LIMIT 1", [sc.dana.userId]);
    expect(b?.skip_reason).toBe("no_base_url");
    process.env.PUBLIC_BASE_URL = BASE;
  });

  it("N-10 a reply secret shorter than 32 bytes: the inbound route doesn't exist", async () => {
    const { m } = await member();
    process.env.EMAIL_REPLY_SECRET = "short-secret";
    const r = await fx.reply(m, "Hello");
    expect(r.status).toBe(404);
  });
});

// ─── SF-5 (last: its rate-limit check uses up this IP's budget) ───────────

describe("SF-5 the signing certificate and SubscribeURL are pinned to our topic's region; the route is rate limited", () => {
  it("a cert URL in another region is 403 and never fetched", async () => {
    const { m } = await member();
    const other = CERT_URL.replace("us-east-1", "eu-west-1");
    const r = await fx.reply(m, "Hello", {}, { certUrl: other });
    expect(r.status).toBe(403);
    expect(fetched).not.toContain(other);
    expect(await inRow(r.sesId)).toBeFalsy();
  });

  it("a SubscribeURL in another region is never fetched", async () => {
    const url = `https://sns.eu-west-1.amazonaws.com/?Action=ConfirmSubscription&TopicArn=${encodeURIComponent(TOPIC_ARN)}&Token=${randomUUID()}`;
    const res = await postSns(s4.h.app, snsSubscriptionConfirmation(url));
    expect(res.status).toBe(200);
    await sleep(QUIET_MS);
    expect(fetched).not.toContain(url);
  });

  it("past 600 posts a minute from one IP the route answers 429 before any check", async () => {
    let last = 0;
    for (let i = 0; i < 601; i++) {
      const res = await s4.h.app.request("/email/inbound/sns", { method: "POST", body: "{}", headers: { "Content-Type": "text/plain" } });
      last = res.status;
    }
    expect(last).toBe(429);
  });
});
