/**
 * Email a nest, rollup 2 — S4 the policy file (prd-s4.md §3.2, §3.3, §16 A1;
 * EX-260–EX-265, EX-270, EX-287, EX-289–EX-291).
 *
 * The rules live in `src/notify/email-policy.default.json`, loaded once by
 * `emailPolicy()` (src/notify/email-policy.ts) and validated with zod. A
 * different file is simulated by replacing that JSON for modules loaded after
 * the change (mockPolicy), then a "restart": the app is created again over
 * the same database.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";
import { existsSync } from "node:fs";
import {
  model,
  installModelMock,
  uninstallModelMock,
  clearEnv,
  clearR2Env,
  defaultEnv,
  POLICY_PATH,
  readDefaultPolicy,
  specPolicy,
  SPEC_CLASSES,
  mockPolicy,
  unmockPolicy,
  s4Harness,
  monday,
  addDays,
  zoned,
  inbox,
  inboxRows,
  states,
  isDigest,
  isNeedsYou,
  groupLines,
} from "./email-nest-r2-helpers.js";

const sendMail = vi.fn(async (_m: any) => ({ messageId: "test" }));
vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail, verify: async () => true, close() {} }) },
}));

const s4 = s4Harness(sendMail);
let wk = 0;
const week = () => monday(wk++);

beforeAll(async () => {
  clearEnv();
  clearR2Env();
  defaultEnv();
  installModelMock();
  await s4.boot();
});
afterAll(async () => {
  unmockPolicy();
  uninstallModelMock();
  await s4.stop();
  clearEnv();
});
beforeEach(() => {
  model.reset();
  defaultEnv();
});

/** Load emailPolicy() fresh with `policy` as the file's content; resolves to the loaded policy or rejects with the error. */
async function loadWith(policy: unknown): Promise<any> {
  mockPolicy(policy);
  try {
    vi.resetModules();
    const mod: any = await import("../src/notify/email-policy.js");
    return mod.emailPolicy();
  } finally {
    unmockPolicy();
  }
}

// ─── The default file (§3.2, §3.3) ────────────────────────────────────────

describe("S4 the default policy file", () => {
  it("EX-260 the default policy file validates at boot, and every kind in NOTIFICATION_KINDS has a class", async () => {
    expect(existsSync(POLICY_PATH), POLICY_PATH).toBe(true);
    vi.resetModules();
    const mod: any = await import("../src/notify/email-policy.js");
    const p = mod.emailPolicy();
    const { NOTIFICATION_KINDS } = (await import("../src/notify/inbox.js")) as any;
    expect(Array.isArray(NOTIFICATION_KINDS) && NOTIFICATION_KINDS.length).toBeTruthy();
    for (const k of NOTIFICATION_KINDS) expect(["now", "digest", "none"], k).toContain(p.classes[k]);
  });

  it("EX-270 the class test: every NOTIFICATION_KINDS member has an explicit class in the file; review_requested and review_escalated are now; the file matches the §3.2 table", async () => {
    const file = readDefaultPolicy();
    const { NOTIFICATION_KINDS } = (await import("../src/notify/inbox.js")) as any;
    const missing = (NOTIFICATION_KINDS as string[]).filter((k) => !(k in file.classes));
    expect(missing, "kinds with no explicit class").toEqual([]);
    expect(file.classes.review_requested).toBe("now");
    expect(file.classes.review_escalated).toBe("now");
    for (const [k, c] of Object.entries(SPEC_CLASSES)) {
      expect(NOTIFICATION_KINDS, `NOTIFICATION_KINDS lists ${k}`).toContain(k);
      expect(file.classes[k], k).toBe(c);
    }
  });

  it("EX-270 (the rest of the file) digest, now, quiet hours, caps, ages and lines are the §3.3 defaults", () => {
    const file = readDefaultPolicy();
    const spec = specPolicy();
    for (const key of ["digest", "now", "quiet_hours", "caps", "max_age_hours", "lease_minutes", "bulk_collapse", "lines", "default_time_zone", "default_mode"]) {
      expect(file[key], key).toEqual(spec[key]);
    }
  });

  it("EX-265 (the file) access_approved is now and access_denied is digest (D-S4-5 as Misha applied it)", () => {
    const file = readDefaultPolicy();
    expect(file.classes.access_approved).toBe("now");
    expect(file.classes.access_denied).toBe("digest");
  });
});

// ─── Validation (§3.3) ────────────────────────────────────────────────────

describe("S4 an invalid policy file refuses to boot", () => {
  it("EX-261 quiet_hours.start '25:00': 'email policy: quiet_hours.start must be HH:MM (got \"25:00\")'", async () => {
    const p = specPolicy();
    p.quiet_hours.start = "25:00";
    await expect(loadWith(p)).rejects.toThrow('email policy: quiet_hours.start must be HH:MM (got "25:00")');
  });

  it("EX-289 an unknown key 'quiet_hour': 'email policy: unrecognized key \"quiet_hour\"'", async () => {
    const p: any = specPolicy();
    p.quiet_hour = { start: "19:00", end: "07:00" };
    await expect(loadWith(p)).rejects.toThrow('email policy: unrecognized key "quiet_hour"');
  });

  it("EX-289 (nested) an unknown key inside a section is an error too (.strict() at every level)", async () => {
    const p: any = specPolicy();
    p.now.window_minutes = 15;
    await expect(loadWith(p)).rejects.toThrow(/email policy: .*unrecognized key "window_minutes"/);
  });

  it("EX-290 digest.times ['20:00'] with quiet hours 19:00–07:00: 'digest.times[0] falls in quiet_hours'", async () => {
    const p = specPolicy();
    p.digest.times = ["20:00"];
    await expect(loadWith(p)).rejects.toThrow("digest.times[0] falls in quiet_hours");
  });

  it("EX-291 caps.per_person_per_day 1 with two twice_times: 'caps.per_person_per_day must be at least 2 (twice_times)'", async () => {
    const p = specPolicy();
    p.caps.per_person_per_day = 1;
    await expect(loadWith(p)).rejects.toThrow("caps.per_person_per_day must be at least 2 (twice_times)");
  });

  it("(§3.3) class values `immediate` and `exempt`, and an unknown kind, are schema errors; ranges are enforced", async () => {
    const a = specPolicy();
    a.classes.mention = "immediate";
    await expect(loadWith(a)).rejects.toThrow(/email policy: classes\.mention/);
    const b = specPolicy();
    b.classes.mention = "exempt";
    await expect(loadWith(b)).rejects.toThrow(/email policy: classes\.mention/);
    const c: any = specPolicy();
    c.classes.not_a_kind = "digest";
    await expect(loadWith(c)).rejects.toThrow(/email policy: .*not_a_kind/);
    const d = specPolicy();
    d.now.group_minutes = 0;
    await expect(loadWith(d)).rejects.toThrow(/email policy: now\.group_minutes/);
    const e = specPolicy();
    e.max_age_hours = 400;
    await expect(loadWith(e)).rejects.toThrow(/email policy: max_age_hours/);
    const f = specPolicy();
    f.default_time_zone = "Mars/Olympus";
    await expect(loadWith(f)).rejects.toThrow(/email policy: default_time_zone/);
    const g = specPolicy();
    g.quiet_hours.end = g.quiet_hours.start;
    await expect(loadWith(g)).rejects.toThrow(/email policy: quiet_hours/);
  });

  it("(§3.3) the spec's own default policy validates", async () => {
    const p = await loadWith(specPolicy());
    expect(p.caps.per_person_per_day).toBe(3);
  });
});

// ─── Edits take effect on restart, with no code change (A1) ───────────────

describe("S4 the file changes behaviour after a restart", () => {
  it("EX-264 a kind missing from the file at runtime goes to the digest and logs '[email-gate] unclassified kind <k>' once", async () => {
    const p = specPolicy();
    delete (p.classes as any).comment;
    const logs: string[] = [];
    const spies = (["log", "info", "warn", "error"] as const).map((k) =>
      vi.spyOn(console, k).mockImplementation((...a: any[]) => {
        logs.push(a.map(String).join(" "));
      }),
    );
    try {
      const mon = week();
      vi.setSystemTime(zoned(`${addDays(mon, 1)}T09:00`));
      await s4.restart(p);
      const sc = await s4.scene();
      vi.setSystemTime(zoned(`${addDays(mon, 1)}T10:00`));
      for (let i = 0; i < 2; i++) {
        await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "comment", subjectId: sc.docs[0][0], message: `comment ${i}` }, sc.priya.email);
      }
      const rows = await inboxRows(sc.dana.email, "comment");
      expect(rows.map((r) => r.email_class)).toEqual(["digest", "digest"]);
      expect(logs.filter((l) => l.includes("[email-gate] unclassified kind comment"))).toHaveLength(1);
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });

  it("EX-262 the file sets classes.comment: 'now', then a restart: a comment is grouped and sent now; no code changed", async () => {
    const p = specPolicy();
    p.classes.comment = "now";
    const mon = week();
    vi.setSystemTime(zoned(`${addDays(mon, 1)}T09:00`));
    await s4.restart(p);
    const sc = await s4.scene();
    const since = s4.mark();
    await s4.at(zoned(`${addDays(mon, 1)}T10:00`));
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "comment", subjectId: sc.docs[0][0], message: "a comment" }, sc.priya.email);
    expect((await inboxRows(sc.dana.email, "comment"))[0].email_class).toBe("now");
    await s4.at(zoned(`${addDays(mon, 1)}T10:16`));
    const mails = s4.gatedTo(sc.dana.email, since);
    expect(mails).toHaveLength(1);
    expect(isNeedsYou(mails[0])).toBe(true);
  });

  it("EX-263 the file sets digest.times ['09:30'], then a restart: the next local day's digest goes at 09:30", async () => {
    const p = specPolicy();
    p.digest.times = ["09:30"];
    const mon = week();
    vi.setSystemTime(zoned(`${addDays(mon, 0)}T09:00`));
    await s4.restart(p);
    const sc = await s4.scene();
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[0][0], message: "assigned" }, sc.priya.email);
    const since = s4.mark();
    await s4.at(zoned(`${addDays(mon, 1)}T08:00:30`));
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(0);
    await s4.at(zoned(`${addDays(mon, 1)}T09:30:30`));
    const mails = s4.gatedTo(sc.dana.email, since);
    expect(mails).toHaveLength(1);
    expect(isDigest(mails[0])).toBe(true);
  });

  it("EX-287 the 08:00 digest was sent; times changes to ['09:30'] and a restart: no second digest at 09:30 that day; 09:30 applies from tomorrow", async () => {
    const mon = week();
    vi.setSystemTime(zoned(`${addDays(mon, 0)}T09:00`));
    await s4.restart(specPolicy());
    const sc = await s4.scene();
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[0][0], message: "assigned 1" }, sc.priya.email);
    const since = s4.mark();
    await s4.at(zoned(`${addDays(mon, 1)}T08:00:30`));
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(1);
    await inbox({ nestId: sc.nests[0].id, userEmail: sc.dana.email, kind: "assigned", subjectId: sc.docs[0][1], message: "assigned 2" }, sc.priya.email);
    const p = specPolicy();
    p.digest.times = ["09:30"];
    await s4.restart(p);
    await s4.at(zoned(`${addDays(mon, 1)}T09:30:30`));
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(1);
    await s4.at(zoned(`${addDays(mon, 2)}T08:00:30`));
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(1);
    await s4.at(zoned(`${addDays(mon, 2)}T09:30:30`));
    expect(s4.gatedTo(sc.dana.email, since)).toHaveLength(2);
  });

  it("EX-265 the default policy: Sam's access request approved → grouped 'needs you' email; denied → the digest", async () => {
    const mon = week();
    vi.setSystemTime(zoned(`${addDays(mon, 1)}T09:00`));
    await s4.restart(specPolicy());
    const sc = await s4.scene({ nests: ["Pricing research"] });
    const sam = sc.dana;
    const since = s4.mark();
    await s4.at(zoned(`${addDays(mon, 1)}T10:00`));
    await inbox({ nestId: sc.nests[0].id, userEmail: sam.email, kind: "access_approved", subjectId: sc.docs[0][0], message: "approved" }, sc.priya.email);
    await s4.at(zoned(`${addDays(mon, 1)}T10:16`));
    const now = s4.gatedTo(sam.email, since);
    expect(now).toHaveLength(1);
    expect(isNeedsYou(now[0])).toBe(true);
    expect(now[0].text).toContain('Priya Shah approved your request for "2027 pricing tiers"');

    await s4.at(zoned(`${addDays(mon, 1)}T11:00`));
    await inbox({ nestId: sc.nests[0].id, userEmail: sam.email, kind: "access_denied", subjectId: sc.docs[0][1], message: "denied" }, sc.priya.email);
    await s4.at(zoned(`${addDays(mon, 1)}T11:16`));
    expect(s4.gatedTo(sam.email, since)).toHaveLength(1);
    expect(await states(sam.email, "access_denied")).toEqual(["pending"]);
    await s4.at(zoned(`${addDays(mon, 2)}T08:00:30`));
    const all = s4.gatedTo(sam.email, since);
    expect(all).toHaveLength(2);
    expect(isDigest(all[1])).toBe(true);
    expect(groupLines(all[1].text, "Access decisions").length).toBe(1);
  });
});
