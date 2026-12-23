/**
 * Email a nest, rollup 2 — S4 restarts, races, leases, backlog and DST
 * (prd-s4.md §3.4 rules 7–8, §8 Races, §6; EX-224, EX-225, EX-236,
 * EX-281–EX-286, EX-302) and prd.md EX-53 (a duplicate SES message id).
 *
 * Frozen clock (Date only), one week per test; EX-302 (March 2027) runs last.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { randomUUID } from "crypto";
import {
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
  monday,
  addDays,
  zoned,
  setNow,
  inbox,
  inboxRows,
  states,
  isDigest,
  isNeedsYou,
  replyAddressOf,
  messageIdOf,
  sendInbound,
  outcome,
  sleep,
  mailsSince,
  dbGet,
  dbAll,
  SUITE_START,
  type Mail,
  type Person,
} from "./email-nest-r2-helpers.js";

const sendMail = vi.fn(async (_m: any) => ({ messageId: "test" }));
vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail, verify: async () => true, close() {} }) },
}));

const s4 = s4Harness(sendMail, { tier: "enterprise", features: ["byok", "hootie_branding"] });
let wk = 0;
const week = () => monday(wk++);
const ny = (d: string, t: string) => zoned(`${d}T${t}`, "America/New_York");

beforeAll(async () => {
  clearEnv();
  clearR2Env();
  defaultEnv();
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
  clearR2Env();
  sendMail.mockImplementation(async (_m: any) => ({ messageId: "test" }));
});

const one = (list: Mail[], label = "exactly one gated email") => {
  expect(list.map((m) => m.subject), label).toHaveLength(1);
  return list[0];
};
async function mention(sc: { priya: Person; dana: Person; nests: Array<{ id: string }>; docs: string[][] }) {
  await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "mention", subjectId: sc.docs[0][1], message: "mentioned you" }, sc.priya.email);
}
async function rawRow(email: string, nestId: string, createdAt: string, kind = "mention") {
  const { getDb } = await import("../src/db/client.js");
  await getDb().run("INSERT INTO notifications (id, nest_id, user_email, kind, subject_id, message, created_at, read_at) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)", [
    randomUUID(),
    nestId,
    email,
    kind,
    "nodes/x",
    "old row",
    createdAt,
  ]);
}

describe("S4 restarts and races never double-send", () => {
  it("EX-224 a restart at 10:10 with an open 10:00 window: the 10:15 email still goes, once", async () => {
    const tue = addDays(week(), 1);
    setNow(ny(tue, "09:00"));
    const sc = await s4.scene();
    const since = s4.mark();
    await s4.at(ny(tue, "10:00"));
    await mention(sc);
    await s4.at(ny(tue, "10:01"));
    expect(await dbAll("SELECT * FROM email_batches WHERE user_id = ? AND kind = 'now' AND status = 'open'", [sc.dana.userId])).toHaveLength(1);
    setNow(ny(tue, "10:10"));
    await s4.restart();
    for (const t of ["10:11", "10:15:30", "10:16", "10:30"]) await s4.at(ny(tue, t));
    one(s4.gatedTo(sc.dana.email, since));
  });

  it("EX-225 two processes tick at the same time on a due window: one sends; the other claims nothing", async () => {
    const tue = addDays(week(), 1);
    setNow(ny(tue, "09:00"));
    const sc = await s4.scene();
    const since = s4.mark();
    await s4.at(ny(tue, "10:00"));
    await mention(sc);
    await s4.at(ny(tue, "10:01"));
    setNow(ny(tue, "10:15:30"));
    const g = await s4.gate();
    await Promise.all([g.tick(), g.tick(), g.tick(), g.tick()]);
    await sleep(100);
    await s4.at(ny(tue, "10:16"));
    one(s4.gatedTo(sc.dana.email, since));
    const b = await dbAll("SELECT * FROM email_batches WHERE user_id = ? AND kind = 'now'", [sc.dana.userId]);
    expect(b.map((x) => x.status)).toEqual(["sent"]);
    expect(Number(b[0].attempts)).toBe(1);
  });

  it("EX-284 two replicas insert 'now' rows for Dana 50 ms apart: one window, one email, both rows", async () => {
    const tue = addDays(week(), 1);
    setNow(ny(tue, "09:00"));
    const sc = await s4.scene();
    const since = s4.mark();
    setNow(ny(tue, "10:00"));
    await Promise.all([
      mention(sc),
      (async () => {
        await sleep(50);
        await mention(sc);
      })(),
    ]);
    const g = await s4.gate();
    await Promise.all([g.tick(), g.tick()]);
    await s4.at(ny(tue, "10:15:30"));
    const m = one(s4.gatedTo(sc.dana.email, since));
    expect(m.subject).toBe("2 things need you in ContextNest");
    expect(await dbAll("SELECT * FROM email_batches WHERE user_id = ? AND kind = 'now'", [sc.dana.userId])).toHaveLength(1);
    expect(await states(sc.dana.email, "mention")).toEqual(["sent", "sent"]);
  });

  it("EX-285 1 digest and 1 grouped email already sent; two open batches are claimed in the same second: one sends, the other is skipped/cap; email_days.sent = 3", async () => {
    const tue = addDays(week(), 1);
    setNow(ny(tue, "07:00"));
    const sc = await s4.scene();
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[0][0], message: "a" }, sc.priya.email);
    const since = s4.mark();
    await s4.at(ny(tue, "08:00:30"));
    await s4.at(ny(tue, "09:30"));
    await mention(sc);
    await s4.at(ny(tue, "09:46"));
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(2);
    // Two open, due batches for Dana (the second as a replica would have opened it).
    await s4.at(ny(tue, "11:00"));
    await mention(sc);
    await s4.at(ny(tue, "11:01"));
    const open = await dbGet("SELECT * FROM email_batches WHERE user_id = ? AND kind = 'now' AND status = 'open'", [sc.dana.userId]);
    expect(open).toBeTruthy();
    const { getDb } = await import("../src/db/client.js");
    const cols = Object.keys(open);
    const copy = { ...open, id: randomUUID(), status: "open" };
    // The partial unique index allows one open 'now' window; the twin is the 14:00 digest slot seeded as due now.
    Object.assign(copy, { kind: "digest", slot: 1, local_day: tue });
    await getDb().run(`INSERT INTO email_batches (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`, cols.map((c) => (copy as any)[c]));
    setNow(ny(tue, "11:15:30"));
    const g = await s4.gate();
    await Promise.all([g.tick(), g.tick()]);
    await sleep(100);
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(3);
    const day = await dbGet("SELECT sent FROM email_days WHERE user_id = ? AND local_day = ?", [sc.dana.userId, tue]);
    expect(Number(day.sent)).toBe(3);
    const after = await dbAll("SELECT status, skip_reason FROM email_batches WHERE user_id = ? AND local_day = ? AND status IN ('sent','skipped')", [sc.dana.userId, tue]);
    expect(after.filter((b) => b.status === "skipped" && b.skip_reason === "cap")).toHaveLength(1);
  });

  it("EX-286 a crash after SMTP accepted, before 'sent' was written: when the lease expires the batch is unknown, its rows held, a log line; the next digest repeats them once", async () => {
    const tue = addDays(week(), 1);
    setNow(ny(tue, "09:00"));
    const sc = await s4.scene();
    await s4.at(ny(tue, "10:00"));
    await mention(sc);
    await s4.at(ny(tue, "10:01"));
    const b = await dbGet("SELECT * FROM email_batches WHERE user_id = ? AND kind = 'now' AND status = 'open'", [sc.dana.userId]);
    expect(b).toBeTruthy();
    // Simulate the crash: the batch was claimed and its rows bound, then the process died.
    const { getDb } = await import("../src/db/client.js");
    await getDb().run("UPDATE email_batches SET status = 'sending', claimed_at = ?, attempts = 1 WHERE id = ?", [ny(tue, "10:15").toISOString(), b.id]);
    await getDb().run("UPDATE notifications SET email_state = 'sending', email_batch_id = ? WHERE LOWER(user_email) = LOWER(?) AND kind = 'mention'", [b.id, sc.dana.email]);
    const logs: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((...a: any[]) => void logs.push(a.join(" ")));
    const warn = vi.spyOn(console, "warn").mockImplementation((...a: any[]) => void logs.push(a.join(" ")));
    const since = s4.mark();
    try {
      await s4.at(ny(tue, "10:20"));
      expect((await dbGet("SELECT status FROM email_batches WHERE id = ?", [b.id])).status).toBe("sending");
      await s4.at(ny(tue, "10:26"));
    } finally {
      spy.mockRestore();
      warn.mockRestore();
    }
    expect((await dbGet("SELECT status FROM email_batches WHERE id = ?", [b.id])).status).toBe("unknown");
    expect(await states(sc.dana.email, "mention")).toEqual(["held"]);
    expect(logs.some((l) => l.includes(`[email-gate] lease expired ${b.id}`))).toBe(true);
    await s4.at(ny(addDays(tue, 1), "08:00:30"));
    const m = one(s4.gatedTo(sc.dana.email, since));
    expect(m.text).toContain("Mentions (1)");
  });
});

describe("S4 no backlog", () => {
  it("EX-236 / EX-283 old unread notifications from before the migration (email_gate_since) are never emailed, even marked pending", async () => {
    const mon = week();
    setNow(ny(mon, "12:00"));
    const sc = await s4.scene();
    const before = new Date(SUITE_START.getTime() - 86_400_000);
    for (let i = 0; i < 50; i++) await rawRow(sc.dana.email, sc.nests[0].id, new Date(before.getTime() + i * 1000).toISOString());
    const { getDb } = await import("../src/db/client.js");
    await getDb().run("UPDATE notifications SET email_state = 'pending', email_class = 'digest' WHERE LOWER(user_email) = LOWER(?) AND message = 'old row'", [sc.dana.email]);
    const since = s4.mark();
    await s4.at(ny(mon, "12:01"));
    await s4.at(ny(addDays(mon, 1), "08:00:30"));
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(0);
  });

  it("EX-281 email not configured: rows are written as none; once email is configured the first tick emails none of them", async () => {
    const mon = week();
    setNow(ny(mon, "12:00"));
    const sc = await s4.scene();
    delete process.env.SMTP_URL;
    delete process.env.NOTIFY_EMAIL_FROM;
    for (let i = 0; i < 20; i++) await mention(sc);
    expect(new Set(await states(sc.dana.email, "mention"))).toEqual(new Set(["none"]));
    defaultEnv();
    const since = s4.mark();
    await s4.at(ny(mon, "12:30"));
    await s4.at(ny(addDays(mon, 1), "08:00:30"));
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(0);
    expect(new Set(await states(sc.dana.email, "mention"))).toEqual(new Set(["none"]));
  });

  it("EX-282 a pending row 5 days old becomes expired on a tick and is never emailed (max_age_hours 96)", async () => {
    const mon = week();
    setNow(ny(mon, "12:00"));
    const sc = await s4.scene({ mode: "off" });
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[0][0], message: "a" }, sc.priya.email);
    const { getDb } = await import("../src/db/client.js");
    await getDb().run("UPDATE notifications SET email_state = 'pending', email_class = 'digest' WHERE LOWER(user_email) = LOWER(?) AND kind = 'assigned'", [sc.dana.email]);
    await s4.settings(sc.dana, { mode: "digest" });
    const since = s4.mark();
    const sat = addDays(mon, 5);
    await s4.at(ny(sat, "12:01"));
    expect(await states(sc.dana.email, "assigned")).toEqual(["expired"]);
    await s4.at(ny(addDays(mon, 7), "08:00:30"));
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(0);
  });
});

describe("S2 a duplicate SES message", () => {
  it("EX-53 the same mail.messageId twice: one answer; the second is duplicate", async () => {
    r2Env();
    const mon = week();
    setNow(ny(mon, "07:00"));
    const sc = await s4.scene();
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[0][0], message: "a" }, sc.priya.email);
    await s4.at(ny(mon, "08:00:30"));
    const d = one(s4.gatedTo(sc.dana.email));
    setNow(ny(mon, "12:00"));
    const addr = replyAddressOf(d);
    const sesId = `ses-${randomUUID()}`;
    const mail = { from: sc.dana.email, to: [addr], recipients: [addr], subject: `Re: ${d.subject}`, inReplyTo: messageIdOf(d), references: messageIdOf(d), text: "What's due?", sesId };
    const since = s4.mark();
    const [a, b] = await Promise.all([sendInbound(s4.h.app, mail), sendInbound(s4.h.app, mail)]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(await outcome(sesId)).toMatch(/^answered\|/);
    await sleep(1500);
    expect(mailsSince(sendMail, since, sc.dana.email).filter((m) => m.subject.startsWith("Re: "))).toHaveLength(1);
    expect(await dbAll("SELECT * FROM nest_email_log WHERE ses_message_id = ?", [sesId])).toHaveLength(1);
    expect(model.calls.length).toBe(1);
  });
});

describe("S4 DST (runs last: March 2027)", () => {
  it("EX-302 US spring-forward on Sunday 2027-03-14; Dana is in New York: Monday 2027-03-15's digest goes at 08:00 EDT = 12:00 UTC", async () => {
    setNow(new Date("2027-03-12T17:00:00Z"));
    const sc = await s4.scene();
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[0][0], message: "x" }, sc.priya.email);
    await s4.at(new Date("2027-03-12T17:01:00Z"));
    const since = s4.mark();
    await s4.at(new Date("2027-03-15T11:59:00Z"));
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(0);
    await s4.at(new Date("2027-03-15T12:00:30Z"));
    one(s4.gatedTo(sc.dana.email, since));
    const b = await dbAll("SELECT local_day FROM email_batches WHERE user_id = ? AND kind = 'digest'", [sc.dana.userId]);
    expect(b.map((x) => x.local_day)).toEqual(["2027-03-15"]);
  });
});
