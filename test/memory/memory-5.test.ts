/**
 * Story 5: MCP parity, `context_memory_rules` (EX-5.1 to EX-5.15).
 * Each action calls the same service function as its REST route, so results
 * and errors match the REST rows. Written blind to the implementation.
 */
import { describe, it, expect } from "vitest";
import { jsonRequest } from "../helpers.js";
import {
  useWorld, memory, memoryTool, mcpTool, expectToolError, forgetRow, rowText, model, seed, digestsOf, linesOf, isArchived, retiredOf, getNote,
  RULES, DRAFT_2A1, L1_NAME, L2_NAME, type World,
} from "./fixture.js";

const NAMES = [L1_NAME, L2_NAME, RULES.F1.name, RULES.F2.name, RULES.F3.name, RULES.F4.name];
const rulesOf = (d: any): any[] => d?.rules ?? [...(d?.learn ?? []), ...(d?.forget ?? [])];

describe("story 5 — context_memory_rules", () => {
  const notes = Array.from({ length: 8 }, (_, i) => ({ folder: "/pricing", title: `Digest note ${i + 1}`, at: "2026-05-01T09:00:00.000Z" }));
  const W = useWorld({ notes });

  it("EX-5.1 an agent with k-owner calls {action: \"list\", nest: \"nw\"}: settings {weekly_review_budget: 25, used_this_week: 9, cost_cap_usd: 40.00, cost_this_month_usd: 3.20} and 6 rules with id, name, kind, state, owner, last_run, next_run, proposals_this_month, approved, decided, cost_this_month_usd (null for L2) and backlog for Forget rules; values match the Memory screen", async () => {
    const w = W();
    const r = await memoryTool(w, w.keys.owner, { action: "list" });
    expect(r.isError, r.raw).toBe(false);
    expect(r.data.settings).toMatchObject({ weekly_review_budget: 25, used_this_week: 9 });
    expect(r.data.settings.cost_cap_usd).toBeCloseTo(40, 2);
    expect(r.data.settings.cost_this_month_usd).toBeCloseTo(3.2, 2);
    const rules = rulesOf(r.data);
    expect(rules.map((x: any) => x.name).sort()).toEqual([...NAMES].sort());
    for (const x of rules) {
      for (const k of ["id", "name", "kind", "state", "owner", "last_run", "next_run", "proposals_this_month", "approved", "decided", "cost_this_month_usd"]) expect(x, `${x.name} ${k}`).toHaveProperty(k);
      if (x.kind === "forget") expect(x).toHaveProperty("backlog");
    }
    expect(rules.find((x: any) => x.name === L2_NAME).cost_this_month_usd).toBeNull();
    const screen = await memory(w, w.p.dana);
    const screenRows = [...screen.data.learn, ...screen.data.forget];
    for (const x of rules) {
      const s = screenRows.find((y: any) => y.name === x.name);
      expect(x.state, x.name).toBe(s.state);
      expect(x.cost_this_month_usd, x.name).toBe(s.cost_this_month_usd);
      if (x.kind === "forget") expect(x.backlog, x.name).toBe(s.backlog);
    }
  });

  it("EX-5.2 an agent with k-ro calls list, then create, pause, run, set_budget, restore: list succeeds; each write returns 403 read_only_key; nothing changes", async () => {
    const w = W();
    expect((await memoryTool(w, w.keys.ro, { action: "list" })).isError).toBe(false);
    const before = (await memory(w, w.p.dana)).text;
    for (const args of [
      { action: "create", ...DRAFT_2A1 },
      { action: "pause", rule_id: w.rules.F3 },
      { action: "run", rule_id: w.rules.F3 },
      { action: "set_budget", weekly_review_budget: 40 },
      { action: "restore", node_id: w.notes["Digest note 1"].id },
    ]) expectToolError(await memoryTool(w, w.keys.ro, args), "read_only_key");
    expect(model.calls).toBe(0);
    const after = await memory(w, w.p.dana);
    expect(after.data.settings.weekly_review_budget).toBe(25);
    expect(after.data.forget.length).toBe(JSON.parse(before).forget.length);
    expect((await forgetRow(w, "F3")).state).toBe("active");
  });

  it("EX-5.3 an agent with k-other (scoped to kb) calls list and run with nest \"nw\": both return 404 not_found; the response does not reveal that nw or its rules exist", async () => {
    const w = W();
    for (const endpointNest of [w.nw, w.kb]) {
      for (const args of [{ action: "list", nest: w.nw }, { action: "run", nest: w.nw, rule_id: w.rules.F1 }]) {
        const r = await mcpTool(w, w.keys.other, endpointNest, "context_memory_rules", args);
        expectToolError(r, "not_found");
        for (const leak of ["Northwind Ops", ...NAMES]) expect(r.raw).not.toContain(leak);
      }
    }
    expect(model.calls).toBe(0);
  });

  it("EX-5.4 an agent with k-rita (reader) calls list for nw: 404 not_found", async () => {
    const w = W();
    const r = await memoryTool(w, w.keys.rita, { action: "list" });
    expectToolError(r, "not_found");
    for (const leak of NAMES) expect(r.raw).not.toContain(leak);
  });

  it("EX-5.5 an agent with k-owner calls create with a valid Forget rule: it returns {rule_id, state: \"in_review\"}; the rule is not live until approved in review", async () => {
    const w = W();
    const r = await memoryTool(w, w.keys.owner, { action: "create", ...DRAFT_2A1, name: "MCP-made rule" });
    expect(r.isError, r.raw).toBe(false);
    expect(r.data.rule_id).toBeTruthy();
    expect(r.data.state).toBe("in_review");
    const row = await forgetRow(w, "MCP-made rule");
    expect(row.state).toBe("in_review");
    const ran = await memoryTool(w, w.keys.owner, { action: "run", rule_id: r.data.rule_id });
    expect(ran.isError).toBe(true);
    expect(model.calls).toBe(0);
    await memoryTool(w, w.keys.owner, { action: "remove", rule_id: r.data.rule_id });
  });

  it("EX-5.6 an agent with k-tom (editor) calls run on F3, then create and pause: run follows the UI's budget rules (EX-2a.24 to 2a.27); create and pause return 403 forbidden_role", async () => {
    const w = W();
    const ran = await memoryTool(w, w.keys.tom, { action: "run", rule_id: w.rules.F3 });
    expect(ran.isError, ran.raw).toBe(false);
    expect(ran.data.lines).toBeLessThanOrEqual(7);
    expectToolError(await memoryTool(w, w.keys.tom, { action: "create", ...DRAFT_2A1, name: "Tom via MCP" }), "forbidden_role");
    expectToolError(await memoryTool(w, w.keys.tom, { action: "pause", rule_id: w.rules.F3 }), "forbidden_role");
  });

  it("EX-5.8 an agent with k-owner; F4 has 0 due notes; it calls run on F4: {run_id, due: 0, judged: 0, lines: 0, model_calls: 0, cost_usd: 0, backlog: 0}", async () => {
    const w = W();
    const r = await memoryTool(w, w.keys.owner, { action: "run", rule_id: w.rules.F4 });
    expect(r.isError, r.raw).toBe(false);
    expect(r.data.run_id).toBeTruthy();
    expect(r.data).toMatchObject({ due: 0, judged: 0, lines: 0, model_calls: 0, cost_usd: 0, backlog: 0 });
    expect(model.calls).toBe(0);
  });

  it("EX-5.9 an agent with k-owner calls pause on F3, then resume: F3 reads \"Paused by Dana Whitfield on Dec 16\" in Memory, then Active again", async () => {
    const w = W();
    expect((await memoryTool(w, w.keys.owner, { action: "pause", rule_id: w.rules.F3 })).isError).toBe(false);
    const paused = await forgetRow(w, "F3");
    expect(rowText(paused)).toContain("Paused by Dana Whitfield on Dec 16");
    expect((await memoryTool(w, w.keys.owner, { action: "resume", rule_id: w.rules.F3 })).isError).toBe(false);
    expect((await forgetRow(w, "F3")).state).toBe("active");
  });

  it("EX-5.10 an agent with k-marcus (steward) and Marcus's 8-line digest calls decide_digest with 7 line ids: the 7 lines apply and the 8th is recorded unticked", async () => {
    const w = W();
    const ids = Array.from({ length: 8 }, (_, i) => w.notes[`Digest note ${i + 1}`].id);
    await seed(w, { open_digests: [{ rule: w.rules.F1, reviewer: "marcus", filed_at: "2026-12-16T06:05:00.000Z", lines: ids.map((node_id) => ({ node_id, verdict: "retire" as const, reason: "Superseded by the Q4 sheet." })) }] });
    const d = (await digestsOf(w, w.p.marcus)).find((x) => linesOf(x).length === 8);
    expect(d, "the 8-line digest").toBeTruthy();
    const lines = linesOf(d);
    const r = await memoryTool(w, w.keys.marcus, { action: "decide_digest", request_id: d.id, approve_line_ids: lines.slice(0, 7).map((l: any) => l.id) });
    expect(r.isError, r.raw).toBe(false);
    const outcomes = r.data.outcomes as any[];
    expect(outcomes.filter((o) => o.outcome === "approved").length).toBe(7);
    expect(outcomes.find((o) => o.line_id === lines[7].id)?.outcome).toBe("unticked");
    for (const l of lines.slice(0, 7)) expect(await isArchived(w, l.node_id)).toBe(true);
    expect(await isArchived(w, lines[7].node_id)).toBe(false);
  });

  it("EX-5.11 with k-owner, then k-tom, each calls restore on a note F1 retired: with k-owner the note is unarchived; with k-tom 403 forbidden_role with the hint \"use ask_restore\"", async () => {
    const w = W();
    const retired = await retiredOf(w, w.rules.F1);
    expect(retired.length).toBeGreaterThanOrEqual(2);
    const [a, b] = retired.map((x: any) => x.node_id);
    const tom = await memoryTool(w, w.keys.tom, { action: "restore", node_id: b });
    expectToolError(tom, "forbidden_role");
    expect(tom.raw).toContain("use ask_restore");
    expect(await isArchived(w, b)).toBe(true);
    const own = await memoryTool(w, w.keys.owner, { action: "restore", node_id: a });
    expect(own.isError, own.raw).toBe(false);
    expect(await isArchived(w, a)).toBe(false);
    expect((await getNote(w, a)).status).toBe(200);
  });

  it("EX-5.12 an agent with k-owner calls context_memory_rules with {action: \"erase\"}: 400 invalid_action, listing the valid actions", async () => {
    const w = W();
    const r = await memoryTool(w, w.keys.owner, { action: "erase" });
    expectToolError(r, "invalid_action");
    for (const a of ["list", "get", "preview", "create", "update", "remove", "pause", "resume", "run", "set_budget", "set_autopilot", "list_retired", "restore", "ask_restore", "decide_digest"]) expect(r.raw).toContain(a);
  });

  it("EX-5.13 an agent with k-sam (superadmin, not a member of nw) calls list for nw: 403 not_a_member", async () => {
    const w = W();
    const r = await memoryTool(w, w.keys.sam, { action: "list" });
    expectToolError(r, "not_a_member");
    for (const leak of NAMES) expect(r.raw).not.toContain(leak);
  });

  it("EX-5.14 an MCP client with no key calls list for nw: 401 unauthenticated", async () => {
    const w = W();
    const r = await memoryTool(w, undefined, { action: "list" });
    expect(r.raw).toContain("unauthenticated");
    for (const leak of NAMES) expect(r.raw).not.toContain(leak);
  });

  it("EX-5.15 an agent with a key created by Chris, after Chris was removed from nw, calls list, pause or run: 404 not_found; Chris's rule F4 is owned by Dana", async () => {
    const w = W();
    const rm = await jsonRequest(w.app, "DELETE", `/nests/${w.nw}/collaborators/${w.collab.chris}`, undefined, w.p.dana.apiKey);
    expect(rm.status, JSON.stringify(rm.data)).toBeLessThan(300);
    for (const args of [{ action: "list" }, { action: "pause", rule_id: w.rules.F4 }, { action: "run", rule_id: w.rules.F4 }]) expectToolError(await memoryTool(w, w.keys.chris, args), "not_found");
    expect(rowText((await forgetRow(w, "F4"))?.owner)).toContain("Dana Whitfield");
    expect((await forgetRow(w, "F4")).state).toBe("active");
  });
});

describe("story 5 — preview over MCP", () => {
  const CUSTOMERS = [
    ...Array.from({ length: 17 }, (_, i) => ({ folder: "/customers", title: `Old contact ${i + 1}`, at: "2026-05-18T09:00:00.000Z" })),
    ...Array.from({ length: 47 }, (_, i) => ({ folder: "/customers", title: `Recent contact ${i + 1}`, at: "2026-11-01T09:00:00.000Z" })),
  ];
  const W = useWorld({ notes: CUSTOMERS });

  it("EX-5.7 an agent with k-owner calls preview with the draft from EX-2a.1: {matched: 64, due: 17, samples: [≤ 5 × {node_id, title, verdict, reason, newer_node_id?}], estimated_run_cost_usd, lines_left_this_week: 16}; nothing else is written", async () => {
    const w = W();
    const before = await memory(w, w.p.dana);
    const r = await memoryTool(w, w.keys.owner, { action: "preview", draft: DRAFT_2A1.config });
    expect(r.isError, r.raw).toBe(false);
    expect(r.data).toMatchObject({ matched: 64, due: 17, lines_left_this_week: 16 });
    expect(r.data.samples.length).toBeLessThanOrEqual(5);
    for (const s of r.data.samples) for (const k of ["node_id", "title", "verdict", "reason"]) expect(s).toHaveProperty(k);
    expect(typeof r.data.estimated_run_cost_usd).toBe("number");
    const after = await memory(w, w.p.dana);
    expect(after.data.forget.length).toBe(before.data.forget.length);
    expect(after.data.settings.used_this_week).toBe(before.data.settings.used_this_week);
  });
});
