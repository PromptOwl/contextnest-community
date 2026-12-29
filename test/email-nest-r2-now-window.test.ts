/**
 * Email a nest, rollup 2 — S4 grouped "send now", activity, quiet hours,
 * weekends, the cap, and the emails that skip the gate (prd-s4.md §3.4 rules
 * 3–6, §3.7, §4, §5, §7.3; EX-202–EX-205, EX-208–EX-210, EX-212–EX-214,
 * EX-217, EX-234, EX-235, EX-239, EX-240, EX-271, EX-273, EX-274, EX-294,
 * EX-272, EX-288, EX-295, EX-296, EX-303, EX-308).
 *
 * Frozen clock (Date only), one week per test so time only moves forward;
 * EX-303 runs first because it is on 2026-11-01, the day before week 0.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { randomUUID } from "crypto";
import {
  BASE,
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
  isWelcome,
  isInvite,
  groupLines,
  header,
  replyAddressOf,
  messageIdOf,
  sendInbound,
  outcome,
  waitFor,
  sleep,
  mailsSince,
  dbGet,
  dbAll,
  signIn,
  oauthToken,
  type Mail,
  type Person,
} from "./email-nest-r2-helpers.js";

const sendMail = vi.fn(async (_m: any) => ({ messageId: "test" }));
vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail, verify: async () => true, close() {} }) },
}));

const s4 = s4Harness(sendMail);
let wk = 0;
const week = () => monday(wk++);
const ny = (d: string, t: string) => zoned(`${d}T${t}`, "America/New_York");
const OPENER_ONE = "This needs you, and you weren't in the app, so we're emailing.";
const OPENER_MANY = "These need you, and you weren't in the app, so we're emailing.";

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
  delete process.env.NOTIFY_EMAIL_TO;
  delete process.env.NOTIFY_DEBOUNCE_MS;
});

const one = (list: Mail[], label = "exactly one gated email") => {
  expect(list.map((m) => m.subject), label).toHaveLength(1);
  return list[0];
};
async function mention(sc: { priya: Person; dana: Person; nests: Array<{ id: string }>; docs: string[][] }, from: string | null = sc.priya.email) {
  await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "mention", subjectId: sc.docs[0][1], message: "mentioned you" }, from);
}
async function seen(email: string) {
  const cookie = await signIn(s4.h.app, email);
  const r = await s4.h.app.request("/me/seen", { method: "POST", headers: { Cookie: cookie } });
  expect(r.status).toBeLessThan(300);
  return cookie;
}
async function reviewers(sc: { priya: Person; dana: Person; nests: Array<{ id: string }> }): Promise<Person> {
  const n = sc.nests[0];
  expect((await s4.req("PATCH", `/nests/${n.id}/settings`, { stewardship_enabled: true }, sc.priya.apiKey)).status).toBe(200);
  const st = await s4.req("POST", `/nests/${n.id}/stewards`, { scope: "nest", users: [{ email: sc.dana.email, role: "reviewer" }] }, sc.priya.apiKey);
  expect(st.status, JSON.stringify(st.data)).toBe(201);
  const sam = await s4.person("Sam Lee", "sam");
  await s4.add(n.id, sc.priya, sam.email, "write");
  await s4.readAll(sc.dana);
  return sam;
}
async function submitReview(sc: { nests: Array<{ id: string }> }, author: Person, title: string): Promise<string> {
  const n = sc.nests[0];
  const c = await s4.req("POST", `/nests/${n.id}/nodes`, { title, content: "v1" }, author.apiKey);
  expect(c.status, JSON.stringify(c.data)).toBe(201);
  const r = await s4.req("POST", `/nests/${n.id}/nodes/${c.data.node.id}/submit-review`, {}, author.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  return c.data.node.id;
}

// ─── EX-303 first: 2026-11-01 is before week 0 ────────────────────────────

describe("S4 DST end (a 25-hour day)", () => {
  it("EX-303 2026-11-01 (a 25-hour day), mode now: rows at 01:30 twice → no email (quiet hours, and a Sunday); local_day is counted once; Monday's digest has both", async () => {
    setNow(new Date("2026-10-30T16:00:00Z"));
    const sc = await s4.scene({ mode: "now" });
    const since = s4.mark();
    await s4.at(new Date("2026-11-01T05:30:00Z")); // 01:30 EDT
    await mention(sc);
    await s4.at(new Date("2026-11-01T06:30:00Z")); // 01:30 EST, the same wall-clock time again
    await mention(sc);
    for (const t of ["2026-11-01T05:46:00Z", "2026-11-01T06:46:00Z", "2026-11-01T15:00:00Z", "2026-11-02T03:00:00Z"]) await s4.at(new Date(t));
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(0);
    const days = await dbAll("SELECT local_day FROM email_batches WHERE user_id = ? AND local_day = '2026-11-01'", [sc.dana.userId]);
    expect(days.filter((d) => d.local_day === "2026-11-01").length).toBeLessThanOrEqual(1);
    const ed = await dbAll("SELECT * FROM email_days WHERE user_id = ? AND local_day = '2026-11-01'", [sc.dana.userId]);
    expect(ed.length).toBeLessThanOrEqual(1);
    await s4.at(new Date("2026-11-02T13:00:30Z")); // Monday 08:00 EST
    const m = one(s4.gatedTo(sc.dana.email, since));
    expect(m.text).toContain("Mentions (2)");
  });
});

// ─── Grouped "send now" (§3.4.3, §7.3) ────────────────────────────────────

describe("S4 grouped 'needs you' emails", () => {
  it("EX-202 Priya @mentions Dana at 10:00 Tuesday: one email at 10:15, 'Priya Shah needs you: …', opening with the fixed line", async () => {
    const tue = addDays(week(), 1);
    setNow(ny(tue, "09:00"));
    const sc = await s4.scene();
    const since = s4.mark();
    await s4.at(ny(tue, "10:00"));
    await mention(sc);
    await s4.at(ny(tue, "10:14"));
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(0);
    await s4.at(ny(tue, "10:15:30"));
    const m = one(s4.gatedTo(sc.dana.email, since));
    expect(m.subject.startsWith("Priya Shah needs you: ")).toBe(true);
    expect(m.text.startsWith(OPENER_ONE)).toBe(true);
    expect(m.text).toContain(`${BASE}/account#email`);
    expect(m.text).toContain(`Stop these emails:\n  ${BASE}/email/unsubscribe/`);
    expect(await states(sc.dana.email, "mention")).toEqual(["sent"]);
    const b = await dbAll("SELECT * FROM email_batches WHERE user_id = ? AND kind = 'now'", [sc.dana.userId]);
    expect(b).toHaveLength(1);
    expect(b[0].status).toBe("sent");
  });

  it("EX-203 as EX-202 plus a review request at 10:05 and a mention at 10:14: one email at 10:15, '3 things need you in ContextNest'; the window is not extended", async () => {
    const tue = addDays(week(), 1);
    setNow(ny(tue, "09:00"));
    const sc = await s4.scene({ docs: ["2027 pricing tiers", "Decision log"] });
    const sam = await reviewers(sc);
    const since = s4.mark();
    await s4.at(ny(tue, "10:00"));
    await mention(sc);
    await s4.at(ny(tue, "10:05"));
    await submitReview(sc, sam, "Competitor grid");
    await s4.at(ny(tue, "10:14"));
    await mention(sc);
    await s4.at(ny(tue, "10:15:30"));
    const m = one(s4.gatedTo(sc.dana.email, since));
    expect(m.subject).toBe("3 things need you in ContextNest");
    expect(m.text.startsWith(OPENER_MANY)).toBe(true);
    await s4.at(ny(tue, "10:30"));
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(1);
  });

  it("EX-204 / EX-205 Dana focuses the app at 10:12 (beacon): no email at 10:15, rows held; she reads the mention but not the review request → Wednesday 08:00 has the review under 'Waiting on you' and no mention", async () => {
    const tue = addDays(week(), 1);
    setNow(ny(tue, "09:00"));
    const sc = await s4.scene();
    const sam = await reviewers(sc);
    const since = s4.mark();
    await s4.at(ny(tue, "10:00"));
    await mention(sc);
    await submitReview(sc, sam, "2027 pricing tiers v2");
    setNow(ny(tue, "10:12"));
    await seen(sc.dana.email);
    await s4.at(ny(tue, "10:15:30"));
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(0);
    expect(await states(sc.dana.email, "mention")).toEqual(["held"]);
    expect(await states(sc.dana.email, "review_requested")).toEqual(["held"]);
    const mrow = (await inboxRows(sc.dana.email, "mention"))[0];
    expect((await s4.req("POST", "/me/notifications/read", { ids: [mrow.id] }, sc.dana.apiKey)).status).toBe(200);
    await s4.at(ny(addDays(tue, 1), "08:00:30"));
    const m = one(s4.gatedTo(sc.dana.email, since));
    expect(groupLines(m.text, "Waiting on you").join("\n")).toContain('Review "2027 pricing tiers v2"');
    expect(m.text).not.toContain("Mentions (");
    expect(await states(sc.dana.email, "mention")).toEqual(["skipped_read"]);
  });

  it("EX-274 Dana focuses the tab at 10:12 (POST /me/seen); the window closes at 10:15: no email, rows held", async () => {
    const tue = addDays(week(), 1);
    setNow(ny(tue, "09:00"));
    const sc = await s4.scene();
    const since = s4.mark();
    await s4.at(ny(tue, "10:00"));
    await mention(sc);
    setNow(ny(tue, "10:12"));
    await seen(sc.dana.email);
    await s4.at(ny(tue, "10:15:30"));
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(0);
    expect(await states(sc.dana.email, "mention")).toEqual(["held"]);
  });

  it("EX-273 Dana's tab is open but hidden all day; the licence refresh (cookie requests) runs every 15 min: a mention at 10:00 is emailed at 10:15", async () => {
    const tue = addDays(week(), 1);
    setNow(ny(tue, "09:00"));
    const sc = await s4.scene();
    const cookie = await signIn(s4.h.app, sc.dana.email);
    const since = s4.mark();
    await s4.at(ny(tue, "10:00"));
    await mention(sc);
    for (const t of ["10:01", "10:11", "10:14"]) {
      setNow(ny(tue, t));
      await s4.h.app.request("/me/notifications", { headers: { Cookie: cookie } });
      await s4.h.app.request("/auth/me", { headers: { Cookie: cookie } });
    }
    await s4.at(ny(tue, "10:15:30"));
    one(s4.gatedTo(sc.dana.email, since));
  });

  it("EX-240 an agent works as Dana with her key and OAuth from 10:00 to 10:15; Dana is away: a mention at 10:02 is emailed at 10:15", async () => {
    const tue = addDays(week(), 1);
    setNow(ny(tue, "09:00"));
    const sc = await s4.scene();
    const token = await oauthToken(s4.h.app, sc.dana.email, { resource: `${BASE}/mcp` });
    const since = s4.mark();
    await s4.at(ny(tue, "10:00"));
    await s4.req("GET", "/me/notifications", undefined, sc.dana.apiKey);
    await s4.at(ny(tue, "10:02"));
    await mention(sc);
    for (const t of ["10:05", "10:11", "10:14"]) {
      setNow(ny(tue, t));
      await s4.req("GET", "/me/notifications", undefined, sc.dana.apiKey);
      await s4.h.app.request("/me/notifications", { headers: { Authorization: `Bearer ${token}` } });
      await s4.h.app.request("/me/seen", { method: "POST", headers: { Authorization: `Bearer ${sc.dana.apiKey}` } });
    }
    await s4.at(ny(tue, "10:17:30"));
    one(s4.gatedTo(sc.dana.email, since));
  });

  it("EX-239 Dana is in the focused app all morning; an access request for her to decide arrives at 09:00: no email at 09:15; still unread, the next digest shows it", async () => {
    const tue = addDays(week(), 1);
    setNow(ny(tue, "08:30"));
    const sc = await s4.scene();
    const since = s4.mark();
    for (const t of ["08:31", "08:45", "09:00"]) {
      setNow(ny(tue, t));
      await seen(sc.dana.email);
    }
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "access_requested", subjectId: randomUUID(), message: "Sam asked for access" }, "sam@other.example");
    for (const t of ["09:05", "09:12", "09:14"]) {
      setNow(ny(tue, t));
      await seen(sc.dana.email);
    }
    await s4.at(ny(tue, "09:15:30"));
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(0);
    expect(await states(sc.dana.email, "access_requested")).toEqual(["held"]);
    await s4.at(ny(addDays(tue, 1), "08:00:30"));
    const m = one(s4.gatedTo(sc.dana.email, since));
    expect(m.text).toContain("asked for access to the nest");
  });

  it("EX-271 a review is submitted at 10:00 Tuesday and Dana is a reviewer: at 10:15 '<Actor> needs you: review \"2027 pricing tiers\"', not held", async () => {
    const tue = addDays(week(), 1);
    setNow(ny(tue, "09:00"));
    const sc = await s4.scene({ docs: ["Decision log"] });
    const sam = await reviewers(sc);
    const since = s4.mark();
    await s4.at(ny(tue, "10:00"));
    await submitReview(sc, sam, "2027 pricing tiers");
    expect((await inboxRows(sc.dana.email, "review_requested"))[0].email_class).toBe("now");
    await s4.at(ny(tue, "10:15:30"));
    const m = one(s4.gatedTo(sc.dana.email, since));
    expect(m.subject).toBe('Sam Lee needs you: review "2027 pricing tiers"');
    expect(m.text.startsWith(OPENER_ONE)).toBe(true);
    expect(m.text).toContain('- Review "2027 pricing tiers" in Pricing research (Sam Lee asked)');
    expect(await states(sc.dana.email, "review_requested")).toEqual(["sent"]);
  });

  it("EX-308 one review_requested with no actor (an agent submitted it under its handle): 'This needs you in ContextNest: review \"2027 pricing tiers\"', opening with the fixed line", async () => {
    const tue = addDays(week(), 1);
    setNow(ny(tue, "09:00"));
    const sc = await s4.scene({ docs: ["Decision log"] });
    const sam = await reviewers(sc);
    const nodeId = await submitReview(sc, sam, "2027 pricing tiers");
    const reviews = await s4.req("GET", `/nests/${sc.nests[0].id}/nodes/${nodeId}/reviews`, undefined, sc.priya.apiKey);
    const reviewId = (reviews.data.reviews as any[])[0].id;
    await s4.readAll(sc.dana);
    await s4.at(ny(tue, "09:59"));
    const since = s4.mark();
    await s4.at(ny(tue, "10:00"));
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "review_requested", subjectId: reviewId, message: "review asked" }, null);
    await s4.at(ny(tue, "10:15:30"));
    const m = one(s4.gatedTo(sc.dana.email, since));
    expect(m.subject).toBe('This needs you in ContextNest: review "2027 pricing tiers"');
    expect(m.text.startsWith(OPENER_ONE)).toBe(true);
  });

  it("EX-294 Sam requests access and Dana is a nest admin: the line reads 'Sam Lee asked for access to the nest'; actor_email is set", async () => {
    const tue = addDays(week(), 1);
    setNow(ny(tue, "09:00"));
    const sc = await s4.scene({ permission: "admin" });
    const sam = await s4.person("Sam Lee", "sam");
    const since = s4.mark();
    await s4.at(ny(tue, "10:00"));
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "access_requested", subjectId: randomUUID(), message: "access asked" }, sam.email);
    expect((await inboxRows(sc.dana.email, "access_requested"))[0].actor_email).toBe(sam.email);
    await s4.at(ny(tue, "10:15:30"));
    const m = one(s4.gatedTo(sc.dana.email, since));
    expect(m.text).toContain("Sam Lee asked for access to the nest");
  });

  it("EX-217 mode now: a review_approved at 11:00 is grouped and emailed at 11:15; quiet hours still apply (one at 20:00 waits for the digest)", async () => {
    const tue = addDays(week(), 1);
    setNow(ny(tue, "09:00"));
    const sc = await s4.scene({ mode: "now" });
    const since = s4.mark();
    await s4.at(ny(tue, "11:00"));
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "review_approved", subjectId: randomUUID(), message: "approved" }, sc.priya.email);
    await s4.at(ny(tue, "11:15:30"));
    one(s4.gatedTo(sc.dana.email, since));
    await s4.at(ny(tue, "20:00"));
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "review_approved", subjectId: randomUUID(), message: "approved late" }, sc.priya.email);
    for (const t of ["20:16", "23:00"]) await s4.at(ny(tue, t));
    await s4.at(ny(addDays(tue, 1), "06:59"));
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(1);
    await s4.at(ny(addDays(tue, 1), "08:00:30"));
    const all = s4.gatedTo(sc.dana.email, since);
    expect(all).toHaveLength(2);
    expect(all[1].text).toContain("You get emails as things need you, grouped, and a morning digest for the rest.");
  });

  it("EX-213 mode off: mentions and assignments send no gated email, and the rows are off", async () => {
    const tue = addDays(week(), 1);
    setNow(ny(tue, "09:00"));
    const sc = await s4.scene({ mode: "off" });
    const since = s4.mark();
    await s4.at(ny(tue, "10:00"));
    await mention(sc);
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[0][0], message: "a" }, sc.priya.email);
    for (const t of ["10:16", "14:00:30"]) await s4.at(ny(tue, t));
    await s4.at(ny(addDays(tue, 1), "08:00:30"));
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(0);
    expect(new Set([...(await states(sc.dana.email, "mention")), ...(await states(sc.dana.email, "assigned"))])).toEqual(new Set(["off"]));
  });
});

// ─── The cap (§3.4.6) ─────────────────────────────────────────────────────

describe("S4 at most 3 gated emails a day", () => {
  it("EX-208 by 13:00 Dana has had 1 digest and 2 grouped emails: a mention at 13:30 sends nothing and is held until the next digest", async () => {
    const tue = addDays(week(), 1);
    setNow(ny(tue, "07:00"));
    const sc = await s4.scene();
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[0][0], message: "a" }, sc.priya.email);
    const since = s4.mark();
    await s4.at(ny(tue, "08:00:30"));
    for (const t of ["09:30", "11:00"]) {
      await s4.at(ny(tue, t));
      await mention(sc);
      const [h, m] = t.split(":").map(Number);
      await s4.at(ny(tue, `${String(h).padStart(2, "0")}:${String(m + 16).padStart(2, "0")}`));
    }
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(3);
    await s4.at(ny(tue, "13:30"));
    await mention(sc);
    await s4.at(ny(tue, "13:46"));
    await s4.at(ny(tue, "18:00"));
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(3);
    const rows = await inboxRows(sc.dana.email, "mention");
    expect(rows[rows.length - 1].email_state).toBe("held");
    const day = await dbGet("SELECT sent FROM email_days WHERE user_id = ? AND local_day = ?", [sc.dana.userId, tue]);
    expect(Number(day.sent)).toBe(3);
    await s4.at(ny(addDays(tue, 1), "08:00:30"));
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(4);
  });

  it("EX-209 Dana is at the cap: her answer to an emailed question and a refusal are both sent, and neither counts", async () => {
    r2Env();
    const tue = addDays(week(), 1);
    setNow(ny(tue, "07:00"));
    const sc = await s4.scene();
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[0][0], message: "a" }, sc.priya.email);
    await s4.at(ny(tue, "08:00:30"));
    const digest = one(s4.gatedTo(sc.dana.email));
    for (const t of ["09:30", "11:00"]) {
      await s4.at(ny(tue, t));
      await mention(sc);
      const [h, m] = t.split(":").map(Number);
      await s4.at(ny(tue, `${String(h).padStart(2, "0")}:${String(m + 16).padStart(2, "0")}`));
    }
    expect(Number((await dbGet("SELECT sent FROM email_days WHERE user_id = ? AND local_day = ?", [sc.dana.userId, tue])).sent)).toBe(3);
    setNow(ny(tue, "12:00"));
    const addr = replyAddressOf(digest);
    const since = s4.mark();
    const q = await sendInbound(s4.h.app, { from: sc.dana.email, to: [addr], recipients: [addr], subject: `Re: ${digest.subject}`, inReplyTo: messageIdOf(digest), references: messageIdOf(digest), text: "What is due?" });
    expect(await outcome(q.sesId)).toMatch(/^answered\|/);
    const e = await sendInbound(s4.h.app, { from: sc.dana.email, to: [addr], recipients: [addr], subject: `Re: ${digest.subject}`, inReplyTo: messageIdOf(digest), references: messageIdOf(digest), text: "On Tue, ContextNest wrote:\n> quoted only\n" });
    expect(await outcome(e.sesId)).toMatch(/^empty\|/);
    const sent = await waitFor(() => {
      const l = mailsSince(sendMail, since, sc.dana.email).filter((m) => m.subject.startsWith("Re: "));
      return l.length >= 2 ? l : null;
    }, 10000, "the answer and the refusal");
    expect(sent).toHaveLength(2);
    expect(Number((await dbGet("SELECT sent FROM email_days WHERE user_id = ? AND local_day = ?", [sc.dana.userId, tue])).sent)).toBe(3);
  });
});

// ─── Emails that skip the gate (§3.2 immediate / exempt) ──────────────────

describe("S4 immediate and exempt emails go at once", () => {
  it("EX-210 Lee is a new user; Priya adds Lee at 22:00 Saturday: the welcome email goes at once (and the sign-in email, exempt)", async () => {
    const sat = addDays(week(), 5);
    setNow(ny(sat, "21:00"));
    const priya = await s4.person("Priya Shah");
    const n = await s4.makeNest(priya, "Pricing research", ["2027 pricing tiers"]);
    const lee = `lee-${randomUUID().slice(0, 6)}@example.com`;
    setNow(ny(sat, "22:00"));
    const since = s4.mark();
    await s4.add(n.id, priya, lee, "read");
    await waitFor(() => mailsSince(sendMail, since, lee).find(isWelcome), 10000, "Lee's welcome");
    expect(mailsSince(sendMail, since, lee).some(isInvite)).toBe(true);
  });

  it("EX-234 (partial) an exempt email (the sign-in/invite email) is sent at once at 23:00, outside the gate, with no inbox row", async () => {
    const sun = addDays(week(), 6);
    setNow(ny(sun, "23:00"));
    const priya = await s4.person("Priya Shah");
    const n = await s4.makeNest(priya, "Pricing research", ["2027 pricing tiers"]);
    const x = `xavier-${randomUUID().slice(0, 6)}@example.com`;
    const since = s4.mark();
    await s4.add(n.id, priya, x, "read", );
    await waitFor(() => mailsSince(sendMail, since, x).find(isInvite), 10000, "the invite email");
    expect((await inboxRows(x)).filter((r) => r.kind === "invite" || r.kind === "signin")).toHaveLength(0);
  });

  it("EX-212 Dana emails a question at 23:00 Sunday; the answer is ready at 23:01: sent at 23:01", async () => {
    r2Env();
    const mon = week();
    setNow(ny(mon, "07:00"));
    const sc = await s4.scene();
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[0][0], message: "a" }, sc.priya.email);
    await s4.at(ny(mon, "08:00:30"));
    const digest = one(s4.gatedTo(sc.dana.email));
    const sun = addDays(mon, 6);
    setNow(ny(sun, "23:00"));
    const addr = replyAddressOf(digest);
    model.beforeRound = async () => {
      setNow(ny(sun, "23:01"));
    };
    const since = s4.mark();
    const q = await sendInbound(s4.h.app, { from: sc.dana.email, to: [addr], recipients: [addr], subject: `Re: ${digest.subject}`, inReplyTo: messageIdOf(digest), references: messageIdOf(digest), text: "What is due Monday?" });
    expect(await outcome(q.sesId)).toMatch(/^answered\|/);
    const a = await waitFor(() => mailsSince(sendMail, since, sc.dana.email).find((m) => m.subject.startsWith("Re: ")), 10000, "the answer");
    expect(a).toBeTruthy();
  });

  it("EX-214 mode off: Dana emails a question and the answer still arrives", async () => {
    r2Env();
    const mon = week();
    setNow(ny(mon, "07:00"));
    const sc = await s4.scene();
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[0][0], message: "a" }, sc.priya.email);
    await s4.at(ny(mon, "08:00:30"));
    const digest = one(s4.gatedTo(sc.dana.email));
    await s4.settings(sc.dana, { mode: "off" });
    setNow(ny(mon, "12:00"));
    const addr = replyAddressOf(digest);
    const since = s4.mark();
    const q = await sendInbound(s4.h.app, { from: sc.dana.email, to: [addr], recipients: [addr], subject: `Re: ${digest.subject}`, inReplyTo: messageIdOf(digest), references: messageIdOf(digest), text: "What is due?" });
    expect(await outcome(q.sesId)).toMatch(/^answered\|/);
    await waitFor(() => mailsSince(sendMail, since, sc.dana.email).find((m) => m.subject.startsWith("Re: ")), 10000, "the answer");
  });

  it("EX-235 NOTIFY_EMAIL_TO is set and a burst of events fires: unchanged, one channel email per debounce window, and no inbox rows", async () => {
    const mon = week();
    setNow(ny(mon, "12:00"));
    process.env.NOTIFY_EMAIL_TO = "team@example.com";
    process.env.NOTIFY_DEBOUNCE_MS = "300";
    const priya = await s4.person("Priya Shah");
    const n = await s4.makeNest(priya, "Pricing research", []);
    const { notifyNestEvent } = (await import("../src/notify/notify.js")) as any;
    const since = s4.mark();
    for (let i = 0; i < 5; i++) await notifyNestEvent(n.id, `event ${i}`);
    await sleep(900);
    const team = mailsSince(sendMail, since, "team@example.com");
    expect(team).toHaveLength(1);
    expect(await inboxRows("team@example.com")).toHaveLength(0);
  });

  it("EX-295 (digest half) an agent's notify reaches Dana as an agent_notify row with subject 'Visit evil.test now': the digest line shows [link removed]", async () => {
    const mon = week();
    setNow(ny(mon, "12:00"));
    const sc = await s4.scene();
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "agent_notify", subjectId: "agent-note-1", message: "Visit evil.test now" }, "scout@agents.example");
    expect((await inboxRows(sc.dana.email, "agent_notify"))[0].email_class).toBe("digest");
    const since = s4.mark();
    await s4.at(ny(addDays(mon, 1), "08:00:30"));
    const m = one(s4.gatedTo(sc.dana.email, since));
    expect(m.text).toContain("Agent notices (1)");
    expect(m.text).toContain("[link removed]");
    for (const part of [m.text, m.html]) expect(part).not.toContain("evil.test");
  });
});

describe("S4 rows that are never emailed, and a row that arrives during a claim", () => {
  it("EX-272 a dm_nest ask and a channel_nest notice: class none; neither is in the next digest", async () => {
    const mon = week();
    setNow(ny(mon, "12:00"));
    const sc = await s4.scene();
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "dm_nest", subjectId: "dm-1", message: "DM_SENTINEL" }, sc.priya.email);
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "channel_nest", subjectId: "ch-1", message: "CHANNEL_SENTINEL" }, sc.priya.email);
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[0][0], message: "a" }, sc.priya.email);
    const rows = [...(await inboxRows(sc.dana.email, "dm_nest")), ...(await inboxRows(sc.dana.email, "channel_nest"))];
    expect(rows.map((r) => [r.email_class, r.email_state])).toEqual([
      ["none", "none"],
      ["none", "none"],
    ]);
    const since = s4.mark();
    await s4.at(ny(addDays(mon, 1), "08:00:30"));
    const m = one(s4.gatedTo(sc.dana.email, since));
    expect(m.text).not.toContain("DM_SENTINEL");
    expect(m.text).not.toContain("CHANNEL_SENTINEL");
  });

  it("EX-288 a 'now' row arrives at 10:14:59.9 while the 10:15 batch is being claimed: not in that batch; a new window sends it at 10:30", async () => {
    const tue = addDays(week(), 1);
    setNow(ny(tue, "09:00"));
    const sc = await s4.scene();
    const since = s4.mark();
    await s4.at(ny(tue, "10:00"));
    await mention(sc);
    await s4.at(ny(tue, "10:15:00"));
    // The claim has bound its rows; a late row stamped just before the close now lands.
    setNow(new Date(ny(tue, "10:14:59").getTime() + 900));
    await mention(sc);
    await s4.at(ny(tue, "10:15:30"));
    const first = one(s4.gatedTo(sc.dana.email, since));
    expect(first.subject.startsWith("Priya Shah needs you: ")).toBe(true);
    const rows = await inboxRows(sc.dana.email, "mention");
    expect(rows).toHaveLength(2);
    expect(rows[0].email_batch_id).toBeTruthy();
    expect(rows[1].email_batch_id ?? null).not.toBe(rows[0].email_batch_id);
    for (const t of ["10:16", "10:29"]) await s4.at(ny(tue, t));
    await s4.at(ny(tue, "10:31"));
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(2);
    expect(await states(sc.dana.email, "mention")).toEqual(["sent", "sent"]);
  });

  it("EX-296 rows for a hired-agent principal, an is_service identity and a deleted user are none; none is emailed", async () => {
    process.env.TEAM_CHAT_ENABLED = "true";
    process.env.EXPERIMENTAL_AGENT_STREAM = "true";
    const mon = week();
    setNow(ny(mon, "12:00"));
    const sc = await s4.scene();
    const n = sc.nests[0];
    const hire = await s4.req("POST", `/nests/${n.id}/hire`, { kind: "key", handle: `scout${randomUUID().slice(0, 4)}` }, sc.priya.apiKey);
    expect(hire.status, JSON.stringify(hire.data)).toBe(201);
    const me = await s4.req("GET", `/nests/${n.id}/hire/me`, undefined, hire.data.api_key);
    const agentEmail = String(me.data?.email ?? me.data?.agent?.email ?? me.data?.principal?.email ?? "");
    expect(agentEmail, JSON.stringify(me.data)).toContain("@");
    const svc = await s4.person("Service Bot", "svc");
    const { getDb } = await import("../src/db/client.js");
    await getDb().run("UPDATE users SET is_service = 1 WHERE id = ?", [svc.userId]);
    const ghost = `ghost-${randomUUID().slice(0, 6)}@example.com`;
    const since = s4.mark();
    for (const email of [agentEmail, svc.email, ghost]) {
      await inbox({ nestId: n.id, userEmail: email, kind: "mention", subjectId: sc.docs[0][1], message: "m" }, sc.priya.email);
      await inbox({ nestId: n.id, userEmail: email, kind: "assigned", subjectId: sc.docs[0][0], message: "a" }, sc.priya.email);
      const st = [...(await states(email, "mention")), ...(await states(email, "assigned"))];
      expect(new Set(st), email).toEqual(new Set(["none"]));
    }
    await s4.at(ny(mon, "12:16"));
    await s4.at(ny(addDays(mon, 1), "08:00:30"));
    for (const email of [agentEmail, svc.email, ghost]) expect(mailsSince(sendMail, since, email)).toHaveLength(0);
  });
});
