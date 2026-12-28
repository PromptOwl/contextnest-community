/**
 * Email a nest, rollup 2 — S4 the morning digest (prd-s4.md §3.4 rules 2, 4–8,
 * §3.5, §3.6, §3.8, §6, §7.1, §8, §9; EX-200, EX-201, EX-206, EX-207, EX-211,
 * EX-215, EX-216, EX-218, EX-219, EX-221–EX-223, EX-226–EX-233, EX-241–EX-243,
 * EX-276–EX-280, EX-292, EX-293, EX-297, EX-298, EX-302, EX-305–EX-307), and
 * prd.md EX-183 (an existing user replies to the email that added him).
 *
 * The clock is frozen (Date only) and moved by the test; the gate runs a tick
 * at each instant (test/email-nest-r2-helpers.ts). Each test lives in its own
 * week, so times only move forward. Defaults (§10): email configured, Dana an
 * existing user in America/New_York (source browser), mode digest.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { randomUUID } from "crypto";
import {
  BASE,
  MARKER,
  REPLY_DOMAIN,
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
  groupLines,
  header,
  hrefsIn,
  replyAddressOf,
  messageIdOf,
  unsubscribeUrl,
  pathOf,
  sendInbound,
  outcome,
  waitFor,
  mailsSince,
  dbGet,
  dbAll,
  userIdOf,
  signIn,
  type Mail,
  type Person,
} from "./email-nest-r2-helpers.js";

const sendMail = vi.fn(async (_m: any) => ({ messageId: "test" }));
vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail, verify: async () => true, close() {} }) },
}));

const s4 = s4Harness(sendMail, { tier: "enterprise", features: ["byok", "hootie_branding"] });
let wk = 0;
/** Each test takes the next week (Mondays from 2026-11-02), so the clock only moves forward. */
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
  delete process.env.HOOTIE_NAME;
  sendMail.mockImplementation(async (_m: any) => ({ messageId: "test" }));
});

async function task(sc: { priya: Person; dana: Person }, nestId: string, title: string, extra: Record<string, unknown> = {}) {
  const r = await s4.req("POST", `/nests/${nestId}/nodes`, { title, content: "x", type: "task", tags: ["todo"], assignee: sc.dana.email, ...extra }, sc.priya.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  return r.data.node.id as string;
}
const one = (list: Mail[], label = "exactly one gated email") => {
  expect(list.map((m) => m.subject), label).toHaveLength(1);
  return list[0];
};
const workUrl = (id: string) => `${BASE}/?nest=${id}&view=work`;
/** Stewardship on; Dana a nest reviewer; Sam Lee an editor who submits. Dana's inbox is read afterwards. */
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

// ─── The digest itself (§3.4.2, §7.1) ─────────────────────────────────────

describe("S4 the morning digest", () => {
  it("EX-200 12 tasks assigned to Dana between 01:00 and 01:20 Tuesday: nothing before 08:00; one digest at 08:00 with '<Actor> assigned you 12 tasks'; all 12 rows sent under one batch id", async () => {
    const mon = week();
    const tue = addDays(mon, 1);
    setNow(ny(mon, "12:00"));
    const sc = await s4.scene();
    const since = s4.mark();
    for (let i = 0; i < 12; i++) {
      setNow(ny(tue, `01:${String(Math.round((i * 20) / 11)).padStart(2, "0")}`));
      await task(sc, sc.nests[0].id, `Task ${i + 1}`);
    }
    await s4.at(ny(tue, "07:59"));
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(0);
    await s4.at(ny(tue, "08:00:30"));
    const m = one(s4.gatedTo(sc.dana.email, since));
    expect(isDigest(m)).toBe(true);
    expect(m.subject).toBe("Your ContextNest digest: Pricing research (12 updates)");
    expect(m.text).toContain("Assigned to you (12)\n- Priya Shah assigned you 12 tasks\n  " + workUrl(sc.nests[0].id));
    const rows = await inboxRows(sc.dana.email, "assigned");
    expect(rows).toHaveLength(12);
    expect(new Set(rows.map((r) => r.email_state))).toEqual(new Set(["sent"]));
    expect(new Set(rows.map((r) => r.email_batch_id)).size).toBe(1);
    expect(rows[0].email_batch_id).toBeTruthy();
    const batch = await dbGet("SELECT * FROM email_batches WHERE id = ?", [rows[0].email_batch_id]);
    expect(batch).toEqual(expect.objectContaining({ kind: "digest", status: "sent", local_day: tue, slot: 0 }));
    expect(batch.policy_hash).toBeTruthy();
  });

  it("EX-201 Priya approves 18 of Dana's documents at 10:00 Tuesday: Wednesday 08:00 'Approved (18)' with one line 'Priya Shah approved 18 of your documents'", async () => {
    const mon = week();
    const tue = addDays(mon, 1);
    setNow(ny(tue, "09:00"));
    const sc = await s4.scene();
    const since = s4.mark();
    setNow(ny(tue, "10:00"));
    for (let i = 0; i < 18; i++) await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "review_approved", subjectId: randomUUID(), message: `approved ${i}` }, sc.priya.email);
    await s4.at(ny(tue, "10:16"));
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(0);
    await s4.at(ny(addDays(tue, 1), "08:00:30"));
    const m = one(s4.gatedTo(sc.dana.email, since));
    expect(groupLines(m.text, "Approved")).toEqual(["Priya Shah approved 18 of your documents"]);
    expect(m.text).toContain("Approved (18)");
  });

  it("EX-206 a mention at 20:30 Tuesday: no email that night; it is in the 08:00 digest", async () => {
    const mon = week();
    const tue = addDays(mon, 1);
    setNow(ny(tue, "12:00"));
    const sc = await s4.scene();
    const since = s4.mark();
    await s4.at(ny(tue, "20:30"));
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "mention", subjectId: sc.docs[0][1], message: "mentioned" }, sc.priya.email);
    for (const t of ["20:46", "22:00", "23:59"]) await s4.at(ny(tue, t));
    for (const t of ["00:30", "03:00", "06:59", "07:30"]) await s4.at(ny(addDays(tue, 1), t));
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(0);
    await s4.at(ny(addDays(tue, 1), "08:00:30"));
    const m = one(s4.gatedTo(sc.dana.email, since));
    expect(isDigest(m)).toBe(true);
    expect(m.text).toContain('Mentions (1)\n- Priya Shah mentioned you in "Decision log"');
  });

  it("EX-207 mentions and assignments on Saturday: no email at the weekend; Monday's 08:00 digest says '…since Friday.'", async () => {
    const mon = week();
    const thu = addDays(mon, 3);
    const fri = addDays(mon, 4);
    const sat = addDays(mon, 5);
    setNow(ny(thu, "12:00"));
    const sc = await s4.scene();
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[0][0], message: "thu" }, sc.priya.email);
    await s4.at(ny(fri, "08:00:30"));
    expect(s4.gatedTo(sc.dana.email)).toHaveLength(1);
    const since = s4.mark();
    await s4.at(ny(sat, "10:00"));
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "mention", subjectId: sc.docs[0][1], message: "sat mention" }, sc.priya.email);
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[0][0], message: "sat assigned" }, sc.priya.email);
    for (const [d, t] of [[sat, "10:16"], [sat, "14:00"], [addDays(sat, 1), "08:00:30"], [addDays(sat, 1), "14:00:30"]] as const) await s4.at(ny(d, t));
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(0);
    await s4.at(ny(addDays(mon, 7), "08:00:30"));
    const m = one(s4.gatedTo(sc.dana.email, since));
    expect(m.text.startsWith("Good morning, Dana. Here's what happened since Friday.")).toBe(true);
  });

  it("EX-211 Sam (existing) is added at 10:00 Tuesday: no email at 10:00; Wednesday's digest has 'Added to the nest (1) — Priya Shah added you as Editor'", async () => {
    const mon = week();
    const tue = addDays(mon, 1);
    setNow(ny(tue, "09:00"));
    const priya = await s4.person("Priya Shah");
    const sam = await s4.person("Sam Lee", "sam");
    await s4.settings(sam, { time_zone: "America/New_York", source: "browser" });
    await s4.readAll(sam);
    const n = await s4.makeNest(priya, "Pricing research", ["2027 pricing tiers"]);
    const since = s4.mark();
    await s4.at(ny(tue, "10:00"));
    await s4.add(n.id, priya, sam.email, "write");
    await s4.at(ny(tue, "10:01"));
    await s4.at(ny(tue, "10:16"));
    expect(mailsSince(sendMail, since, sam.email).map((m) => m.subject)).toEqual([]);
    await s4.at(ny(addDays(tue, 1), "08:00:30"));
    const m = one(s4.gatedTo(sam.email, since));
    expect(m.text).toContain(`Added to the nest (1)\n- Priya Shah added you as Editor\n  ${BASE}/?nest=${n.id}`);
  });

  it("EX-215 mode digest with a Q1 launch override of off: events in both nests; the digest shows Pricing research only", async () => {
    const mon = week();
    const tue = addDays(mon, 1);
    setNow(ny(tue, "09:00"));
    const sc = await s4.scene({ nests: ["Pricing research", "Q1 launch"] });
    const q1 = sc.nests[1];
    expect((await s4.req("PUT", `/nests/${q1.id}/email/me`, { mode: "off" }, sc.dana.apiKey)).status).toBe(200);
    const since = s4.mark();
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[0][0], message: "pr" }, sc.priya.email);
    await inbox({ nestId: q1.id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[1][0], message: "q1" }, sc.priya.email);
    await s4.at(ny(addDays(tue, 1), "08:00:30"));
    const m = one(s4.gatedTo(sc.dana.email, since));
    expect(m.text).toContain("PRICING RESEARCH");
    expect(m.text).not.toContain("Q1 LAUNCH");
    expect(m.text).not.toContain("Q1 launch");
    const q1rows = (await inboxRows(sc.dana.email, "assigned")).filter((r) => r.nest_id === q1.id);
    expect(q1rows.map((r) => r.email_state)).toEqual(["off"]);
  });

  it("EX-216 mode digest_twice: events at 09:00 and 12:00 → a 14:00 digest ('since this morning'), then the next at 08:00", async () => {
    const mon = week();
    const tue = addDays(mon, 1);
    setNow(ny(tue, "07:30"));
    const sc = await s4.scene({ mode: "digest_twice" });
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[0][0], message: "early" }, sc.priya.email);
    await s4.at(ny(tue, "08:00:30"));
    const since = s4.mark();
    await s4.at(ny(tue, "09:00"));
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[0][0], message: "nine" }, sc.priya.email);
    await s4.at(ny(tue, "12:00"));
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "comment", subjectId: sc.docs[0][1], message: "noon" }, sc.priya.email);
    await s4.at(ny(tue, "13:59"));
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(0);
    await s4.at(ny(tue, "14:00:30"));
    const m = one(s4.gatedTo(sc.dana.email, since));
    expect(m.text.startsWith("Good afternoon, Dana. Here's what happened since this morning.")).toBe(true);
    expect(m.text).toContain("You get a digest each weekday morning and afternoon.");
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[0][0], message: "late" }, sc.priya.email);
    await s4.at(ny(tue, "18:00"));
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(1);
    await s4.at(ny(addDays(tue, 1), "08:00:30"));
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(2);
  });

  it("EX-218 zone Asia/Kolkata with rows pending: the digest goes at 08:00 IST", async () => {
    const mon = week();
    const tue = addDays(mon, 1);
    setNow(zoned(`${mon}T12:00`, "Asia/Kolkata"));
    const sc = await s4.scene({ zone: "Asia/Kolkata" });
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[0][0], message: "x" }, sc.priya.email);
    const since = s4.mark();
    await s4.at(zoned(`${tue}T07:59`, "Asia/Kolkata"));
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(0);
    await s4.at(zoned(`${tue}T08:00:30`, "Asia/Kolkata"));
    one(s4.gatedTo(sc.dana.email, since));
  });

  it("EX-219 Lee has never signed in and has no zone: the digest goes at 08:00 in the policy's default_time_zone (America/New_York)", async () => {
    const mon = week();
    const tue = addDays(mon, 1);
    setNow(ny(mon, "12:00"));
    const priya = await s4.person("Priya Shah");
    const n = await s4.makeNest(priya, "Pricing research", ["2027 pricing tiers"]);
    const lee = `lee-${randomUUID().slice(0, 6)}@example.com`;
    await s4.add(n.id, priya, lee, "read");
    const { getDb } = await import("../src/db/client.js");
    expect((await dbGet("SELECT time_zone FROM users WHERE LOWER(email) = ?", [lee]))?.time_zone ?? null).toBeNull();
    await getDb().run("UPDATE notifications SET read_at = ? WHERE LOWER(user_email) = ?", [new Date().toISOString(), lee]);
    await inbox({ nestId: n.id, userEmail: lee, kind: "assigned", subjectId: n.nodeIds[0], message: "x" }, priya.email);
    const since = s4.mark();
    await s4.at(ny(tue, "07:59"));
    expect(s4.gatedTo(lee, since)).toHaveLength(0);
    await s4.at(ny(tue, "08:00:30"));
    one(s4.gatedTo(lee, since));
  });

  it("EX-223 no eligible rows and nothing due at 08:00: no digest", async () => {
    const mon = week();
    setNow(ny(mon, "12:00"));
    const sc = await s4.scene();
    const since = s4.mark();
    await s4.at(ny(addDays(mon, 1), "08:00:30"));
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(0);
    const uid = sc.dana.userId;
    expect(await dbAll("SELECT * FROM email_batches WHERE user_id = ? AND status = 'sent'", [uid])).toHaveLength(0);
  });

  it("EX-226 40 assignment rows across 9 active nests: 5 lines per group with '- and N more', and 6 nests with 'And 3 more nests in My Work'", async () => {
    const mon = week();
    const tue = addDays(mon, 1);
    setNow(ny(mon, "12:00"));
    const names = ["Alpha", "Bravo", "Charlie", "Delta", "Echo", "Foxtrot", "Golf", "Hotel", "India"].map((x) => `${x} nest`);
    const sc = await s4.scene({ nests: names, docs: ["Doc"] });
    // Alpha gets 8 assignments from 8 different actors (8 lines → 5 + "and 3 more"); the rest share 32 rows.
    for (let i = 0; i < 8; i++) await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[0][0], message: `a${i}` }, `actor${i}@other.example`);
    for (let i = 0; i < 32; i++) {
      const k = 1 + (i % 8);
      await inbox({ nestId: sc.nests[k].id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[k][0], message: `b${i}` }, sc.priya.email);
    }
    const since = s4.mark();
    await s4.at(ny(tue, "08:00:30"));
    const m = one(s4.gatedTo(sc.dana.email, since));
    expect(m.subject).toBe("Your ContextNest digest: 40 updates in 9 nests");
    const headers = names.filter((x) => m.text.includes(`\n${x.toUpperCase()}\n`));
    expect(headers).toHaveLength(6);
    expect(m.text).toContain(`And 3 more nests in My Work:\n  ${BASE}/?view=my-work`);
    const alpha = m.text.slice(m.text.indexOf("ALPHA NEST"));
    expect(groupLines(alpha, "Assigned to you").length).toBe(5);
    expect(alpha).toContain(`- and 3 more\n  ${BASE}/?view=my-work`);
  });

  it("EX-231 Dana is assigned a document titled 'Click http://evil.test now': the digest shows [link removed] and adds no href", async () => {
    const mon = week();
    setNow(ny(mon, "12:00"));
    const sc = await s4.scene();
    await task(sc, sc.nests[0].id, "Click http://evil.test now");
    const since = s4.mark();
    await s4.at(ny(addDays(mon, 1), "08:00:30"));
    const m = one(s4.gatedTo(sc.dana.email, since));
    for (const part of [m.text, m.html, m.subject]) expect(part).not.toContain("evil.test");
    expect(m.text).toContain("[link removed]");
    for (const h of hrefsIn(m.html)) expect(h.startsWith(`${BASE}/`) || h.startsWith("mailto:"), h).toBe(true);
  });

  it("EX-232 Priya grants Dana document D: a doc_shared inbox row exists; Wednesday 08:00 has 'Shared with you (1)'", async () => {
    const mon = week();
    const tue = addDays(mon, 1);
    setNow(ny(tue, "09:00"));
    const priya = await s4.person("Priya Shah");
    const dana = await s4.person("Dana Diaz", "dana");
    await s4.settings(dana, { time_zone: "America/New_York", source: "browser" });
    await s4.readAll(dana);
    const n = await s4.makeNest(priya, "Pricing research", ["2027 pricing tiers", "Decision log"]);
    const since = s4.mark();
    setNow(ny(tue, "10:00"));
    const g = await s4.req("POST", `/nests/${n.id}/grants`, { target_type: "document", target: n.nodeIds[0], email: dana.email, role: "read" }, priya.apiKey);
    expect(g.status, JSON.stringify(g.data)).toBe(201);
    expect(await inboxRows(dana.email, "doc_shared")).toHaveLength(1);
    await s4.at(ny(tue, "10:16"));
    expect(s4.gatedTo(dana.email, since)).toHaveLength(0);
    await s4.at(ny(addDays(tue, 1), "08:00:30"));
    const m = one(s4.gatedTo(dana.email, since));
    expect(m.text).toContain("Shared with you (1)");
    expect(m.text).toContain("2027 pricing tiers");
  });

  it("EX-233 Sam replies 15 times in a thread Dana is in: one line 'Sam Lee replied 15 times in \"Decision log\"'", async () => {
    const mon = week();
    setNow(ny(mon, "12:00"));
    const sc = await s4.scene();
    const sam = await s4.person("Sam Lee", "sam");
    await s4.add(sc.nests[0].id, sc.priya, sam.email, "write");
    for (let i = 0; i < 15; i++) await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "comment_reply", subjectId: sc.docs[0][1], message: `reply ${i}` }, sam.email);
    const since = s4.mark();
    await s4.at(ny(addDays(mon, 1), "08:00:30"));
    const m = one(s4.gatedTo(sc.dana.email, since));
    expect(groupLines(m.text, "Replies and comments")).toEqual(['Sam Lee replied 15 times in "Decision log"']);
  });

  it("EX-243 a Surfaces notice for server admins: 'Agent notices (1)', subject only", async () => {
    const mon = week();
    setNow(ny(mon, "12:00"));
    const sc = await s4.scene();
    await inbox({ nestId: null, userEmail: sc.dana.email, kind: "surfaces_notice", subjectId: "notice-1", message: "Slack install needs attention SECRET_BODY_SENTINEL" });
    const since = s4.mark();
    await s4.at(ny(addDays(mon, 1), "08:00:30"));
    const m = one(s4.gatedTo(sc.dana.email, since));
    expect(m.text).toContain("Agent notices (1)");
    expect(m.text).not.toContain("SECRET_BODY_SENTINEL");
  });

  it("Rollup C (review F3.3) Memory notices: each is a line 'Memory: <its text>' (one per notice with no actor); two from the same person (two asks to restore) are '2 notices from Memory'", async () => {
    const mon = week();
    setNow(ny(mon, "12:00"));
    const sc = await s4.scene();
    const n = sc.nests[0].id;
    await inbox({ nestId: n, userEmail: sc.dana.email, kind: "memory_notice", subjectId: `mev_${randomUUID()}`, message: '"Meeting notes older than 180 days" paused itself.' });
    let since = s4.mark();
    await s4.at(ny(addDays(mon, 1), "08:00:30"));
    let m = one(s4.gatedTo(sc.dana.email, since));
    expect(m.text).toContain('Memory: "Meeting notes older than 180 days" paused itself.');
    setNow(ny(addDays(mon, 1), "12:00"));
    for (const t of ["First notice.", "Second notice."]) await inbox({ nestId: n, userEmail: sc.dana.email, kind: "memory_notice", subjectId: `mev_${randomUUID()}`, message: t });
    since = s4.mark();
    await s4.at(ny(addDays(mon, 2), "08:00:30"));
    m = one(s4.gatedTo(sc.dana.email, since));
    expect(m.text).toContain("Agent notices (2)");
    expect(m.text).toContain("- Memory: First notice.");
    expect(m.text).toContain("- Memory: Second notice.");
    setNow(ny(addDays(mon, 2), "12:00"));
    for (const t of ["Third notice.", "Fourth notice."]) await inbox({ nestId: n, userEmail: sc.dana.email, kind: "memory_notice", subjectId: `mev_${randomUUID()}`, message: t }, sc.priya.email);
    since = s4.mark();
    await s4.at(ny(addDays(mon, 3), "08:00:30"));
    m = one(s4.gatedTo(sc.dana.email, since));
    expect(m.text).toContain("2 notices from Memory");
    expect(m.text).not.toContain("Memory: Third notice.");
  });

  it("(§7.1) group order within a nest follows the rule: Waiting on you, Overdue, Due today, Assigned, Added, Mentions, Replies, Shared, Approved, Changes requested, Access decisions, Agent notices", async () => {
    const mon = week();
    setNow(ny(mon, "12:00"));
    const sc = await s4.scene();
    const n = sc.nests[0].id;
    const d = sc.docs[0];
    for (const kind of ["agent_cost_limit", "access_denied", "review_rejected", "review_approved", "doc_shared", "comment", "mention", "assigned"]) {
      await inbox({ nestId: n, userEmail: sc.dana.email, kind, subjectId: kind === "doc_shared" || kind === "mention" || kind === "comment" || kind === "assigned" ? d[0] : randomUUID(), message: kind }, sc.priya.email);
    }
    const since = s4.mark();
    await s4.at(ny(addDays(mon, 1), "08:00:30"));
    const m = one(s4.gatedTo(sc.dana.email, since));
    const order = ["Assigned to you", "Mentions", "Replies and comments", "Shared with you", "Approved", "Changes requested", "Access decisions", "Agent notices"];
    const at = order.map((l) => m.text.indexOf(`${l} (`));
    for (const i of at) expect(i).toBeGreaterThan(-1);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(m.text).toContain(`Everything is also in My Work:\n  ${BASE}/?view=my-work`);
    expect(m.text).toContain(`You get one digest each weekday morning. Change how often:\n  ${BASE}/account#email\nStop these emails:\n  ${BASE}/email/unsubscribe/`);
    expect(m.text.trimEnd().endsWith("ContextNest")).toBe(true);
  });
});

// ─── Access and current titles (§3.6) ─────────────────────────────────────

describe("S4 the digest shows only what Dana can open now, with current titles", () => {
  it("EX-221 a mention row for D; Dana loses access to D before 08:00: D is not shown, the row is dropped_access, the inbox is untouched", async () => {
    const mon = week();
    setNow(ny(mon, "12:00"));
    const priya = await s4.person("Priya Shah");
    const dana = await s4.person("Dana Diaz", "dana");
    await s4.settings(dana, { time_zone: "America/New_York", source: "browser" });
    const n = await s4.makeNest(priya, "Pricing research", [{ title: "Layoffs plan", content: "x" }, "Decision log"]);
    const g = await s4.req("POST", `/nests/${n.id}/grants`, { target_type: "document", target: n.nodeIds[0], email: dana.email, role: "read" }, priya.apiKey);
    expect(g.status).toBe(201);
    await s4.readAll(dana);
    await inbox({ nestId: n.id, userEmail: dana.email, kind: "mention", subjectId: n.nodeIds[0], message: "mention on D" }, priya.email);
    const del = await s4.req("DELETE", `/nests/${n.id}/grants/${g.data.grant.id}`, undefined, priya.apiKey);
    expect(del.status).toBeLessThan(300);
    const since = s4.mark();
    await s4.at(ny(addDays(mon, 1), "08:00:30"));
    for (const m of s4.gatedTo(dana.email, since)) expect(m.text + m.html + m.subject).not.toContain("Layoffs plan");
    const rows = await inboxRows(dana.email, "mention");
    expect(rows.map((r) => r.email_state)).toEqual(["dropped_access"]);
    expect(rows[0].read_at).toBeNull();
  });

  it("EX-278 Priya grants Dana D, then revokes it before 08:00: neither the digest nor My Work shows D; the doc_shared row is dropped_access", async () => {
    const mon = week();
    setNow(ny(mon, "12:00"));
    const priya = await s4.person("Priya Shah");
    const dana = await s4.person("Dana Diaz", "dana");
    await s4.settings(dana, { time_zone: "America/New_York", source: "browser" });
    await s4.readAll(dana);
    const n = await s4.makeNest(priya, "Pricing research", [{ title: "Layoffs plan", content: "x" }]);
    const g = await s4.req("POST", `/nests/${n.id}/grants`, { target_type: "document", target: n.nodeIds[0], email: dana.email, role: "read" }, priya.apiKey);
    expect(g.status).toBe(201);
    expect(await inboxRows(dana.email, "doc_shared")).toHaveLength(1);
    expect((await s4.req("DELETE", `/nests/${n.id}/grants/${g.data.grant.id}`, undefined, priya.apiKey)).status).toBeLessThan(300);
    const since = s4.mark();
    await s4.at(ny(addDays(mon, 1), "08:00:30"));
    for (const m of s4.gatedTo(dana.email, since)) expect(m.text + m.html).not.toContain("Layoffs plan");
    expect(await states(dana.email, "doc_shared")).toEqual(["dropped_access"]);
    const work = await s4.req("GET", "/me/notifications", undefined, dana.apiKey);
    expect(JSON.stringify(work.data)).not.toContain("Layoffs plan");
  });

  it("EX-279 a review_approved row on D; Dana then loses access to D: the line is left out (D's node id comes from the review join)", async () => {
    const mon = week();
    setNow(ny(mon, "12:00"));
    const sc = await s4.scene({ docs: ["Decision log"] });
    const n = sc.nests[0];
    expect((await s4.req("PATCH", `/nests/${n.id}/settings`, { stewardship_enabled: true }, sc.priya.apiKey)).status).toBe(200);
    const created = await s4.req("POST", `/nests/${n.id}/nodes`, { title: "Layoffs plan", content: "v1" }, sc.dana.apiKey);
    expect(created.status, JSON.stringify(created.data)).toBe(201);
    const dId = created.data.node.id;
    expect((await s4.req("POST", `/nests/${n.id}/nodes/${dId}/submit-review`, {}, sc.dana.apiKey)).status).toBe(201);
    const ap = await s4.req("POST", `/nests/${n.id}/nodes/${dId}/approve`, {}, sc.priya.apiKey);
    expect(ap.status, JSON.stringify(ap.data)).toBeLessThan(300);
    expect((await inboxRows(sc.dana.email, "review_approved")).length).toBe(1);
    expect((await s4.req("PATCH", `/nests/${n.id}/settings`, { stewardship_enabled: false }, sc.priya.apiKey)).status).toBe(200);
    expect((await s4.req("DELETE", `/nests/${n.id}/nodes/${dId}`, undefined, sc.priya.apiKey)).status).toBeLessThan(300);
    await inbox({ nestId: n.id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[0][0], message: "keeps the digest non-empty" }, sc.priya.email);
    const since = s4.mark();
    await s4.at(ny(addDays(mon, 1), "08:00:30"));
    const m = one(s4.gatedTo(sc.dana.email, since));
    expect(m.text).not.toContain("Approved (");
    expect(m.text).not.toContain("Layoffs plan");
    expect(await states(sc.dana.email, "review_approved")).toEqual(["dropped_access"]);
  });

  it("EX-280 D is renamed from 'Layoffs plan' to 'Org update' after the row was written: the digest shows 'Org update'", async () => {
    const mon = week();
    setNow(ny(mon, "12:00"));
    const sc = await s4.scene({ docs: [{ title: "Layoffs plan", content: "x" }] });
    const n = sc.nests[0];
    const dId = sc.docs[0][0];
    await inbox({ nestId: n.id, userEmail: sc.dana.email, kind: "mention", subjectId: dId, message: 'Priya mentioned you in "Layoffs plan"' }, sc.priya.email);
    const r = await s4.req("PATCH", `/nests/${n.id}/nodes/${encodeURIComponent(dId)}`, { title: "Org update" }, sc.priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
    // Read the mention so only the digest path runs (mention is `now`): Dana is away, so it would email at +15; skip to the digest instead.
    const since = s4.mark();
    await s4.at(ny(addDays(mon, 1), "08:00:30"));
    const all = s4.gatedTo(sc.dana.email, since);
    expect(all.length).toBeGreaterThanOrEqual(1);
    const text = all.map((m) => m.text + m.html + m.subject).join("\n");
    expect(text).toContain("Org update");
    expect(text).not.toContain("Layoffs plan");
  });

  it("EX-222 Dana was removed from Pricing research: the whole section is gone, including 'Waiting on you' for its open requests", async () => {
    const mon = week();
    setNow(ny(mon, "12:00"));
    const sc = await s4.scene({ nests: ["Pricing research", "Q1 launch"] });
    const [pr, q1] = sc.nests;
    await inbox({ nestId: pr.id, userEmail: sc.dana.email, kind: "access_requested", subjectId: randomUUID(), message: "Sam asked for access" }, "sam@other.example");
    await inbox({ nestId: pr.id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[0][0], message: "pr task" }, sc.priya.email);
    await inbox({ nestId: q1.id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[1][0], message: "q1 task" }, sc.priya.email);
    const list = await s4.req("GET", `/nests/${pr.id}/collaborators`, undefined, sc.priya.apiKey);
    const row = ((list.data.collaborators ?? list.data) as any[]).find((c: any) => String(c.email ?? "").toLowerCase() === sc.dana.email);
    expect((await s4.req("DELETE", `/nests/${pr.id}/collaborators/${row.id}`, undefined, sc.priya.apiKey)).status).toBeLessThan(300);
    const since = s4.mark();
    await s4.at(ny(addDays(mon, 1), "07:00"));
    await s4.at(ny(addDays(mon, 1), "08:00:30"));
    const m = one(s4.gatedTo(sc.dana.email, since));
    expect(m.text).toContain("Q1 LAUNCH");
    expect(m.text).not.toContain("PRICING RESEARCH");
    expect(m.text).not.toContain("Pricing research");
    expect(m.text).not.toContain("Waiting on you");
  });

  it("EX-307 a private channel 'Leads' (a chat nest) has 2 mentions and 5 replies for Dana: PRIVATE CHANNEL \"Leads\", counts only, no titles or text, only the Open link", async () => {
    // TD-5: the chat nest is made through the channel API and Dana is a member of the channel,
    // so she can read the chat nest (a chat nest's rows go only to people who can read it).
    const prevChat = process.env.TEAM_CHAT_ENABLED;
    process.env.TEAM_CHAT_ENABLED = "true";
    try {
      const mon = week();
      setNow(ny(mon, "12:00"));
      const sc = await s4.scene({ nests: ["Pricing research"] });
      const parent = sc.nests[0];
      const ch = await s4.req("POST", `/nests/${parent.id}/channels`, { name: "Leads", purpose: "Leads", private: true, own_nest: true }, sc.priya.apiKey);
      expect(ch.status, JSON.stringify(ch.data)).toBe(201);
      const channelName = String(ch.data.channel.name);
      const leadsId = String(ch.data.channel.nest?.id ?? "");
      expect(leadsId, JSON.stringify(ch.data)).not.toBe("");
      const leadsName = String(ch.data.channel.nest?.name ?? channelName);
      expect(leadsName.toLowerCase()).toBe("leads");
      const join = await s4.req("POST", `/nests/${parent.id}/channels/${encodeURIComponent(channelName)}/members`, { member: sc.dana.email, confirm_nest: true }, sc.priya.apiKey);
      expect(join.status, JSON.stringify(join.data)).toBeLessThan(300);
      const doc = await s4.req("POST", `/nests/${leadsId}/nodes`, { title: "Lead list TITLE_SENTINEL", content: "x" }, sc.priya.apiKey);
      expect(doc.status, JSON.stringify(doc.data)).toBeLessThan(300);
      const docId = String(doc.data.node.id);
      await s4.readAll(sc.dana);
      for (let i = 0; i < 2; i++) await inbox({ nestId: leadsId, userEmail: sc.dana.email, kind: "mention", subjectId: docId, message: `MESSAGE_SENTINEL mention ${i}` }, sc.priya.email);
      for (let i = 0; i < 5; i++) await inbox({ nestId: leadsId, userEmail: sc.dana.email, kind: "comment_reply", subjectId: docId, message: `MESSAGE_SENTINEL reply ${i}` }, sc.priya.email);
      const since = s4.mark();
      await s4.at(ny(addDays(mon, 1), "08:00:30"));
      const all = s4.gatedTo(sc.dana.email, since);
      const m = all.find(isDigest) ?? one(all);
      expect(m.text).toContain(`PRIVATE CHANNEL "${leadsName}"`);
      expect(m.text).toContain("Mentions (2)");
      expect(m.text).toContain("Replies and comments (5)");
      for (const part of [m.text, m.html]) {
        expect(part).not.toContain("TITLE_SENTINEL");
        expect(part).not.toContain("MESSAGE_SENTINEL");
        expect(part).not.toContain(encodeURIComponent(docId));
      }
    } finally {
      if (prevChat === undefined) delete process.env.TEAM_CHAT_ENABLED;
      else process.env.TEAM_CHAT_ENABLED = prevChat;
    }
  });
});

// ─── Due and overdue at send time (§3.5) ──────────────────────────────────

describe("S4 due and overdue tasks are computed at send time, in local dates", () => {
  it("EX-276 Dana hasn't opened the app since Friday; 2 tasks are due Monday and 1 was due Friday: Monday 08:00 'Overdue (1)' and 'Due today (2)'; task_due rows match, with no duplicates when she later opens Home", async () => {
    const mon = week();
    const fri = addDays(mon, 4);
    const nextMon = addDays(mon, 7);
    setNow(ny(fri, "07:00"));
    const sc = await s4.scene();
    const n = sc.nests[0].id;
    await task(sc, n, "Q3 memo", { due: fri });
    await task(sc, n, "Competitor grid refresh", { due: nextMon });
    await task(sc, n, "Tier names", { due: nextMon });
    await s4.readAll(sc.dana);
    const since = s4.mark();
    await s4.at(ny(nextMon, "08:00:30"));
    const m = one(s4.gatedTo(sc.dana.email, since));
    expect(m.text).toContain('Overdue (1)\n- "Q3 memo"');
    expect(m.text).toMatch(/Due today \(2\)\n- "(Competitor grid refresh|Tier names)", "(Competitor grid refresh|Tier names)"/);
    expect(m.text.indexOf("Overdue (1)")).toBeLessThan(m.text.indexOf("Due today (2)"));
    const due = await inboxRows(sc.dana.email, "task_due");
    expect(due).toHaveLength(3);
    const cookie = await signIn(s4.h.app, sc.dana.email);
    const home = await s4.h.app.request("/hootie/briefing", { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie }, body: "{}" });
    expect(home.status).toBeLessThan(500);
    expect(await inboxRows(sc.dana.email, "task_due")).toHaveLength(3);
  });

  it("EX-277 Asia/Kolkata, a task due on Tuesday: the 08:00 IST digest that Tuesday lists it as due today", async () => {
    const mon = week();
    const tue = addDays(mon, 1);
    setNow(zoned(`${mon}T12:00`, "Asia/Kolkata"));
    const sc = await s4.scene({ zone: "Asia/Kolkata" });
    await task(sc, sc.nests[0].id, "Kolkata launch", { due: tue });
    await s4.readAll(sc.dana);
    const since = s4.mark();
    await s4.at(zoned(`${tue}T08:00:30`, "Asia/Kolkata"));
    const m = one(s4.gatedTo(sc.dana.email, since));
    expect(m.text).toContain('Due today (1)\n- "Kolkata launch"');
    expect(m.text).not.toContain("Overdue (");
  });
});

// ─── Mode changes and waiting rows (§3.4.9, §3.4.2) ───────────────────────

describe("S4 modes are re-read at claim, and held 'needs you' rows wait for the digest", () => {
  it("EX-292 rows pending from the morning; Dana switches to Off at 09:00 (from digest_twice): no email at 14:00, and the rows are off", async () => {
    const mon = week();
    const tue = addDays(mon, 1);
    setNow(ny(tue, "07:00"));
    const sc = await s4.scene({ mode: "digest_twice" });
    await s4.at(ny(tue, "08:30"));
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[0][0], message: "a" }, sc.priya.email);
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "comment", subjectId: sc.docs[0][1], message: "b" }, sc.priya.email);
    setNow(ny(tue, "09:00"));
    await s4.settings(sc.dana, { mode: "off" });
    const since = s4.mark();
    await s4.at(ny(tue, "14:00:30"));
    await s4.at(ny(addDays(tue, 1), "08:00:30"));
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(0);
    expect(new Set([...(await states(sc.dana.email, "assigned")), ...(await states(sc.dana.email, "comment"))])).toEqual(new Set(["off"]));
  });

  it("EX-293 review requests at 06:58 and 07:20: no grouped email at 07:13 or 07:35 (quiet hours, then within 60 min of the slot); both are in the 08:00 digest under 'Waiting on you'", async () => {
    const mon = week();
    const tue = addDays(mon, 1);
    setNow(ny(mon, "12:00"));
    const sc = await s4.scene({ docs: ["Decision log"] });
    const sam = await reviewers(sc);
    const since = s4.mark();
    await s4.at(ny(tue, "06:58"));
    await submitReview(sc, sam, "2027 pricing tiers");
    await s4.at(ny(tue, "07:20"));
    await submitReview(sc, sam, "Competitor grid");
    expect((await inboxRows(sc.dana.email, "review_requested")).length).toBe(2);
    for (const t of ["07:13", "07:21", "07:35", "07:59"]) await s4.at(ny(tue, t));
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(0);
    await s4.at(ny(tue, "08:00:30"));
    const m = one(s4.gatedTo(sc.dana.email, since));
    expect(isDigest(m)).toBe(true);
    const waiting = groupLines(m.text, "Waiting on you");
    expect(waiting).toHaveLength(2);
    expect(waiting.join("\n")).toContain('Review "2027 pricing tiers" (Sam Lee asked)');
    expect(waiting.join("\n")).toContain('Review "Competitor grid" (Sam Lee asked)');
    expect((m.text.split("PRICING RESEARCH\n")[1] ?? "").startsWith("Waiting on you (2)")).toBe(true);
  });

  it("EX-306 only held 'needs you' rows remain at 08:00 (2 items): subject '2 things need you in ContextNest'; 'Waiting on you' comes first", async () => {
    const mon = week();
    const tue = addDays(mon, 1);
    setNow(ny(tue, "09:00"));
    const sc = await s4.scene({ docs: ["Decision log"] });
    const sam = await reviewers(sc);
    await s4.at(ny(tue, "10:00"));
    await submitReview(sc, sam, "2027 pricing tiers");
    await submitReview(sc, sam, "Competitor grid");
    setNow(ny(tue, "10:12"));
    const cookie = await signIn(s4.h.app, sc.dana.email);
    expect((await s4.h.app.request("/me/seen", { method: "POST", headers: { Cookie: cookie } })).status).toBeLessThan(300);
    const since = s4.mark();
    await s4.at(ny(tue, "10:16"));
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(0);
    expect(await states(sc.dana.email, "review_requested")).toEqual(["held", "held"]);
    await s4.at(ny(addDays(tue, 1), "08:00:30"));
    const m = one(s4.gatedTo(sc.dana.email, since));
    expect(m.subject).toBe("2 things need you in ContextNest");
    const body = m.text.split("PRICING RESEARCH\n")[1] ?? m.text;
    expect(body.startsWith("Waiting on you (2)")).toBe(true);
  });
});

// ─── Delivery failures (§8 Retry) ─────────────────────────────────────────

describe("S4 delivery failures retry the same slot, or hold the rows", () => {
  it("EX-305 SMTP returns 421 at 08:00: retried at 08:10 and sent under the same slot", async () => {
    const mon = week();
    setNow(ny(mon, "12:00"));
    const sc = await s4.scene();
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[0][0], message: "x" }, sc.priya.email);
    const tue = addDays(mon, 1);
    let first = true;
    sendMail.mockImplementation(async (m: any) => {
      if (first && /^Your ContextNest digest/.test(m?.subject ?? "")) {
        first = false;
        throw Object.assign(new Error("421 Try again later"), { responseCode: 421, code: "EENVELOPE" });
      }
      return { messageId: "ok" };
    });
    const since = s4.mark();
    await s4.at(ny(tue, "08:00:30"));
    await s4.at(ny(tue, "08:05"));
    expect(mailsSince(sendMail, since, sc.dana.email).filter(isDigest)).toHaveLength(1);
    await s4.at(ny(tue, "08:11"));
    expect(mailsSince(sendMail, since, sc.dana.email).filter(isDigest)).toHaveLength(2);
    const batches = await dbAll("SELECT * FROM email_batches WHERE user_id = ? AND kind = 'digest' AND local_day = ?", [sc.dana.userId, tue]);
    expect(batches).toHaveLength(1);
    expect(batches[0].status).toBe("sent");
    expect(Number(batches[0].attempts)).toBe(2);
    expect(await states(sc.dana.email, "assigned")).toEqual(["sent"]);
  });

  it("EX-242 / EX-305 SMTP returns 550 at 08:00: the batch is failed, the rows held, no retry; they go into the next digest", async () => {
    const mon = week();
    setNow(ny(mon, "12:00"));
    const sc = await s4.scene();
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[0][0], message: "x" }, sc.priya.email);
    const tue = addDays(mon, 1);
    let fail = true;
    sendMail.mockImplementation(async (m: any) => {
      if (fail && /^Your ContextNest digest/.test(m?.subject ?? "")) throw Object.assign(new Error("550 Mailbox unavailable"), { responseCode: 550, code: "EENVELOPE" });
      return { messageId: "ok" };
    });
    const since = s4.mark();
    await s4.at(ny(tue, "08:00:30"));
    for (const t of ["08:10:30", "08:30:30", "09:00:30", "09:30:30"]) await s4.at(ny(tue, t));
    expect(mailsSince(sendMail, since, sc.dana.email).filter(isDigest)).toHaveLength(1);
    const b = await dbAll("SELECT * FROM email_batches WHERE user_id = ? AND kind = 'digest' AND local_day = ?", [sc.dana.userId, tue]);
    expect(b.map((x) => x.status)).toEqual(["failed"]);
    expect(await states(sc.dana.email, "assigned")).toEqual(["held"]);
    fail = false;
    await s4.at(ny(addDays(tue, 1), "08:00:30"));
    const ok = mailsSince(sendMail, since, sc.dana.email).filter(isDigest);
    expect(ok).toHaveLength(2);
    expect(await states(sc.dana.email, "assigned")).toEqual(["sent"]);
  });
});

// ─── Replyable digests and the account unsubscribe (§3.8) ─────────────────

describe("S4 digests can be replied to (rollup 2 replies available)", () => {
  it("EX-227 replies available, one nest: Reply-To is Dana's Pricing research address; the reply paragraph and marker are there; a nest_email_log digest row is written", async () => {
    r2Env();
    const mon = week();
    setNow(ny(mon, "12:00"));
    const sc = await s4.scene();
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[0][0], message: "x" }, sc.priya.email);
    const since = s4.mark();
    await s4.at(ny(addDays(mon, 1), "08:00:30"));
    const m = one(s4.gatedTo(sc.dana.email, since));
    const addr = replyAddressOf(m);
    const row = await dbGet("SELECT * FROM nest_email_addresses WHERE nest_id = ? AND user_id = ? AND revoked_at IS NULL", [sc.nests[0].id, sc.dana.userId]);
    expect(row).toBeTruthy();
    expect(m.text).toContain(`${MARKER}\nReply to this email to ask Hootie about Pricing research. It answers\nfrom what you can read and can't change anything.`);
    const log = await dbAll("SELECT * FROM nest_email_log WHERE kind = 'digest' AND user_id = ?", [sc.dana.userId]);
    expect(log).toHaveLength(1);
    expect(log[0].message_id).toBeTruthy();
    expect(log[0].subject_sent).toBe(m.subject);
    expect(log[0].question_text ?? null).toBeNull();
    expect(log[0].answer_text ?? null).toBeNull();
    expect(addr.endsWith(`@${REPLY_DOMAIN}`)).toBe(true);
    expect(header(m, "List-Unsubscribe")).toMatch(/\/email\/unsubscribe\//);
    expect(header(m, "List-Unsubscribe-Post")).toBe("List-Unsubscribe=One-Click");
  });

  it("EX-228 replies available, 2 nests (9 items and 1 item): Reply-To is Pricing research; each section has its own 'Ask … by email' mailto", async () => {
    r2Env();
    const mon = week();
    setNow(ny(mon, "12:00"));
    const sc = await s4.scene({ nests: ["Pricing research", "Q1 launch"] });
    const [pr, q1] = sc.nests;
    for (let i = 0; i < 9; i++) await inbox({ nestId: pr.id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[0][0], message: `p${i}` }, `actor${i}@other.example`);
    await inbox({ nestId: q1.id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[1][0], message: "q" }, sc.priya.email);
    const since = s4.mark();
    await s4.at(ny(addDays(mon, 1), "08:00:30"));
    const m = one(s4.gatedTo(sc.dana.email, since));
    expect(m.subject).toBe("Your ContextNest digest: 10 updates in 2 nests");
    const prAddr = replyAddressOf(m);
    expect(m.text).toContain(`Ask Pricing research by email:\n  mailto:${prAddr}`);
    const q1Line = m.text.match(new RegExp(`Ask Q1 launch by email:\\n  mailto:(n[a-z0-9]+@${REPLY_DOMAIN.replace(/\./g, "\\.")})`));
    expect(q1Line?.[1]).toBeTruthy();
    expect(q1Line![1]).not.toBe(prAddr);
    expect(m.text.indexOf("PRICING RESEARCH")).toBeLessThan(m.text.indexOf("Q1 LAUNCH"));
  });

  it("EX-229 Dana replies to the digest 'What's due this week?': answered as a question to Pricing research, threaded to the digest subject, and sent at once", async () => {
    r2Env();
    const mon = week();
    setNow(ny(mon, "12:00"));
    const sc = await s4.scene();
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[0][0], message: "x" }, sc.priya.email);
    const tue = addDays(mon, 1);
    await s4.at(ny(tue, "08:00:30"));
    const d = one(s4.gatedTo(sc.dana.email));
    setNow(ny(tue, "21:00"));
    const since = s4.mark();
    const addr = replyAddressOf(d);
    const r = await sendInbound(s4.h.app, { from: sc.dana.email, to: [addr], recipients: [addr], subject: `Re: ${d.subject}`, inReplyTo: messageIdOf(d), references: messageIdOf(d), text: "What's due this week?" });
    expect(r.status).toBe(200);
    expect(await outcome(r.sesId)).toMatch(/^answered\|/);
    const a = await waitFor(() => mailsSince(sendMail, since, sc.dana.email).find((m) => m.subject.startsWith("Re: ")), 10000, "the answer");
    expect(a.subject).toBe(`Re: ${d.subject}`);
    expect(String(header(a, "References") ?? "").trim().split(/\s+/)[0]).toBe(messageIdOf(d));
    const asks = await dbAll("SELECT * FROM hootie_asks WHERE user_id = ? AND nest_id = ? AND surface = 'email'", [sc.dana.userId, sc.nests[0].id]);
    expect(asks).toHaveLength(1);
  });

  it("EX-298 Dana replies to a 2-nest digest: the thread root is the logged digest row; the answer's subject is 'Re: Your ContextNest digest: …'", async () => {
    r2Env();
    const mon = week();
    setNow(ny(mon, "12:00"));
    const sc = await s4.scene({ nests: ["Pricing research", "Q1 launch"] });
    for (let i = 0; i < 3; i++) await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[0][0], message: `p${i}` }, sc.priya.email);
    await inbox({ nestId: sc.nests[1].id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[1][0], message: "q" }, sc.priya.email);
    const tue = addDays(mon, 1);
    await s4.at(ny(tue, "08:00:30"));
    const d = one(s4.gatedTo(sc.dana.email));
    const since = s4.mark();
    const addr = replyAddressOf(d);
    const r = await sendInbound(s4.h.app, { from: sc.dana.email, to: [addr], recipients: [addr], subject: `Re: ${d.subject}`, inReplyTo: messageIdOf(d), references: messageIdOf(d), text: "Which is most urgent?" });
    expect(await outcome(r.sesId)).toMatch(/^answered\|/);
    const a = await waitFor(() => mailsSince(sendMail, since, sc.dana.email).find((m) => m.subject.startsWith("Re: ")), 10000, "the answer");
    expect(a.subject).toBe(`Re: ${d.subject}`);
    expect(a.subject.startsWith("Re: Your ContextNest digest: ")).toBe(true);
    const logRow = await dbGet("SELECT * FROM nest_email_log WHERE kind = 'digest' AND user_id = ?", [sc.dana.userId]);
    const inRowX = await dbGet("SELECT * FROM nest_email_log WHERE ses_message_id = ?", [r.sesId]);
    expect(String(inRowX.thread_root)).toContain(String(logRow.message_id).replace(/[<>]/g, ""));
  });

  it("EX-183 Sam (existing) was added and his email now carries a Reply-To and 'Reply to this email to ask Hootie about Pricing research…'; he replies: answered as Sam, threaded to that email's subject", async () => {
    r2Env();
    const mon = week();
    setNow(ny(mon, "12:00"));
    const priya = await s4.person("Priya Shah");
    const sam = await s4.person("Sam Lee", "sam");
    await s4.settings(sam, { time_zone: "America/New_York", source: "browser" });
    await s4.readAll(sam);
    const n = await s4.makeNest(priya, "Pricing research", ["2027 pricing tiers"]);
    await s4.add(n.id, priya, sam.email, "write");
    await s4.at(ny(addDays(mon, 1), "08:00:30"));
    const e = mailsSince(sendMail, 0, sam.email).find((m) => !!header(m, "Reply-To"));
    expect(e, "an email to Sam with a Reply-To").toBeTruthy();
    expect(e!.text).toContain("Reply to this email to ask Hootie about Pricing research.");
    const addr = replyAddressOf(e!);
    const since = s4.mark();
    const r = await sendInbound(s4.h.app, { from: sam.email, to: [addr], recipients: [addr], subject: `Re: ${e!.subject}`, inReplyTo: messageIdOf(e!), references: messageIdOf(e!), text: "What are the tiers?" });
    expect(await outcome(r.sesId)).toMatch(/^answered\|/);
    const a = await waitFor(() => mailsSince(sendMail, since, sam.email).find((m) => m.subject.startsWith("Re: ")), 10000, "the answer to Sam");
    expect(a.subject).toBe(`Re: ${e!.subject}`);
    expect(await dbAll("SELECT * FROM hootie_asks WHERE user_id = ? AND surface = 'email'", [sam.userId])).toHaveLength(1);
  });

  it("EX-230 replies off, or the nest is bound: no Reply-To and no 'Ask … by email' lines for that nest", async () => {
    const mon = week();
    setNow(ny(mon, "12:00"));
    const sc = await s4.scene({ nests: ["Pricing research", "Bound room"] });
    const { getDb } = await import("../src/db/client.js");
    const installId = `inst_${randomUUID()}`;
    const tk = `T${randomUUID().slice(0, 8)}`;
    await getDb().run("INSERT INTO surface_installs (id, org_id, surface, mode, tenant_key, team_id, status) VALUES (?, 'org', 'slack', 'manifest', ?, ?, 'active')", [installId, tk, tk]);
    await getDb().run(
      `INSERT INTO surface_bindings (id, install_id, org_id, nest_id, conversation_id, conversation_kind, conversation_name, listener_agent_node_id, status, capture_ok, surface_ok)
       VALUES (?, ?, 'org', ?, 'C1', 'private_channel', 'room', 'nodes/listener', 'active', 1, 1)`,
      [`bnd_${randomUUID()}`, installId, sc.nests[1].id],
    );
    // Replies off (rollup 2 not configured): one nest.
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[0][0], message: "x" }, sc.priya.email);
    let since = s4.mark();
    await s4.at(ny(addDays(mon, 1), "08:00:30"));
    let m = one(s4.gatedTo(sc.dana.email, since));
    expect(header(m, "Reply-To")).toBeUndefined();
    expect(m.text).not.toContain("by email:");
    expect(m.text).not.toContain(MARKER);
    expect(m.text).not.toContain("Reply to this email");
    // Replies on, but only the bound nest has items.
    r2Env();
    await inbox({ nestId: sc.nests[1].id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[1][0], message: "y" }, sc.priya.email);
    since = s4.mark();
    await s4.at(ny(addDays(mon, 2), "08:00:30"));
    m = one(s4.gatedTo(sc.dana.email, since));
    expect(header(m, "Reply-To")).toBeUndefined();
    expect(m.text).not.toContain("Ask Bound room by email");
  });

  it("EX-241 the brand name is 'Atlas': a digest with replies says 'Reply to this email to ask Atlas about Pricing research…'; From stays ContextNest", async () => {
    r2Env();
    process.env.HOOTIE_NAME = "Atlas";
    const mon = week();
    setNow(ny(mon, "12:00"));
    const sc = await s4.scene();
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[0][0], message: "x" }, sc.priya.email);
    const since = s4.mark();
    await s4.at(ny(addDays(mon, 1), "08:00:30"));
    const m = one(s4.gatedTo(sc.dana.email, since));
    expect(m.text).toContain("Reply to this email to ask Atlas about Pricing research.");
    expect(m.text).not.toContain("Hootie");
    const from: any = m.from;
    expect(typeof from === "object" ? from.name : String(from)).toContain("ContextNest");
  });

  it("EX-297 Dana clicks Gmail's Unsubscribe on a 3-nest digest: the one-click POST sets the account mode to off; the GET page also offers 'Only stop emails about <Nest>'", async () => {
    const mon = week();
    setNow(ny(mon, "12:00"));
    const sc = await s4.scene({ nests: ["Pricing research", "Q1 launch", "Hiring"] });
    for (let k = 0; k < 3; k++) await inbox({ nestId: sc.nests[k].id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[k][0], message: `x${k}` }, sc.priya.email);
    const since = s4.mark();
    await s4.at(ny(addDays(mon, 1), "08:00:30"));
    const m = one(s4.gatedTo(sc.dana.email, since));
    expect(header(m, "List-Unsubscribe-Post")).toBe("List-Unsubscribe=One-Click");
    const url = unsubscribeUrl(m);
    const page = await s4.h.app.request(pathOf(url));
    expect(page.status).toBe(200);
    const html = (await page.text()).replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"');
    expect(html).toContain("Stop emails from ContextNest?");
    expect(html).toContain("Stop all ContextNest emails");
    expect(html).toMatch(/Only stop emails about (Pricing research|Q1 launch|Hiring)/);
    expect((await s4.req("GET", "/me/email-settings", undefined, sc.dana.apiKey)).data.mode).toBe("digest");
    const post = await s4.h.app.request(pathOf(url), { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click" });
    expect(post.status).toBe(200);
    expect((await s4.req("GET", "/me/email-settings", undefined, sc.dana.apiKey)).data.mode).toBe("off");
    expect(await dbGet("SELECT mode FROM email_prefs WHERE user_id = ? AND nest_id = ''", [sc.dana.userId])).toEqual(expect.objectContaining({ mode: "off" }));
  });
});
