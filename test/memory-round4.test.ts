/**
 * Memory, round 4 (eval-r2.md and security-review-r2.md):
 * - R2-S1 (EX-2a.28): turns already paid are recorded when a later turn hits the cap or fails, in runs and previews.
 * - R2-S2: the judge can name only notes the run could read, and a digest shows the
 *   newer or surviving note only to a viewer who can open it.
 * - EX-1.26: "Asked" is the server's to say (`asked` on the 403), so it survives a reload.
 * - EX-1.16: readers don't see the folder that holds the rule documents.
 * - N-R2-2: ask-access answers 404 to a non-member who isn't a superadmin.
 */
import { describe, it, expect, afterEach } from "vitest";
import { useWorld, memory, memoryPath, req, run, model, digestsOf, linesOf, type World } from "./memory/fixture.js";
import { capState, digestView, HIDDEN_NOTE } from "../src/memory/service.js";
import { listRules, insertDigest, getDigest } from "../src/memory/store.js";

const OLD = "2026-05-01T09:00:00.000Z";
const RECENT = "2026-12-01T09:00:00.000Z";
const usage = { input_tokens: 4000, output_tokens: 400 };
const toolTurn = (name: string, input: Record<string, unknown>) => () => ({
  content: [{ type: "tool_use", id: `tu_${name}_${Math.random().toString(36).slice(2, 7)}`, name, input }],
  stop_reason: "tool_use",
  usage,
});
const textTurn = (v: Record<string, unknown>) => () => ({ content: [{ type: "text", text: JSON.stringify(v) }], stop_reason: "end_turn", usage });

afterEach(() => model.reset());

describe("round 4 — turns already paid are recorded (R2-S1)", () => {
  const W = useWorld({ noHistory: true, notes: [{ folder: "/pricing", title: "Half-judged pricing note", at: OLD }] });

  it("a model error on turn 2: the run records turn 1's cost and both calls", async () => {
    const w: World = W();
    const before = (await capState(w.nw)).spent;
    model.raw = [toolTurn("search_nest", { query: "pricing" })];
    model.failFrom = 2;
    const r = await run(w, w.p.dana, "F1");
    expect(r.status, r.text).toBe(200);
    expect(r.data.status).toBe("failed");
    expect(r.data.model_calls).toBe(2);
    expect(r.data.cost_usd).toBeGreaterThan(0);
    const after = (await capState(w.nw)).spent;
    expect(after - before).toBeCloseTo(r.data.cost_usd, 4);
  });

  it("the cap is reached on turn 2: the run stops at the cap and still records turn 1", async () => {
    const w: World = W();
    const before = (await capState(w.nw)).spent;
    // Turn 1 turns out to cost more than the whole cap, so turn 2 can't reserve.
    model.raw = [() => ({ ...toolTurn("search_nest", { query: "pricing" })(), usage: { input_tokens: 100_000_000, output_tokens: 0 } })];
    const r = await run(w, w.p.dana, "F1");
    expect(r.status, r.text).toBe(200);
    expect(r.data.status).toBe("cap");
    expect(r.data.model_calls).toBe(1);
    expect(r.data.cost_usd).toBeGreaterThan(0);
    const after = (await capState(w.nw)).spent;
    expect(after - before).toBeCloseTo(r.data.cost_usd, 4);
  });
});

describe("round 4 — a preview records turns already paid (R2-S1)", () => {
  const W = useWorld({ noHistory: true, notes: [{ folder: "/pricing", title: "Half-judged pricing note", at: OLD }] });

  it("a preview whose note fails on turn 2 records turn 1's cost", async () => {
    const w: World = W();
    const rule = (await listRules(w.nw)).find((x) => x.name === "Superseded pricing notes")!;
    const before = (await capState(w.nw)).spent;
    model.raw = [toolTurn("search_nest", { query: "pricing" })];
    model.failFrom = 2;
    const r = await req(w, w.p.dana, "POST", memoryPath(w.nw, "/preview"), { draft: rule.config, sample_size: 1 });
    expect(r.status, r.text).toBe(200);
    const after = (await capState(w.nw)).spent;
    expect(after - before).toBeGreaterThan(0);
  });
});

describe("round 4 — notes the judge names (R2-S2)", () => {
  const W = useWorld({
    noHistory: true,
    notes: [
      { folder: "/pricing", title: "Old reseller pricing", at: OLD },
      { folder: "/pricing", title: "Old partner pricing", at: OLD },
      { folder: "/pricing", title: "Current reseller pricing", at: RECENT },
    ],
  });

  it("a retire naming an id outside the run's notes keeps no link; a merge into one is no merge", async () => {
    const w: World = W();
    const ruleDoc = (await listRules(w.nw))[0].nodeId;
    model.verdicts.set("Old reseller pricing", { verdict: "retire", reason: "Superseded.", newerNodeId: "nodes/does/not-exist" });
    model.verdicts.set("Old partner pricing", { verdict: "merge", reason: "Same thing.", survivorNodeId: ruleDoc });
    const r = await run(w, w.p.dana, "F1");
    expect(r.status, r.text).toBe(200);
    const lines = (await digestsOf(w, w.p.marcus)).flatMap(linesOf);
    const retire = lines.find((l: any) => l.node_id === w.notes["Old reseller pricing"].id);
    expect(retire?.verdict).toBe("retire");
    expect(retire?.newer_node_id ?? null).toBeNull();
    expect(lines.some((l: any) => l.node_id === w.notes["Old partner pricing"].id)).toBe(false);
  });

  it("a digest line names a note the viewer can't open: no title, no excerpt, no id", async () => {
    const w: World = W();
    const ruleDoc = (await listRules(w.nw))[0].nodeId; // readable by editors, hidden from readers
    const target = w.notes["Old reseller pricing"];
    const base = { id: "l1", node_id: target.id, reason: "Superseded.", version: 1, title: target.title, path: "/pricing", tags: [] };
    const id = await insertDigest({
      nestId: w.nw, ruleId: null, ruleName: "Probe", reviewerId: w.p.marcus.userId, routedAs: "Came to you as steward of /pricing",
      requestedBy: w.p.dana.email, filedAt: new Date().toISOString(), source: "run", runId: null,
      lines: [
        { ...base, verdict: "retire", newer_node_id: ruleDoc },
        { ...base, id: "l2", verdict: "merge", survivor_node_id: ruleDoc },
      ],
    });
    const d = (await getDigest(id))!;
    const rita = await digestView(d, w.p.rita.userId);
    const text = JSON.stringify(rita);
    expect(text).not.toContain(ruleDoc);
    const [retire, merge] = rita.lines as any[];
    expect(retire).toMatchObject({ newer_node_id: null, newer_title: null, newer_hidden: true, hidden_note_text: HIDDEN_NOTE });
    expect(merge.merge.stays).toMatchObject({ node_id: null, title: HIDDEN_NOTE, excerpt: "", hidden: true });
    const dana = await digestView(d, w.p.dana.userId);
    expect((dana.lines as any[])[0].newer_node_id).toBe(ruleDoc);
    expect((dana.lines as any[])[0].newer_hidden).toBe(false);
  });
});

describe("round 4 — access", () => {
  const W = useWorld({ noHistory: true });

  it("EX-1.26 the 403 says asked: false until Sam asks, then asked: true on every later read", async () => {
    const w: World = W();
    expect((await memory(w, w.p.sam)).data.asked).toBe(false);
    expect((await req(w, { cookie: w.p.sam.cookie }, "POST", memoryPath(w.nw, "/ask-access"), {})).status).toBe(200);
    for (let i = 0; i < 2; i++) {
      const r = await memory(w, w.p.sam);
      expect(r.status).toBe(403);
      expect(r.data.asked).toBe(true);
    }
  });

  it("N-R2-2 a non-member who isn't a superadmin gets 404 from ask-access", async () => {
    const w: World = W();
    const r = await req(w, w.p.jordan, "POST", memoryPath(w.nw, "/ask-access"), {});
    expect(r.status).toBe(404);
  });

  it("EX-1.16 Rita's folder list has no agents/memory, and agents counts only what she can read; Dana's has it", async () => {
    const w: World = W();
    const paths = (r: any) => (r.data.folders ?? []).map((f: any) => String(f.path ?? f));
    const ritaRes = await req(w, w.p.rita, "GET", `/nests/${w.nw}/folders`);
    const rita = paths(ritaRes);
    expect(rita.some((p: string) => /agents\/memory/.test(p))).toBe(false);
    // "agents" stays only for what she can read there (a Learn agent): nothing hidden counts toward it.
    const agents = (ritaRes.data.folders ?? []).find((f: any) => f.path === "agents");
    if (agents) expect(agents.total).toBe(agents.count);
    const dana = paths(await req(w, w.p.dana, "GET", `/nests/${w.nw}/folders`));
    expect(dana.some((p: string) => /agents\/memory/.test(p))).toBe(true);
  });

  it("EX-1.16 Rita's census (sidebar and Documents tree) hides the same folders as /folders; Dana's census has them", async () => {
    const w: World = W();
    const census = async (who: any) => ((await req(w, who, "GET", `/nests/${w.nw}/census`)).data.census.folders as any[]).map((f) => f.path).sort();
    const folders = async (who: any) => ((await req(w, who, "GET", `/nests/${w.nw}/folders`)).data.folders as any[]).map((f) => f.path).sort();
    const rita = await census(w.p.rita);
    expect(rita.some((p: string) => /agents\/memory/.test(p))).toBe(false);
    expect(rita).toEqual(await folders(w.p.rita));
    expect((await census(w.p.dana)).some((p: string) => /agents\/memory/.test(p))).toBe(true);
  });
});

describe("round 4 — an agents folder that holds only Memory's rules (EX-1.16)", () => {
  const W = useWorld({ noRules: true });
  it("Rita sees no agents folder at all, in /folders or /census", async () => {
    const w: World = W();
    const made = await req(w, w.p.dana, "POST", memoryPath(w.nw, "/rules"), {
      kind: "forget",
      name: "Probe rule",
      config: { scope: { folders: ["/pricing"], tags: [] }, due_when: { untouched_days: 120 }, prompt: "Retire it if replaced.", cadence: { unit: "week", every: 1, weekday: "mon", at: "06:00" } },
    });
    expect(made.status, made.text).toBe(201);
    const paths = (list: any[]) => list.map((f) => String(f.path));
    const danaCensus = paths((await req(w, w.p.dana, "GET", `/nests/${w.nw}/census`)).data.census.folders);
    expect(danaCensus).toContain("agents/memory");
    expect(danaCensus.filter((p) => p === "agents" || p.startsWith("agents/")).every((p) => p === "agents" || p.startsWith("agents/memory"))).toBe(true);
    const ritaCensus = paths((await req(w, w.p.rita, "GET", `/nests/${w.nw}/census`)).data.census.folders);
    const ritaFolders = paths((await req(w, w.p.rita, "GET", `/nests/${w.nw}/folders`)).data.folders);
    for (const list of [ritaCensus, ritaFolders]) expect(list.filter((p) => p === "agents" || p.startsWith("agents/"))).toEqual([]);
  });
});

describe("Rollup C — a Memory notice is an inbox row too", () => {
  const W = useWorld();

  it("notify() writes the ledger notice and an unread memory_notice inbox row (digest class), so the email digests carry it", async () => {
    const w: World = W();
    const { notify } = await import("../src/memory/service.js");
    const { getDb } = await import("../src/db/client.js");
    await notify(w.nw, w.p.dana.userId, { kind: "auto_paused", rule_id: "rule-x", title: "paused", text: "\"Rule X\" paused itself." });
    const rows = (await getDb().all("SELECT kind, subject_id, message, email_class, read_at FROM notifications WHERE nest_id = ? AND LOWER(user_email) = LOWER(?) AND kind = 'memory_notice'", [w.nw, w.p.dana.email])) as any[];
    expect(rows).toHaveLength(1);
    // Keyed by its own ledger row, so reading it closes exactly that notice (review F4).
    const ledger = (await getDb().all("SELECT id FROM memory_events WHERE nest_id = ? AND kind = 'notice' AND user_id = ? AND data_json LIKE '%rule-x%'", [w.nw, w.p.dana.userId])) as any[];
    expect(ledger).toHaveLength(1);
    expect(rows[0]).toMatchObject({ subject_id: ledger[0].id, message: "\"Rule X\" paused itself.", email_class: "digest", read_at: null });
  });
});
