/**
 * Story 1: the Memory screen (PRD section 6, EX-1.1 to EX-1.28).
 * Server half of every row; the screen-only rows (EX-1.1, EX-1.7, EX-1.8) and
 * the screen copy of EX-1.2, EX-1.4, EX-1.5 are Playwright specs in
 * tests/features/memory/. Written blind to the implementation.
 */
import { describe, it, expect } from "vitest";
import { jsonRequest } from "../helpers.js";
import {
  useWorld, memory, memoryPath, req, session, expectError, rowText, forgetRow, learnRow, model, core, tick, seed,
  RULES, L1_NAME, L2_NAME, CONTROL_ROOM_MEMORY, NOW, type World,
} from "./fixture.js";

const FORGET_NAMES = [RULES.F1.name, RULES.F2.name, RULES.F3.name, RULES.F4.name];
const workItems = (data: any): any[] => (Array.isArray(data) ? data : data?.items ?? data?.work ?? data?.rows ?? []);

describe("story 1 — fixture world", () => {
  const W = useWorld();
  let w: World;
  const ready = () => (w = W());

  it("EX-1.2 Dana (owner) opens Memory: Learn lists L1 and L2, Forget lists F1–F4; every row shows state, last run, next run, proposals, approval and cost; only Forget rows have Backlog; Setup section 3 is titled \"Memory\"", async () => {
    ready();
    const r = await memory(w, w.p.dana);
    expect(r.status, r.text).toBe(200);
    expect(r.data.learn.map((x: any) => x.name).sort()).toEqual([L1_NAME, L2_NAME].sort());
    expect(r.data.forget.map((x: any) => x.name).sort()).toEqual([...FORGET_NAMES].sort());
    for (const row of [...r.data.learn, ...r.data.forget]) {
      for (const k of ["state", "last_run", "next_run", "proposals_this_month", "approved_display", "cost_this_month_usd"]) expect(row, `${row.name} ${k}`).toHaveProperty(k);
    }
    for (const row of r.data.forget) expect(row).toHaveProperty("backlog_display");
    for (const row of r.data.learn) {
      expect(row).not.toHaveProperty("backlog");
      expect(row).not.toHaveProperty("backlog_display");
    }
    const setup = await jsonRequest(w.app, "GET", `/nests/${w.nw}/setup`, undefined, w.p.dana.apiKey);
    expect(JSON.stringify(setup.data)).toContain("Memory");
    expect(JSON.stringify(setup.data)).not.toContain("Metacognition agents");
  });

  it("EX-1.3 L2 has no recorded cost and F4 was approved today and never ran: L2's Cost is \"–\"; F4's Last run, Proposals, Approved, Cost and Backlog are each \"–\"", async () => {
    ready();
    const l2 = await learnRow(w, L2_NAME);
    expect(l2, "L2 row").toBeTruthy();
    expect(l2.cost_this_month_usd).toBeNull();
    const f4 = await forgetRow(w, "F4");
    expect(f4, "F4 row").toBeTruthy();
    expect(f4.last_run).toBeNull();
    expect(f4.proposals_this_month ?? null).toBeNull();
    expect(f4.approved_display).toBe("–");
    expect(f4.backlog ?? null).toBeNull();
    expect(f4.backlog_display).toBe("–");
  });

  it("EX-1.4 fixture costs L1 $2.41, F1 $0.50, F2 $0.09, F3 $0.20, F4 $0.00, cap $40.00, 9 of 25 lines used: the strip is $3.20 of $40.00 and 9 of 25 · 16 left, both equal to the sums over the rows", async () => {
    ready();
    const r = await memory(w, w.p.dana);
    expect(r.status, r.text).toBe(200);
    const s = r.data.settings;
    expect(s.cost_this_month_usd).toBeCloseTo(3.2, 2);
    expect(s.cost_cap_usd).toBeCloseTo(40, 2);
    expect(s.weekly_review_budget).toBe(25);
    expect(s.used_this_week).toBe(9);
    expect(s.left_this_week).toBe(16);
    const rows = [...r.data.learn, ...r.data.forget];
    const sum = rows.reduce((a: number, x: any) => a + (x.cost_this_month_usd ?? 0), 0);
    expect(Math.round(sum * 100) / 100).toBe(3.2);
    const byName = Object.fromEntries(rows.map((x: any) => [x.name, x.cost_this_month_usd]));
    expect(byName[L1_NAME]).toBeCloseTo(2.41, 2);
    expect(byName[RULES.F1.name]).toBeCloseTo(0.5, 2);
    expect(byName[RULES.F2.name]).toBeCloseTo(0.09, 2);
    expect(byName[RULES.F3.name]).toBeCloseTo(0.2, 2);
    const lines = r.data.forget.reduce((a: number, x: any) => a + (x.last_run && new Date(x.last_run.at) >= new Date("2026-12-14T00:00:00Z") ? x.last_run.lines : 0), 0);
    expect(lines).toBe(9);
  });

  it("EX-1.9 F2's last run at Today 06:00 found 0 due notes: Last run reads Today 06:00 with \"0 due · $0 · no model called\"", async () => {
    ready();
    const f2 = await forgetRow(w, "F2");
    expect(f2?.last_run?.at).toMatch(/^2026-12-16T06:00/);
    expect(f2.last_run.due).toBe(0);
    expect(rowText(f2)).toContain("0 due · $0 · no model called");
  });

  it("EX-1.10 F1's last run had 130 due and 10 judged, N = 25: Backlog reads \"120 waiting · Drains at the review budget · about 5 weeks · $0 while waiting\"", async () => {
    ready();
    const f1 = await forgetRow(w, "F1");
    expect(f1?.backlog).toBe(120);
    expect(f1.backlog_display).toBe("120 waiting · Drains at the review budget · about 5 weeks · $0 while waiting");
    const { backlogDisplay } = await core();
    expect(backlogDisplay(120, 25, "active")).toBe("120 waiting · Drains at the review budget · about 5 weeks · $0 while waiting");
  });

  it("EX-1.11 rule A 3 of 4 decided approved, rule B 23 of 26, rule C 0 decided: Approved reads \"3 of 4\", \"88%\" and \"–\"", async () => {
    const { approvalDisplay } = await core();
    expect(approvalDisplay(3, 4)).toBe("3 of 4");
    expect(approvalDisplay(23, 26)).toBe("88%");
    expect(approvalDisplay(0, 0)).toBe("–");
  });

  it("EX-1.12 Chris (admin) clicks Pause on F3: state reads \"Paused by Chris Patel on Dec 16\", Next run \"–\", Run now disabled \"Resume to run\", Pause replaced by Resume", async () => {
    ready();
    const r = await req(w, w.p.chris, "POST", memoryPath(w.nw, `/rules/${w.rules.F3}/pause`));
    expect(r.status, r.text).toBe(200);
    const f3 = await forgetRow(w, "F3");
    expect(f3?.state).toBe("paused");
    expect(rowText(f3)).toContain("Paused by Chris Patel on Dec 16");
    expect(f3.next_run).toBeNull();
    const ran = await req(w, w.p.chris, "POST", memoryPath(w.nw, `/rules/${w.rules.F3}/run`));
    expect(ran.status).toBe(409);
    expect(model.calls).toBe(0);
    const back = await req(w, w.p.chris, "POST", memoryPath(w.nw, `/rules/${w.rules.F3}/resume`));
    expect(back.status, back.text).toBe(200);
    expect((await forgetRow(w, "F3")).state).toBe("active");
  });

  it("EX-1.13 Tom (editor) opens Memory: all six rows, Run now on L1 and F1–F4; no Pause, Resume, Edit, budget or cap control; a callout says owners and admins add and change rules", async () => {
    ready();
    const r = await memory(w, w.p.tom);
    expect(r.status, r.text).toBe(200);
    expect(r.data.learn.length + r.data.forget.length).toBe(6);
    const l1 = r.data.learn.find((x: any) => x.name === L1_NAME);
    const l2 = r.data.learn.find((x: any) => x.name === L2_NAME);
    expect(l1.can_run).toBe(true);
    expect(l1.can_pause).toBe(false);
    expect(l2.can_run).toBe(false);
    expect(l2.can_pause).toBe(false);
    for (const row of r.data.forget) {
      expect(row.can_pause ?? false, row.name).toBe(false);
      expect(row.can_edit ?? false, row.name).toBe(false);
      expect(row.can_run ?? true, row.name).toBe(true);
    }
    expect(r.data.settings.can_change_budget ?? false).toBe(false);
    expect(r.data.settings.can_change_cap ?? false).toBe(false);
  });

  it("EX-1.14 Tom (editor) sends POST /api/nests/nw/memory/rules/F3/pause: HTTP 403 forbidden_role and F3 stays active", async () => {
    ready();
    expectError(await req(w, w.p.tom, "POST", memoryPath(w.nw, `/rules/${w.rules.F3}/pause`)), 403, "forbidden_role");
    expect((await forgetRow(w, "F3"))?.state).toBe("active");
  });

  it("EX-1.15 Priya (editor and creator of L2) sends POST …/rules/F1/pause: HTTP 403 forbidden_role; F1 stays active; a distill creator has no rights over Forget rules", async () => {
    ready();
    expectError(await req(w, w.p.priya, "POST", memoryPath(w.nw, `/rules/${w.rules.F1}/pause`)), 403, "forbidden_role");
    expect((await forgetRow(w, "F1"))?.state).toBe("active");
  });

  it("EX-1.16 Rita (reader): GET /api/nests/nw/memory returns HTTP 404 not_found with no rule name, count or cost in the body", async () => {
    ready();
    const r = await memory(w, w.p.rita);
    expectError(r, 404, "not_found");
    for (const leak of [...FORGET_NAMES, L1_NAME, L2_NAME, "2.41", "3.20", "weekly_review_budget"]) expect(r.text).not.toContain(leak);
  });

  it("EX-1.17 Dana changes the review budget to 30 and saves: the strip reads 9 of 30 · 21 left; F1's backlog reads about 4 weeks; it applies to all 4 Forget rules", async () => {
    ready();
    const r = await req(w, w.p.dana, "PATCH", memoryPath(w.nw, "/settings"), { weekly_review_budget: 30 });
    expect(r.status, r.text).toBe(200);
    const m = await memory(w, w.p.dana);
    expect(m.data.settings.weekly_review_budget).toBe(30);
    expect(m.data.settings.used_this_week).toBe(9);
    expect(m.data.settings.left_this_week).toBe(21);
    const f1 = m.data.forget.find((x: any) => x.name === RULES.F1.name);
    expect(f1.backlog_display).toContain("about 4 weeks");
    await req(w, w.p.dana, "PATCH", memoryPath(w.nw, "/settings"), { weekly_review_budget: 25 });
  });

  it("EX-1.18 Dana saves a review budget of 0, then of 501: both refused with \"Enter a number from 1 to 500\" (HTTP 422 invalid_budget); N stays 25", async () => {
    ready();
    for (const n of [0, 501]) {
      const r = await req(w, w.p.dana, "PATCH", memoryPath(w.nw, "/settings"), { weekly_review_budget: n });
      expectError(r, 422, "invalid_budget");
      expect(r.data.message).toBe("Enter a number from 1 to 500");
    }
    expect((await memory(w, w.p.dana)).data.settings.weekly_review_budget).toBe(25);
  });

  it("EX-1.19 Tom (editor) and Marcus (steward) each PATCH settings {weekly_review_budget: 40}: HTTP 403 forbidden_role; N stays 25", async () => {
    ready();
    for (const who of [w.p.tom, w.p.marcus]) expectError(await req(w, who, "PATCH", memoryPath(w.nw, "/settings"), { weekly_review_budget: 40 }), 403, "forbidden_role");
    expect((await memory(w, w.p.dana)).data.settings.weekly_review_budget).toBe(25);
  });

  it("EX-1.20 Dana, who cannot read fin, views L2: \"Scheduled distill · Priya Shah · Fridays 17:00\", \"Source: a nest you don't have access to\" (no \"Finance Private\" anywhere), \"Owners can pause it, not edit or run it.\"; Pause shown, Run now and Edit not", async () => {
    ready();
    const r = await memory(w, w.p.dana);
    expect(r.status, r.text).toBe(200);
    expect(r.text).not.toContain("Finance Private");
    const l2 = r.data.learn.find((x: any) => x.name === L2_NAME);
    expect(l2.type).toBe("distill");
    expect(l2.source_nest_name).toBeNull();
    expect(rowText(l2)).toContain("Scheduled distill · Priya Shah · Fridays 17:00");
    expect(rowText(l2)).toContain("Source: a nest you don't have access to");
    expect(rowText(l2)).toContain("Owners can pause it, not edit or run it.");
    expect(l2.can_pause).toBe(true);
    expect(l2.can_run).toBe(false);
    expect(l2.can_edit ?? false).toBe(false);
  });

  it("EX-1.21 Dana clicks Pause on L2: the distill schedule is paused through the existing distill pause; Priya gets one notification; L2 reads \"Paused by Dana Whitfield on Dec 16\"", async () => {
    ready();
    const r = await req(w, w.p.dana, "POST", memoryPath(w.nw, `/learn/${w.rules.L2}/pause`));
    expect(r.status, r.text).toBe(200);
    const sched = await jsonRequest(w.app, "GET", "/distill/schedules", undefined, w.p.priya.apiKey);
    const mine = (sched.data.schedules as any[]).find((s) => s.name === L2_NAME);
    expect(mine.enabled).toBe(false);
    const notice = `Dana Whitfield paused your distill "Weekly pricing distill", which writes into Northwind Ops.`;
    const work = await session(w, w.p.priya, "GET", "/me/work");
    expect(workItems(work.data).filter((x) => JSON.stringify(x).includes(JSON.stringify(notice).slice(1, -1))).length).toBe(1);
    expect(rowText(await learnRow(w, L2_NAME))).toContain("Paused by Dana Whitfield on Dec 16");
    expect((await req(w, w.p.dana, "POST", memoryPath(w.nw, `/learn/${w.rules.L2}/resume`))).status).toBe(200);
  });

  it("EX-1.22 Dana (owner) and Chris (admin) each send the existing distill run request for L2: HTTP 403 (only the creator runs or edits); no distill runs; no Edit control", async () => {
    ready();
    const sched = await jsonRequest(w.app, "GET", "/distill/schedules", undefined, w.p.priya.apiKey);
    const id = (sched.data.schedules as any[]).find((s) => s.name === L2_NAME).id;
    for (const who of [w.p.dana, w.p.chris]) {
      const r = await jsonRequest(w.app, "POST", `/distill/schedules/${id}/run`, {}, who.apiKey);
      expect(r.status, `${who.name} ${JSON.stringify(r.data)}`).toBe(403);
      const l2 = await learnRow(w, L2_NAME, who);
      expect(l2, "L2 row in Memory").toBeTruthy();
      expect(l2.can_edit ?? false).toBe(false);
      expect(l2.can_run).toBe(false);
    }
  });

  it("EX-1.23 Tom (editor) views L2 and sends POST …/memory/learn/L2/pause: no Pause or Run now on L2; HTTP 403 forbidden_role; L2 stays active", async () => {
    ready();
    const l2 = await learnRow(w, L2_NAME, w.p.tom);
    expect(l2, "L2 row").toBeTruthy();
    expect(l2.can_pause).toBe(false);
    expect(l2.can_run).toBe(false);
    expectError(await req(w, w.p.tom, "POST", memoryPath(w.nw, `/learn/${w.rules.L2}/pause`)), 403, "forbidden_role");
    const sched = await jsonRequest(w.app, "GET", "/distill/schedules", undefined, w.p.priya.apiKey);
    expect((sched.data.schedules as any[]).find((s) => s.name === L2_NAME).enabled).toBe(true);
  });

  it("EX-1.24 Priya (creator of L2, member of fin) views L2 in nw Memory: the source reads \"Finance Private\"; Run now is shown (existing distill run); Edit links to the Distill page", async () => {
    ready();
    const l2 = await learnRow(w, L2_NAME, w.p.priya);
    expect(l2, "L2 row").toBeTruthy();
    expect(l2.source_nest_name).toBe("Finance Private");
    expect(l2.can_run).toBe(true);
    expect(l2.can_edit).toBe(true);
    expect(rowText(l2)).toMatch(/distill/i);
  });

  it("EX-1.25 an anonymous visitor requests GET memory, POST rules/F1/run and GET /api/control-room/memory: each HTTP 401 unauthenticated with no rule data", async () => {
    ready();
    for (const [m, path] of [["GET", memoryPath(w.nw)], ["POST", memoryPath(w.nw, `/rules/${w.rules.F1}/run`)], ["GET", CONTROL_ROOM_MEMORY]] as const) {
      const r = await req(w, "anon", m, path);
      expectError(r, 401, "unauthenticated");
      for (const leak of FORGET_NAMES) expect(r.text).not.toContain(leak);
    }
    expect(model.calls).toBe(0);
  });

  it("EX-1.26 Sam (superadmin, not a member of nw) opens Memory: GET /api/nests/nw/memory returns HTTP 403 not_a_member with no rule data", async () => {
    ready();
    for (const r of [await session(w, w.p.sam, "GET", memoryPath(w.nw)), await memory(w, w.p.sam)]) {
      expectError(r, 403, "not_a_member");
      for (const leak of [...FORGET_NAMES, L1_NAME, L2_NAME]) expect(r.text).not.toContain(leak);
    }
  });
});

describe("story 1 — monthly cap reached", () => {
  // Memory spend this month $40.00 of $40.00 (L1 $2.41 + F1–F3 $0.79 + $36.80 more on L1).
  const W = useWorld({ history: { costs: [] } });

  it("EX-1.27 Memory spend this month is $40.00 of $40.00: each Forget row reads \"Paused: monthly cap reached ($40.00 of $40.00). No model calls until Jan 1 or a higher cap.\"; Next run \"After Jan 1 · or a higher cap\"; Run now disabled \"Monthly cap reached\"", async () => {
    const w = W();
    await seed(w, { costs: [{ rule: w.rules.L1, at: "2026-12-15T12:00:00.000Z", usd: 36.8 }] });
    const r = await memory(w, w.p.dana);
    expect(r.status, r.text).toBe(200);
    expect(r.data.settings.cost_this_month_usd).toBeCloseTo(40, 2);
    expect(r.data.forget.length).toBe(4);
    for (const row of r.data.forget) {
      expect(rowText(row)).toContain("Paused: monthly cap reached ($40.00 of $40.00). No model calls until Jan 1 or a higher cap.");
      expect(rowText(row)).toContain("After Jan 1 · or a higher cap");
    }
    const ran = await req(w, w.p.dana, "POST", memoryPath(w.nw, `/rules/${w.rules.F1}/run`));
    expect(ran.status).toBe(409);
    expect(ran.text).toContain("Monthly cap reached");
    expect(model.calls).toBe(0);
  });
});

describe("story 1 — F3 paused itself", () => {
  const W = useWorld();

  it("EX-1.28 F3 paused itself (EX-2a.37): Dana and Chris each see exactly one My Work item \"\"Meeting notes older than 180 days\" paused itself\" with \"Open in Memory\"; a failed run's item is informational, not \"Needs your decision\"", async () => {
    const w = W();
    await seed(w, { open_digests: [{ rule: w.rules.F3, reviewer: "priya", filed_at: "2026-12-08T06:10:00.000Z", lines: [{ node_id: "nodes/meetings/vendor-call", verdict: "retire", reason: "Nothing open." }] }] });
    await tick(NOW).catch((e: Error) => expect.fail(`scheduler: ${e.message}`));
    for (const who of [w.p.dana, w.p.chris]) {
      const work = await session(w, who, "GET", "/me/work");
      expect(work.status).toBe(200);
      const items = workItems(work.data).filter((x) => JSON.stringify(x).includes('\\"Meeting notes older than 180 days\\" paused itself'));
      expect(items.length, `${who.name}: ${work.text.slice(0, 400)}`).toBe(1);
      expect(JSON.stringify(items[0])).toContain("Open in Memory");
      expect(JSON.stringify(items[0])).not.toContain("Needs your decision");
    }
  });
});

describe("story 1 — Fresh Ops, no rules", () => {
  const notes = [
    ...Array.from({ length: 12 }, (_, i) => ({ folder: "/ops", title: `Expired rota ${i + 1}`, at: "2026-10-01T09:00:00.000Z", review_by: "2026-11-30" })),
    ...Array.from({ length: 84 }, (_, i) => ({ folder: "/meetings", title: `Standup ${i + 1}`, at: "2026-05-01T09:00:00.000Z" })),
  ];
  const W = useWorld({ noRules: true, nestName: "Fresh Ops", notes });

  it("EX-1.5 Dana (owner) of \"Fresh Ops\" with no rules, 12 notes past review_by and 84 /meetings notes untouched ≥ 180 days opens Memory: two starters (\"Watch expired review_by dates · 12 notes…\", \"Retire meeting notes older than 180 days · 84 notes match today\") and 0 of 25 · 25 left", async () => {
    const w = W();
    const r = await memory(w, w.p.dana);
    expect(r.status, r.text).toBe(200);
    expect(r.data.learn).toEqual([]);
    expect(r.data.forget).toEqual([]);
    expect(r.data.settings.used_this_week).toBe(0);
    expect(r.data.settings.left_this_week).toBe(25);
    expect(r.text).toContain("Watch expired review_by dates");
    expect(r.text).toContain("Retire meeting notes older than 180 days");
    const starters: any[] = r.data.starters ?? [];
    expect(starters.length).toBe(2);
    expect(JSON.stringify(starters)).toMatch(/12 notes/);
    expect(JSON.stringify(starters)).toContain("84 notes match today");
  });

  it("EX-1.6 Tom (editor) of \"Fresh Ops\" (Dana owns it) opens Memory: no rules, the owner Dana Whitfield is named to message, and no add, starter or Hootie-setup action is offered", async () => {
    const w = W();
    const r = await memory(w, w.p.tom);
    expect(r.status, r.text).toBe(200);
    expect(r.data.learn).toEqual([]);
    expect(r.data.forget).toEqual([]);
    expect(r.data.starters ?? []).toEqual([]);
    expect(r.text).toContain("Dana Whitfield");
  });
});
