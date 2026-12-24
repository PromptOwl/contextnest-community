/**
 * Story 4: Control room → Memory (EX-4.1 to EX-4.11). Control room accepts
 * superadmin sessions only, so Sam calls it with his browser session.
 * EX-4.10 (skeleton then error) is screen-only: Playwright. The tab placement
 * of EX-4.1 is also checked there. Written blind to the implementation.
 */
import { describe, it, expect } from "vitest";
import { useWorld, req, session, expectError, seed, decide, digestsOf, linesOf, core, memoryPath, addNote, CONTROL_ROOM_MEMORY, type World } from "./fixture.js";

const cr = (w: World, query = "") => session(w, w.p.sam, "GET", `${CONTROL_ROOM_MEMORY}${query}`);
const COLUMNS = ["nest", "rule", "owner", "last_run", "next_run", "proposals_this_month", "approved_display", "cost_this_month_usd", "backlog"];

describe("story 4 — Control room with nw and kb", () => {
  const W = useWorld({ story4: true });

  it("EX-4.1 Sam (superadmin) opens Control room → Memory: 8 rows (6 in nw, 2 in kb) with Nest, Rule, Owner, Last run, Next run, Proposals this month, Approved all time, Cost this month, Backlog; a Learn row shows \"–\" for Backlog", async () => {
    const w = W();
    const r = await cr(w);
    expect(r.status, r.text).toBe(200);
    expect(r.data.total).toBe(8);
    expect(r.data.rows.length).toBe(8);
    const byNest = r.data.rows.reduce((a: Record<string, number>, x: any) => ((a[x.nest_id ?? x.nest?.id ?? x.nest] = (a[x.nest_id ?? x.nest?.id ?? x.nest] ?? 0) + 1), a), {});
    expect(Object.values(byNest).sort()).toEqual([2, 6]);
    for (const row of r.data.rows) for (const c of COLUMNS) expect(row, `${row.rule ?? row.name} ${c}`).toHaveProperty(c);
    const learn = r.data.rows.find((x: any) => (x.rule ?? x.name) === "Article refresh from tickets");
    expect(learn.backlog ?? null).toBeNull();
    expect(learn.backlog_display ?? "–").toBe("–");
  });

  it("EX-4.2 Sam (not a member of private nw) expands F1's row and reads GET /api/control-room/memory: the nw rows carry no reason, note_title or source_nest_name fields at all", async () => {
    const w = W();
    await seed(w, { open_digests: [{ rule: w.rules.F1, reviewer: "marcus", filed_at: "2026-12-14T06:05:00.000Z", lines: [{ node_id: "nodes/pricing/secret-margin", verdict: "retire", reason: "SECRET-REASON superseded by the Q4 sheet." }] }] });
    const r = await cr(w);
    expect(r.status, r.text).toBe(200);
    const nwRows = r.data.rows.filter((x: any) => (x.nest_id ?? x.nest?.id) === w.nw);
    expect(nwRows.length).toBe(6);
    for (const row of nwRows) for (const k of ["reason", "note_title", "source_nest_name"]) expect(Object.keys(row), `${row.rule ?? row.name}`).not.toContain(k);
    expect(r.text).not.toContain("SECRET-REASON");
    expect(r.text).not.toContain("Finance Private");
    expect(r.text).toContain("Northwind Ops");
  });

  it("EX-4.3 Sam (member of kb) expands \"Lost deals older than a year\": the latest digest reasons (\"Lost deal — Corvid Labs (2025): no activity in 14 months.\") and \"Open\" linking to Support KB › Setup › Memory", async () => {
    const w = W();
    const r = await cr(w);
    const row = r.data.rows.find((x: any) => (x.rule ?? x.name) === "Lost deals older than a year");
    expect(row, "kb row").toBeTruthy();
    expect(JSON.stringify(row)).toContain("Lost deal — Corvid Labs (2025): no activity in 14 months.");
    expect(JSON.stringify(row)).toContain(`/nest/${w.kb}/setup/memory`);
  });

  it("EX-4.4 Sam, all 8 rows on one page, reads the strip: Memory AI cost this month $3.94; Approved this month, all nests · pooled \"89% · 43 of 48\"; every strip number equals the sum over the table's rows", async () => {
    const w = W();
    const r = await cr(w);
    const s = r.data.strip;
    expect(s.costThisMonth ?? s.cost_this_month_usd).toBeCloseTo(3.94, 2);
    expect(s.approvedThisMonth ?? s.approved_this_month).toBe(43);
    expect(s.decidedThisMonth ?? s.decided_this_month).toBe(48);
    const sum = r.data.rows.reduce((a: number, x: any) => a + (x.cost_this_month_usd ?? 0), 0);
    expect(Math.round(sum * 100) / 100).toBe(3.94);
    expect(JSON.stringify(s)).toContain("89% · 43 of 48");
    const { summarizeControlRoom } = await core();
    const active = new Set(Array.from({ length: 23 }, (_, i) => (i === 0 ? w.nw : i === 1 ? w.kb : `nest-${i}`)));
    const sum2 = summarizeControlRoom(r.data.rows, active);
    expect(sum2.costThisMonth).toBeCloseTo(3.94, 2);
    expect(sum2.approvedThisMonth).toBe(43);
    expect(sum2.decidedThisMonth).toBe(48);
    expect(sum2.approvedRate <= 1 ? Math.floor(sum2.approvedRate * 100) : sum2.approvedRate).toBe(89);
    expect(sum2.nestsWithForget).toBe(2);
    expect(sum2.nestsWithLearn).toBe(2);
    expect(sum2.activeNests).toBe(23);
  });

  it("EX-4.6 Sam clicks the \"Forget\" filter, then \"Needs attention\": the table and the strip both cover only the filtered rows (\"Forget · 5\"; then auto-paused, failed, paused or cap reached rows)", async () => {
    const w = W();
    const f = await cr(w, "?filter=forget");
    expect(f.status, f.text).toBe(200);
    expect(f.data.total).toBe(5);
    expect(f.data.rows.every((x: any) => x.kind === "forget")).toBe(true);
    const fsum = f.data.rows.reduce((a: number, x: any) => a + (x.cost_this_month_usd ?? 0), 0);
    expect(f.data.strip.costThisMonth ?? f.data.strip.cost_this_month_usd).toBeCloseTo(fsum, 2);
    const a = await cr(w, "?filter=attention");
    expect(a.status, a.text).toBe(200);
    expect(a.data.rows.length).toBeGreaterThan(0);
    for (const row of a.data.rows) expect(["auto_paused", "failed", "paused", "cap_reached"]).toContain(row.state);
    expect(a.data.rows.some((x: any) => (x.rule ?? x.name) === "Article refresh from tickets")).toBe(true);
    const asum = a.data.rows.reduce((acc: number, x: any) => acc + (x.cost_this_month_usd ?? 0), 0);
    expect(a.data.strip.costThisMonth ?? a.data.strip.cost_this_month_usd).toBeCloseTo(asum, 2);
  });

  it("EX-4.7 Sam looks for an approve action on any row and sends POST /api/nests/nw/deletion-requests/{F1 digest id}/decide: no approve action exists; HTTP 403 not_a_member", async () => {
    const w = W();
    const note = await addNote(w, { folder: "/pricing", title: "Sam cannot approve this", at: "2026-05-01T09:00:00.000Z" });
    await seed(w, { open_digests: [{ rule: w.rules.F1, reviewer: "marcus", filed_at: "2026-12-16T06:05:00.000Z", lines: [{ node_id: note.id, verdict: "retire", reason: "Superseded." }] }] });
    const d = (await digestsOf(w, w.p.marcus)).find((x) => JSON.stringify(x).includes(note.id));
    expect(d, "the F1 digest").toBeTruthy();
    const rows = (await cr(w)).data.rows;
    expect(JSON.stringify(rows)).not.toMatch(/"(approve|decide)(_url|_action|_href|_link)?"\s*:/);
    expectError(await decide(w, { cookie: w.p.sam.cookie }, d.id, linesOf(d).map((l: any) => l.id)), 403, "not_a_member");
  });

  it("EX-4.8 Dana (owner), Chris (admin), Tom (editor) and Rita (reader), none a superadmin, request GET /api/control-room/memory: \"Control room is for superadmins. You can see this nest's rules in Setup › Memory.\" and HTTP 403 superadmin_only", async () => {
    const w = W();
    for (const who of [w.p.dana, w.p.chris, w.p.tom, w.p.rita]) {
      const r = await session(w, who, "GET", CONTROL_ROOM_MEMORY);
      expectError(r, 403, "superadmin_only");
      expect(r.data.message).toBe("Control room is for superadmins. You can see this nest's rules in Setup › Memory.");
    }
  });

  it("EX-4.11 an agent with key k-owner (Dana is not a superadmin) requests GET /api/control-room/memory: HTTP 403 superadmin_only; sessions only", async () => {
    const w = W();
    expectError(await req(w, w.keys.owner, "GET", CONTROL_ROOM_MEMORY), 403, "superadmin_only");
    expectError(await req(w, w.keys.sam, "GET", CONTROL_ROOM_MEMORY), 403, "superadmin_only");
  });
});

describe("story 4 — 47 rules, 25 a page", () => {
  const W = useWorld({ story4: true });

  it("EX-4.5 the org has 47 rules and the page size is 25: \"Showing 1–25 of 47 rules\"; the strip is labelled \"All 47 rules\" and computed from all 47 rows by summarizeControlRoom, not the 25 visible", async () => {
    const w = W();
    for (let i = 1; i <= 39; i++) {
      const r = await req(w, w.p.jordan, "POST", memoryPath(w.kb, "/rules"), {
        kind: "forget",
        name: `KB rule ${i}`,
        config: { scope: { folders: [`/area-${i}`], tags: [] }, due_when: { untouched_days: 365 }, prompt: "Retire anything stale.", cadence: { unit: "week", every: 1, weekday: "mon", at: "06:00" } },
      });
      expect(r.status, r.text).toBe(201);
    }
    const page = await cr(w, "?filter=all&page=1&page_size=25");
    expect(page.status, page.text).toBe(200);
    expect(page.data.total).toBe(47);
    expect(page.data.rows.length).toBe(25);
    expect(JSON.stringify(page.data.strip)).toContain("All 47 rules");
    expect(page.data.strip.costThisMonth ?? page.data.strip.cost_this_month_usd).toBeCloseTo(3.94, 2);
  });
});

describe("story 4 — no rules anywhere", () => {
  const W = useWorld({ noRules: true });

  it("EX-4.9 Sam (superadmin); no nest in the org has a rule: \"No Learn or Forget rules in any nest yet. Nest owners add them in Setup › Memory.\"; the strip shows 0 for every figure, never blank", async () => {
    const w = W();
    const r = await cr(w);
    expect(r.status, r.text).toBe(200);
    expect(r.data.total).toBe(0);
    expect(r.data.rows).toEqual([]);
    for (const [k, v] of Object.entries(r.data.strip ?? { missing: null })) if (typeof v !== "string") expect(v, k).toBe(0);
    expect(r.data.strip.costThisMonth ?? r.data.strip.cost_this_month_usd).toBe(0);
  });
});
