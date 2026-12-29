/**
 * Email a nest, rollup 2: regressions for the s14 independent walk's six
 * MINOR defects (run/s14-r2-eval/eval.md, D1–D6) and its note on the empty
 * "needs you" batch at a digest slot.
 *
 * One server (the S4 harness: the clock is frozen and moved by the test), the
 * r2 inbound settings on, AWS never called (the fetch stub serves the cert).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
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
  s2Fixtures,
  monday,
  addDays,
  zoned,
  setNow,
  inbox,
  isDigest,
  isRe,
  hrefsIn,
  mailsSince,
  waitFor,
  dbAll,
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
});

// ─── D1 ───────────────────────────────────────────────────────────────────

describe("D1 the answer email shows a citation as its title, not [[markup]]", () => {
  it("plainCitations flattens [[Title]] and [[Title|label]]", async () => {
    const { plainCitations } = await import("../src/email-nest/answer.js");
    expect(plainCitations("Source: [[Decision log]].")).toBe("Source: Decision log.");
    expect(plainCitations("See [[nodes/decision-log|the decision log]] and [[2027 pricing tiers]]")).toBe("See the decision log and 2027 pricing tiers");
    expect(plainCitations("[[not closed")).toBe("[[not closed");
  });

  it("an emailed answer citing [[2027 pricing tiers]]: no brackets in either part; the title links once, under Sources", async () => {
    const owner = await s4.person("Priya Shah", "priya");
    const nest = await fx.makeNest(owner, "Pricing research D1", ["2027 pricing tiers"]);
    const dana = await fx.addNew(nest, owner);
    model.text = "The Team tier is $12 a seat. Source: [[2027 pricing tiers]].";
    const since = fx.mark();
    await fx.reply(dana, "What is the Team tier?");
    const m = await waitFor(() => mailsSince(sendMail, since, dana.email).find(isRe), 10000, "the answer");
    for (const part of [m.text, m.html]) {
      expect(part).not.toContain("[[");
      expect(part).toContain("Source: 2027 pricing tiers.");
    }
    const hrefs = hrefsIn(m.html);
    expect(hrefs.every((h) => h.startsWith(`${BASE}/`))).toBe(true);
    expect(hrefs.filter((h) => h.includes("&doc="))).toHaveLength(1);
  });
});

// ─── D6 (answer) ──────────────────────────────────────────────────────────

describe("D6 the answer email's layout follows s3 mock-up 22", () => {
  it("a ContextNest header over a rule, context_ask_nest in monospace, a rule before the read-only line", async () => {
    const { renderAnswer } = await import("../src/email-nest/answer.js");
    const { html } = renderAnswer({
      answer: "Yes.",
      sources: [{ title: "Decision log", url: `${BASE}/?nest=n&doc=d` }],
      othersAddressed: false,
      attachments: false,
      cut: false,
      assistant: "Hootie",
      openUrl: `${BASE}/?nest=n`,
      unsubscribeUrl: `${BASE}/email/unsubscribe/t`,
    });
    expect(html).toMatch(/border-bottom:1px solid #f0f0f0;[^>]*>ContextNest</);
    expect(html).toMatch(/<code style="font-family:[^"]*monospace[^"]*">context_ask_nest<\/code>/);
    expect(html.indexOf("Decision log")).toBeLessThan(html.indexOf("border-top:1px solid #f0f0f0;margin:16px 0;"));
    expect(html.indexOf("border-top:1px solid #f0f0f0;margin:16px 0;")).toBeLessThan(html.indexOf("can't change anything by email"));
  });
});

// ─── D3 ───────────────────────────────────────────────────────────────────

describe("D3 the zone picker lists current IANA names", () => {
  it("Asia/Calcutta, Asia/Katmandu and Europe/Kiev appear under their current names, once each", async () => {
    const { currentZoneNames } = await import("../src/shared/time-zones.js");
    const list = currentZoneNames(["Asia/Calcutta", "Asia/Katmandu", "Europe/Kiev", "Europe/Kyiv", "America/New_York"]);
    expect(list).toEqual(["America/New_York", "Asia/Kathmandu", "Asia/Kolkata", "Europe/Kyiv"]);
  });

  it("the account picker (EmailSetting allZones) offers Asia/Kolkata and not Asia/Calcutta", async () => {
    const real = (Intl as any).supportedValuesOf;
    (Intl as any).supportedValuesOf = () => ["America/New_York", "Asia/Calcutta", "Asia/Tokyo"];
    try {
      const { allZones } = await import("../ui/src/components/EmailSetting");
      const zones = allZones("Asia/Kolkata");
      expect(zones).toContain("Asia/Kolkata");
      expect(zones).not.toContain("Asia/Calcutta");
      expect(zones.filter((z) => z === "Asia/Kolkata")).toHaveLength(1);
    } finally {
      (Intl as any).supportedValuesOf = real;
    }
  });

  it("the server and the picker share one rename table", () => {
    const prefs = readFileSync(join(process.cwd(), "src/notify/email-prefs.ts"), "utf8");
    expect(prefs).not.toContain('"Asia/Calcutta": "Asia/Kolkata"');
    expect(prefs).toContain("../shared/time-zones.js");
  });
});

// ─── D4 + the empty-batch note ────────────────────────────────────────────

async function mention(sc: { priya: Person; dana: Person; nests: Array<{ id: string }>; docs: string[][] }) {
  await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "mention", subjectId: sc.docs[0][1], message: "mentioned you" }, sc.priya.email);
}

describe("D4 the one-mention 'needs you' subject reads as a request", () => {
  it('Priya @mentions Dana in "Decision log": subject is Priya Shah needs you: see the mention in "Decision log"', async () => {
    const tue = addDays(week(), 1);
    setNow(ny(tue, "09:00"));
    const sc = await s4.scene();
    const since = s4.mark();
    await s4.at(ny(tue, "10:00"));
    await mention(sc);
    await s4.at(ny(tue, "10:15:30"));
    const mails = s4.gatedTo(sc.dana.email, since);
    expect(mails.map((m) => m.subject)).toEqual(['Priya Shah needs you: see the mention in "Decision log"']);
  });
});

describe("eval note: no empty 'needs you' batch at a digest slot", () => {
  it("a mention pending at 08:00 goes in the digest and no 'now' batch is opened in that tick", async () => {
    const mon = week();
    const tue = addDays(mon, 1);
    setNow(ny(mon, "21:00"));
    const sc = await s4.scene();
    await mention(sc); // quiet hours: held for the morning
    await s4.at(ny(mon, "21:30"));
    const since = s4.mark();
    await s4.at(ny(tue, "08:00:20"));
    const mails = s4.gatedTo(sc.dana.email, since);
    expect(mails.filter(isDigest)).toHaveLength(1);
    const nowBatches = await dbAll("SELECT status, skip_reason FROM email_batches WHERE user_id = ? AND kind = 'now' AND local_day = ?", [sc.dana.userId, tue]);
    expect(nowBatches).toEqual([]);
  });
});

// ─── D6 (digest) ──────────────────────────────────────────────────────────

describe("D6 the digest's HTML follows s6 mock-up 01", () => {
  it("navy Open My Work, a hairline above each Ask line, a header rule, 'Change how often' and 'Stop these emails' links", async () => {
    const mon = week();
    setNow(ny(mon, "12:00"));
    const sc = await s4.scene();
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "comment", subjectId: sc.docs[0][0], message: "commented" }, sc.priya.email);
    const since = s4.mark();
    await s4.at(ny(addDays(mon, 1), "08:00:30"));
    const d = s4.gatedTo(sc.dana.email, since).find(isDigest);
    expect(d).toBeTruthy();
    const html = d!.html as string;
    expect(html).toMatch(/background:#1e3a8a;[^"]*">Open My Work</);
    expect(html).toMatch(/border-top:1px solid #f0f0f0;"><a href="mailto:/);
    expect(html).toMatch(/border-bottom:1px solid #f0f0f0;[^>]*>ContextNest</);
    expect(html).toMatch(/You get one digest each weekday morning\. <a href="[^"]*account#email"[^>]*>Change how often<\/a>/);
    expect(html).toMatch(/<br><a href="[^"]*\/email\/unsubscribe\/[^"]*"[^>]*>Stop these emails<\/a>/);
    expect(html).not.toContain(">Email settings<");
  });
});

// ─── D6 (unsubscribe page) ────────────────────────────────────────────────

describe("D6 the unsubscribe done page says Done once", () => {
  it("Stop all from a digest's link: one 'Done'", async () => {
    const mon = week();
    setNow(ny(mon, "12:00"));
    const sc = await s4.scene();
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "comment", subjectId: sc.docs[0][0], message: "commented" }, sc.priya.email);
    const since = s4.mark();
    await s4.at(ny(addDays(mon, 1), "08:00:30"));
    const d = s4.gatedTo(sc.dana.email, since).find(isDigest)!;
    const url = hrefsIn(d.html).find((h) => h.includes("/email/unsubscribe/"))!;
    const res = await s4.h.app.request(url.slice(BASE.length), { method: "POST", body: new URLSearchParams({ scope: "all" }) });
    expect(res.status).toBe(200);
    const page = await res.text();
    expect(page.match(/Done/g)).toHaveLength(1);
  });
});

// ─── D5 ───────────────────────────────────────────────────────────────────

describe("D5 the Connect panel's select shows its whole value", () => {
  it("the trigger sizes to its text (no fixed w-72) and doesn't wrap", () => {
    const src = readFileSync(join(process.cwd(), "ui/src/components/NestEmailSelect.tsx"), "utf8");
    const trigger = src.match(/<SelectTrigger[^>]*className="([^"]*)"/)?.[1] ?? "";
    expect(trigger).toContain("w-auto");
    expect(trigger).toContain("whitespace-nowrap");
    expect(trigger.split(/\s+/)).not.toContain("w-72");
  });
});

// ─── D2 ───────────────────────────────────────────────────────────────────

describe("D2 what an existing user is told about a share (the parts not pinned by R1)", () => {
  it("the MCP welcome_email descriptions and prose say the add goes to the next digest", async () => {
    const tools = readFileSync(join(process.cwd(), "src/mcp/tools.ts"), "utf8");
    expect(tools).not.toContain("usual short notice");
    const { shareEmailLine } = await import("../src/email-nest/share.js");
    expect(shareEmailLine("digest")).toContain("next email digest"); // prd.md §20 A3: existing user → "digest"
  });
});
