/**
 * Story 3: retire and merge proposals (EX-3.1 to EX-3.25).
 * The digest of EX-3.1 is produced by a real F1 run (Run now by Dana) with
 * scripted verdicts; other digests are seeded through the history seam.
 * EX-3.3, EX-3.24 and EX-3.25 are screen-only: Playwright, tests/features/memory/.
 * Written blind to the implementation.
 */
import { describe, it, expect } from "vitest";
import {
  useWorld, memory, memoryPath, req, expectError, rowText, forgetRow, model, seed, setClock, run, addNote, editNote, getNote,
  retiredOf, keptOf, rulePage, digestsOf, allDigests, linesOf, isArchived, decide, session, restore, askRestore, searchNest,
  mcpTool, memoryTool, agentTool, expectToolError, jsonRequestAs, NOW, WEEK_RESETS, CONTROL_ROOM_MEMORY,
  type World, type Verdict,
} from "./fixture.js";

const workItems = (data: any): any[] => (Array.isArray(data) ? data : data?.items ?? data?.work ?? data?.rows ?? []);
const OLD = "2026-05-01T09:00:00.000Z";
const RECENT = "2026-12-01T09:00:00.000Z";
const RETIRE5 = ["Q3 2026 pricing — Standard and Growth tiers", "Partner discount sheet (2025)", "Old price calculator notes", "Pilot pricing — Northwind Labs", "Bundle pricing — 2025 launch"];
const REFRESH2 = ["Pricing objection handling", "Enterprise tier FAQ"];
const MERGED = "Discount approval matrix (2025)";
const SURVIVOR = "Discount approvals — who signs";
const MERGE_REASON = 'Same rules as "Discount approvals — who signs", which has the November changes. That one stays.';
/** Visible strings only: every string value in a JSON tree. */
const strings = (v: any): string[] => (typeof v === "string" ? [v] : v && typeof v === "object" ? Object.values(v).flatMap(strings) : []);

describe("story 3 — Marcus's digest from F1", () => {
  const W = useWorld({
    notes: [
      ...[...RETIRE5, ...REFRESH2, MERGED].map((title) => ({ folder: "/pricing", title, at: OLD })),
      { folder: "/pricing", title: "Q4 2026 pricing", at: RECENT },
      { folder: "/pricing", title: SURVIVOR, at: RECENT },
      { folder: "/pricing", title: "Competitor pricing — Ledgerly (Feb)", at: RECENT },
      { folder: "/pricing", title: "Competitor scan — Ledgerly (Nov 12)", at: RECENT },
      { folder: "/pricing", title: "Multi-year discount — notes", at: RECENT },
      { folder: "/pricing", title: "Multi-year terms — 2026", at: RECENT },
    ],
  });
  let digest: any;
  const versions: Record<string, number> = {};

  async function marcusDigest(w: World) {
    const list = await digestsOf(w, w.p.marcus);
    return list.find((d) => linesOf(d).length === 8);
  }

  it("EX-3.1 F1 filed Marcus a digest of 8 lines (5 retire, 2 refresh, 1 merge); he opens My Work: one deletion-request row \"Forget digest · Superseded pricing notes · 8 lines\"; headline \"This rule proposes retiring 5, refreshing 2 and merging 1.\" with \"Came to you as steward of /pricing\"", async () => {
    const w = W();
    const q4 = w.notes["Q4 2026 pricing"].id;
    for (const t of RETIRE5) model.verdicts.set(t, { verdict: "retire", reason: 'Superseded by "Q4 2026 pricing".', newerNodeId: q4 });
    for (const t of REFRESH2) model.verdicts.set(t, { verdict: "refresh", reason: "The tiers changed in Q4.", proposedContent: `# ${t}\n\nUpdated for Q4 2026.` } as Verdict);
    model.verdicts.set(MERGED, { verdict: "merge", reason: MERGE_REASON, survivorNodeId: w.notes[SURVIVOR].id });
    for (const t of [...RETIRE5, ...REFRESH2, MERGED, SURVIVOR]) versions[t] = (await getNote(w, w.notes[t].id)).data.node.version;
    const r = await run(w, w.p.dana, "F1");
    expect(r.status, r.text).toBe(200);
    digest = await marcusDigest(w);
    expect(digest, "an 8-line digest to Marcus").toBeTruthy();
    const work = await session(w, w.p.marcus, "GET", "/me/work");
    const rows = workItems(work.data).filter((x) => JSON.stringify(x).includes("Forget digest · Superseded pricing notes · 8 lines"));
    expect(rows.length).toBe(1);
    expect(JSON.stringify(digest)).toContain("This rule proposes retiring 5, refreshing 2 and merging 1.");
    expect(JSON.stringify(digest)).toContain("Came to you as steward of /pricing");
  });

  it("EX-3.2 Marcus reads the lines: each has its verdict, note title, path and reason, and for retire or merge a link to the newer note; all are ticked; the word \"delete\" appears nowhere", async () => {
    const w = W();
    digest = await marcusDigest(w);
    const lines = linesOf(digest);
    expect(lines.length).toBe(8);
    for (const l of lines) {
      for (const k of ["verdict", "title", "path", "reason"]) expect(l[k], `${l.title} ${k}`).toBeTruthy();
      if (l.verdict === "retire") expect(l.newer_node_id, l.title).toBeTruthy();
      if (l.verdict === "merge") expect(l.survivor_node_id ?? l.newer_node_id, l.title).toBeTruthy();
      expect(l.ticked ?? true).toBe(true);
    }
    expect(strings(digest).join(" ")).not.toMatch(/delete/i);
  });

  it("EX-3.6 Marcus views the merge line for \"Discount approval matrix (2025)\" into \"Discount approvals — who signs\": both notes with a one-line excerpt; the first \"Archived on approval\", the second \"Stays\"; the reason as given", async () => {
    const w = W();
    const line = linesOf(await marcusDigest(w)).find((l: any) => l.verdict === "merge");
    expect(line, "merge line").toBeTruthy();
    const t = JSON.stringify(line);
    expect(t).toContain(MERGED);
    expect(t).toContain(SURVIVOR);
    expect(t).toContain("Archived on approval");
    expect(t).toContain("Stays");
    expect(line.reason).toBe(MERGE_REASON);
  });

  it("EX-3.11 Dana (owner) and Chris (admin), neither the routed reviewer, open Marcus's digest and send its decide request: the pane is read-only; POST /api/nests/nw/deletion-requests/{id}/decide returns HTTP 403 not_reviewer", async () => {
    const w = W();
    const d = await marcusDigest(w);
    expect(d, "Marcus's digest").toBeTruthy();
    for (const who of [w.p.dana, w.p.chris]) {
      const r = await decide(w, who, d.id, linesOf(d).map((l: any) => l.id));
      expectError(r, 403, "not_reviewer");
    }
    const asDana = (await allDigests(w)).find((x) => x.id === d.id);
    expect(asDana?.can_decide ?? false).toBe(false);
    expect(linesOf(await marcusDigest(w)).length).toBe(8);
  });

  it("EX-3.12 Tom (editor) opens Marcus's digest link and sends its decide request: read-only; HTTP 403 not_reviewer", async () => {
    const w = W();
    const d = await marcusDigest(w);
    expect(d, "Marcus's digest").toBeTruthy();
    expectError(await decide(w, w.p.tom, d.id, linesOf(d).map((l: any) => l.id)), 403, "not_reviewer");
  });

  it("EX-3.4 Marcus clicks \"Approve 8\": the 5 retire notes are archived; for the merge, \"Archived on approval\" is archived and \"Stays\" is unchanged; the 2 refresh edits are published as new versions; the row turns Done; 6 archived notes listed with Restore; F1's Retired tab grows by 6", async () => {
    const w = W();
    const d = await marcusDigest(w);
    expect(d, "Marcus's digest").toBeTruthy();
    const retiredBefore = (await retiredOf(w, w.rules.F1)).length;
    const r = await decide(w, w.p.marcus, d.id, linesOf(d).map((l: any) => l.id));
    expect(r.status, r.text).toBe(200);
    expect(r.data.outcomes.length).toBe(8);
    for (const o of r.data.outcomes) expect(o.outcome).toBe("approved");
    for (const t of [...RETIRE5, MERGED]) expect(await isArchived(w, w.notes[t].id), t).toBe(true);
    expect(await isArchived(w, w.notes[SURVIVOR].id)).toBe(false);
    expect((await getNote(w, w.notes[SURVIVOR].id)).data.node.version).toBe(versions[SURVIVOR]);
    for (const t of REFRESH2) expect((await getNote(w, w.notes[t].id)).data.node.version, t).toBeGreaterThan(versions[t]);
    const after = (await allDigests(w)).find((x) => x.id === d.id);
    expect(JSON.stringify(after?.status ?? after)).toMatch(/done/i);
    const retired = await retiredOf(w, w.rules.F1);
    expect(retired.length).toBe(retiredBefore + 6);
    for (const row of retired) expect(row.can_restore ?? JSON.stringify(row).includes("Restore")).toBeTruthy();
  });

  it("EX-3.13 Marcus approved the retire of \"Q3 2026 pricing — Standard and Growth tiers\": nest search, MCP context_search and folder listing do not return the archived note", async () => {
    const w = W();
    const title = "Q3 2026 pricing — Standard and Growth tiers";
    const id = w.notes[title].id;
    expect(await searchNest(w, w.p.dana, "Growth tier price")).not.toContain(id);
    const s = await mcpTool(w, w.keys.owner, w.nw, "context_search", { query: "Growth tier price" });
    expect(s.raw).not.toContain(id);
    const list = await mcpTool(w, w.keys.owner, w.nw, "context_list", { folder: "pricing" });
    expect(list.raw).not.toContain(id);
    const read = await mcpTool(w, w.keys.owner, w.nw, "context_get", { node_id: id });
    expect(read.raw).toContain("archived");
    expect(read.raw).not.toContain("# " + title);
  });

  it("EX-3.14 Dana clicks Restore on F1's Retired tab for \"Q3 2026 pricing — Standard and Growth tiers\": unarchived through the existing unarchive and searchable again; the row reads \"Restored by Dana Whitfield · Dec 16\"; F1's restore count rises by 1; F1 stores a next look at Dec 16 + 90 days", async () => {
    const w = W();
    const id = w.notes["Q3 2026 pricing — Standard and Growth tiers"].id;
    const before = (await rulePage(w, w.rules.F1)).data?.stats?.restores ?? 0;
    const r = await restore(w, w.p.dana, id);
    expect(r.status, r.text).toBe(200);
    expect(r.data).toMatchObject({ node_id: id, autopilot_dropped: false });
    expect(await isArchived(w, id)).toBe(false);
    expect(await searchNest(w, w.p.dana, "Q3 2026 pricing")).toContain(id);
    const row = (await retiredOf(w, w.rules.F1)).find((x: any) => JSON.stringify(x).includes(id));
    expect(JSON.stringify(row)).toContain("Restored by Dana Whitfield · Dec 16");
    expect((await rulePage(w, w.rules.F1)).data.stats.restores).toBe(before + 1);
    const kept = (await keptOf(w, w.rules.F1)).find((x: any) => JSON.stringify(x).includes(id));
    expect(String(kept?.next_look).slice(0, 10)).toBe("2027-03-16");
  });

  it("EX-3.16 Marcus on F1's Retired tab; he approved the retire of X, Dana approved the retire of Y; he sends restore for Y: X shows Restore, Y shows \"Ask to restore\"; HTTP 403 not_your_approval; Y stays archived", async () => {
    const w = W();
    const x = w.notes["Partner discount sheet (2025)"].id;
    const y = await addNote(w, { folder: "/ops", title: "Ops pricing memo (old)", at: OLD });
    await seed(w, { open_digests: [{ rule: w.rules.F1, reviewer: "dana", filed_at: "2026-12-16T09:00:00.000Z", lines: [{ node_id: y.id, verdict: "retire", reason: "Superseded." }] }] });
    const dd = (await digestsOf(w, w.p.dana)).find((d) => JSON.stringify(d).includes(y.id));
    expect(dd, "Dana's digest").toBeTruthy();
    expect((await decide(w, w.p.dana, dd.id, linesOf(dd).map((l: any) => l.id))).status).toBe(200);
    const rows = await retiredOf(w, w.rules.F1, w.p.marcus);
    const rx = rows.find((r: any) => JSON.stringify(r).includes(x));
    const ry = rows.find((r: any) => JSON.stringify(r).includes(y.id));
    expect(rx?.can_restore).toBe(true);
    expect(ry?.can_restore).toBe(false);
    expect(JSON.stringify(ry)).toContain("Ask to restore");
    expectError(await restore(w, w.p.marcus, y.id), 403, "not_your_approval");
    expect(await isArchived(w, y.id)).toBe(true);
  });

  it("EX-3.17 Tom (editor) on F1's Retired tab clicks \"Ask to restore\" on X, then sends a direct restore for X: the direct request returns HTTP 403 forbidden_role; the ask creates one My Work item each for Dana and Chris \"Tom Reyes asks to restore a note\" with Restore, \"Keep it retired\" and \"Open in Memory\"; X stays archived", async () => {
    const w = W();
    const x = w.notes["Old price calculator notes"].id;
    const ask = await askRestore(w, w.p.tom, x);
    expect(ask.status, ask.text).toBe(200);
    expect(ask.data.request_id).toBeTruthy();
    expectError(await restore(w, w.p.tom, x), 403, "forbidden_role");
    for (const who of [w.p.dana, w.p.chris]) {
      const items = workItems((await session(w, who, "GET", "/me/work")).data).filter((i) => JSON.stringify(i).includes("Tom Reyes asks to restore a note"));
      expect(items.length, who.name).toBe(1);
      for (const s of ["Restore", "Keep it retired", "Open in Memory"]) expect(JSON.stringify(items[0])).toContain(s);
    }
    expect(await isArchived(w, x)).toBe(true);
  });

  it("EX-3.18 Rita (reader) requests GET /api/nests/nw/memory/rules/F1/retired: HTTP 404 not_found", async () => {
    const w = W();
    expectError(await req(w, w.p.rita, "GET", memoryPath(w.nw, `/rules/${w.rules.F1}/retired`)), 404, "not_found");
  });

  it("EX-3.19 an agent with key k-owner calls propose_retire on \"Competitor pricing — Ledgerly (Feb)\" with reason \"Replaced by Competitor scan — Ledgerly (Nov 12)\": one document_archive request with 1 line is filed to Marcus; it counts 1 against this week's budget; the note is not archived", async () => {
    const w = W();
    const id = w.notes["Competitor pricing — Ledgerly (Feb)"].id;
    const used = (await memory(w, w.p.dana)).data.settings.used_this_week;
    const r = await agentTool(w, w.keys.owner, "propose_retire", { node_id: id, reason: "Replaced by Competitor scan — Ledgerly (Nov 12)", newer_node_id: w.notes["Competitor scan — Ledgerly (Nov 12)"].id });
    expect(r.isError, r.raw).toBe(false);
    expect(r.raw).toContain("request_id");
    const d = (await digestsOf(w, w.p.marcus)).filter((x) => JSON.stringify(x).includes(id));
    expect(d.length).toBe(1);
    expect(linesOf(d[0]).length).toBe(1);
    expect((await memory(w, w.p.dana)).data.settings.used_this_week).toBe(used + 1);
    expect(await isArchived(w, id)).toBe(false);
  });

  it("EX-3.21 an agent with key k-owner calls propose_merge of \"Multi-year discount — notes\" into \"Multi-year terms — 2026\": one 1-line digest with a merge line, survivor \"Multi-year terms — 2026\"; on approval only \"Multi-year discount — notes\" is archived", async () => {
    const w = W();
    const from = w.notes["Multi-year discount — notes"].id;
    const into = w.notes["Multi-year terms — 2026"].id;
    const r = await agentTool(w, w.keys.owner, "propose_merge", { node_id: from, into_node_id: into, reason: "Says the same; the other is newer" });
    expect(r.isError, r.raw).toBe(false);
    const d = (await digestsOf(w, w.p.marcus)).find((x) => JSON.stringify(x).includes(from));
    expect(d, "the merge digest").toBeTruthy();
    expect(linesOf(d).length).toBe(1);
    const line = linesOf(d)[0];
    expect(line.verdict).toBe("merge");
    expect(JSON.stringify(line)).toContain("Multi-year terms — 2026");
    expect((await decide(w, w.p.marcus, d.id, [line.id])).status).toBe(200);
    expect(await isArchived(w, from)).toBe(true);
    expect(await isArchived(w, into)).toBe(false);
  });

  it("EX-3.22 the judging agent inside an F1 run lists its tools, then calls archive: its tools are exactly search_nest, list_nodes, read_node, propose_edit, propose_retire and propose_merge; the call returns unknown_tool", async () => {
    const w = W();
    await addNote(w, { folder: "/pricing", title: "Judge tools probe", at: OLD });
    model.raw = [
      () => ({ content: [{ type: "tool_use", id: "tu_archive", name: "archive", input: { node_id: "nodes/pricing/judge-tools-probe" } }], stop_reason: "tool_use", usage: { input_tokens: 10, output_tokens: 5 } }),
      () => ({ content: [{ type: "text", text: JSON.stringify({ verdict: "keep", reason: "Current." }) }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } }),
    ];
    const r = await run(w, w.p.dana, "F1");
    expect(r.status, r.text).toBe(200);
    expect(model.requests.length).toBeGreaterThanOrEqual(2);
    const tools = (model.requests[0].tools ?? []).map((t: any) => t.name).sort();
    expect(tools).toEqual(["list_nodes", "propose_edit", "propose_merge", "propose_retire", "read_node", "search_nest"]);
    expect(JSON.stringify(model.requests[1])).toContain("unknown_tool");
    expect(await isArchived(w, w.notes["Judge tools probe"].id)).toBe(false);
  });

  it("EX-3.23 Dana (owner) and Chris (admin) look for any way to permanently remove a note in Memory, rule pages, the digest pane and Control room, and inspect the memory routes and context_memory_rules actions: none exists; no visible text contains \"delete\"", async () => {
    const w = W();
    const node = encodeURIComponent(w.notes["Bundle pricing — 2025 launch"].id);
    for (const who of [w.p.dana, w.p.chris]) {
      for (const [m, path] of [
        ["DELETE", memoryPath(w.nw, `/retired/${node}`)],
        ["POST", memoryPath(w.nw, `/retired/${node}/delete`)],
        ["POST", memoryPath(w.nw, `/retired/${node}/purge`)],
        ["POST", memoryPath(w.nw, `/retired/${node}/remove`)],
        ["DELETE", memoryPath(w.nw, `/rules/${w.rules.F1}/retired/${node}`)],
      ] as const) {
        const r = await req(w, who, m, path);
        expect(r.status, `${m} ${path}`).toBe(404);
      }
      for (const path of [memoryPath(w.nw), memoryPath(w.nw, `/rules/${w.rules.F1}`), memoryPath(w.nw, `/rules/${w.rules.F1}/retired`), memoryPath(w.nw, `/rules/${w.rules.F1}/kept`), memoryPath(w.nw, `/rules/${w.rules.F1}/runs`)]) {
        const r = await req(w, who, "GET", path);
        expect(r.status, path).toBe(200);
        expect(strings(r.data).join(" "), path).not.toMatch(/delete/i);
      }
      for (const d of await digestsOf(w, who)) expect(strings(d).join(" ")).not.toMatch(/delete/i);
    }
    const list = await w.app.request(`/nests/${w.nw}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${w.keys.owner}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    const text = await list.text();
    expect(text).toContain("context_memory_rules");
    const schema = text.slice(text.indexOf("context_memory_rules"));
    const actions = schema.match(/"enum":\[([^\]]*)\]/)?.[1] ?? "";
    expect(actions).toContain("list_retired");
    expect(actions).not.toMatch(/delete|purge|erase|destroy|archive/i);
    for (const action of ["delete", "purge", "archive"]) expectToolError(await memoryTool(w, w.keys.owner, { action, node_id: node }), "invalid_action");
  });

  it("EX-3.20 an agent with key k-owner, 25 of 25 lines used this week, calls propose_retire: error review_budget_used with resets_at 2026-12-21T00:00:00Z; nothing is filed", async () => {
    const w = W();
    const used = (await memory(w, w.p.dana)).data.settings.used_this_week;
    await seed(w, { runs: [{ rule: w.rules.F1, at: "2026-12-16T09:30:00.000Z", trigger: "run_now", due: 25 - used, judged: 25 - used, lines: 25 - used, reviewer: "marcus", cost_usd: 0 }] });
    expect((await memory(w, w.p.dana)).data.settings.used_this_week).toBe(25);
    const before = (await allDigests(w)).length;
    const id = w.notes["Competitor scan — Ledgerly (Nov 12)"].id;
    const r = await agentTool(w, w.keys.owner, "propose_retire", { node_id: id, reason: "Old." });
    expectToolError(r, "review_budget_used");
    expect(r.raw).toMatch(/2026-12-21T00:00:00(\.000)?Z/);
    expect((await allDigests(w)).length).toBe(before);
  });
});

describe("story 3 — line-by-line decisions on seeded digests", () => {
  const W = useWorld({
    notes: [
      { folder: "/pricing", title: "Pricing objection handling", at: OLD },
      { folder: "/pricing", title: "Volume tier notes", at: OLD },
      { folder: "/pricing", title: "Q1 2027 pricing — draft", at: OLD },
      { folder: "/pricing", title: "Legacy add-on sheet", at: OLD },
      { folder: "/pricing", title: "Promo code list (2025)", at: OLD },
      { folder: "/pricing", title: "Reseller tiers (2024)", at: OLD },
      { folder: "/pricing", title: "Two-tab note A", at: OLD },
      { folder: "/ops", title: "Ops rate card (2025)", at: OLD },
      { folder: "/ops", title: "Ops pricing checklist (2025)", at: OLD },
      { folder: "/pricing", title: "Holiday pricing (2025)", at: OLD, review_by: "2026-11-30" },
    ],
  });
  const filed = "2026-12-16T06:05:00.000Z";
  const digestWith = async (w: World, reviewer: "marcus" | "dana", ids: string[], extra: Record<string, unknown> = {}) => {
    await seed(w, { open_digests: [{ rule: w.rules.F1, reviewer, filed_at: filed, lines: ids.map((node_id) => ({ node_id, verdict: "retire" as const, reason: "Superseded.", ...extra })) }] });
    const d = (await digestsOf(w, w.p[reviewer])).find((x) => ids.every((id) => JSON.stringify(x).includes(id)));
    expect(d, `the seeded digest for ${reviewer}`).toBeTruthy();
    return d;
  };

  it("EX-3.5 Marcus unticks the line for \"Pricing objection handling\" and approves the rest: that note is unchanged; the line is recorded decided, not approved; F1 stores a next look at the decision date + 90 days", async () => {
    const w = W();
    const keep = w.notes["Pricing objection handling"];
    const other = w.notes["Volume tier notes"];
    const v = (await getNote(w, keep.id)).data.node.version;
    const d = await digestWith(w, "marcus", [keep.id, other.id]);
    const lines = linesOf(d);
    const approve = lines.filter((l: any) => l.node_id !== keep.id).map((l: any) => l.id);
    const r = await decide(w, w.p.marcus, d.id, approve);
    expect(r.status, r.text).toBe(200);
    const out = Object.fromEntries(r.data.outcomes.map((o: any) => [lines.find((l: any) => l.id === o.line_id)?.node_id, o.outcome]));
    expect(out[keep.id]).toBe("unticked");
    expect(out[other.id]).toBe("approved");
    expect(await isArchived(w, keep.id)).toBe(false);
    expect((await getNote(w, keep.id)).data.node.version).toBe(v);
    const kept = (await keptOf(w, w.rules.F1)).find((x: any) => JSON.stringify(x).includes(keep.id));
    expect(String(kept?.next_look).slice(0, 10)).toBe("2027-03-16");
  });

  it("EX-3.7 Marcus's digest has a retire line for \"Q1 2027 pricing — draft\" judged at version 3; Dana edited it to version 4 on Dec 15: before approval the line shows \"Withdrawn: Dana edited it on Dec 15, after the verdict. It will be judged again on the next run.\" with no checkbox; on approval that note is not archived; the others apply", async () => {
    const w = W();
    const q1 = w.notes["Q1 2027 pricing — draft"];
    const other = w.notes["Legacy add-on sheet"];
    await editNote(w, q1.id, { content: "# Q1 2027 pricing — draft\n\nv2" });
    await editNote(w, q1.id, { content: "# Q1 2027 pricing — draft\n\nv3" });
    // "Version 3" of the row: the version the verdict was judged at.
    const judgedAt = (await getNote(w, q1.id)).data.node.version;
    const otherAt = (await getNote(w, other.id)).data.node.version;
    await seed(w, { open_digests: [{ rule: w.rules.F1, reviewer: "marcus", filed_at: "2026-12-14T06:05:00.000Z", lines: [{ node_id: q1.id, verdict: "retire", reason: "Superseded.", version: judgedAt }, { node_id: other.id, verdict: "retire", reason: "Superseded.", version: otherAt }] }] });
    setClock("2026-12-15T12:00:00.000Z");
    await editNote(w, q1.id, { content: "# Q1 2027 pricing — draft\n\nv4: new numbers" });
    setClock(NOW);
    expect((await getNote(w, q1.id)).data.node.version).toBeGreaterThan(judgedAt);
    const d = (await digestsOf(w, w.p.marcus)).find((x) => JSON.stringify(x).includes(q1.id));
    expect(d, "Marcus's digest").toBeTruthy();
    const line = linesOf(d).find((l: any) => l.node_id === q1.id);
    expect(JSON.stringify(line)).toContain("Withdrawn: Dana edited it on Dec 15, after the verdict. It will be judged again on the next run.");
    expect(line.can_tick ?? line.checkbox ?? false).toBe(false);
    const r = await decide(w, w.p.marcus, d.id, linesOf(d).map((l: any) => l.id));
    expect(r.status, r.text).toBe(200);
    expect(r.data.outcomes.find((o: any) => o.line_id === line.id)?.outcome).toBe("withdrawn");
    expect(await isArchived(w, q1.id)).toBe(false);
    expect(await isArchived(w, other.id)).toBe(true);
  });

  it("EX-3.8 a line's note gets a pending propose_edit review after the digest was filed; Marcus approves: archiveNode refuses that note; the line is recorded \"Not applied: another review is open on this note\"; the note is not archived; the other lines apply", async () => {
    const w = W();
    const busy = w.notes["Promo code list (2025)"];
    const other = w.notes["Reseller tiers (2024)"];
    const d = await digestWith(w, "marcus", [busy.id, other.id]);
    const edit = await jsonRequestAs(w, w.p.tom, "PATCH", `/nests/${w.nw}/nodes/${busy.id}`, { content: "# Promo code list (2025)\n\nTom's change" });
    expect(edit.status, JSON.stringify(edit.data)).toBeLessThan(300);
    const r = await decide(w, w.p.marcus, d.id, linesOf(d).map((l: any) => l.id));
    expect(r.status, r.text).toBe(200);
    expect(r.text).toContain("Not applied: another review is open on this note");
    expect(await isArchived(w, busy.id)).toBe(false);
    expect(await isArchived(w, other.id)).toBe(true);
  });

  it("EX-3.9 Marcus has the same digest open in two tabs and approves in tab 1, then in tab 2: tab 2 gets HTTP 409 already_decided; nothing is applied twice", async () => {
    const w = W();
    const n = w.notes["Two-tab note A"];
    const d = await digestWith(w, "marcus", [n.id]);
    const ids = linesOf(d).map((l: any) => l.id);
    expect((await decide(w, w.p.marcus, d.id, ids)).status).toBe(200);
    const retiredAfterFirst = (await retiredOf(w, w.rules.F1)).length;
    expectError(await decide(w, w.p.marcus, d.id, ids), 409, "already_decided");
    expect((await retiredOf(w, w.rules.F1)).length).toBe(retiredAfterFirst);
  });

  it("EX-3.10 Dana (owner) is the fallback reviewer of a 2-line digest from her own rule F1 and approves it: both notes are archived; both lines are marked \"self-approved\" in the Runs ledger and in \"Retired by this rule\", and not counted in F1's autopilot record", async () => {
    const w = W();
    const a = w.notes["Ops rate card (2025)"];
    const b = w.notes["Ops pricing checklist (2025)"];
    const counted = (await rulePage(w, w.rules.F1)).data?.autopilot_record?.counted ?? 0;
    const d = await digestWith(w, "dana", [a.id, b.id]);
    expect((await decide(w, w.p.dana, d.id, linesOf(d).map((l: any) => l.id))).status).toBe(200);
    expect(await isArchived(w, a.id)).toBe(true);
    expect(await isArchived(w, b.id)).toBe(true);
    const retired = await retiredOf(w, w.rules.F1);
    for (const id of [a.id, b.id]) expect(JSON.stringify(retired.find((x: any) => JSON.stringify(x).includes(id)))).toContain("self-approved");
    const runs = JSON.stringify((await req(w, w.p.dana, "GET", memoryPath(w.nw, `/rules/${w.rules.F1}/runs`))).data);
    expect(runs).toContain("self-approved");
    expect((await rulePage(w, w.rules.F1)).data.autopilot_record.counted).toBe(counted);
  });

  it("EX-3.15 Chris (admin) restores a note F2 retired while F2 is on autopilot: F2's autopilot turns off; its row reads \"Back to asking · a note was restored Dec 16\"; F2's next retires go into a digest", async () => {
    const w = W();
    const n = w.notes["Holiday pricing (2025)"];
    model.verdicts.set("Holiday pricing (2025)", { verdict: "retire", reason: "The 2025 holidays are over." });
    expect((await run(w, w.p.dana, "F2")).status).toBe(200);
    expect(await isArchived(w, n.id)).toBe(true);
    const r = await restore(w, w.p.chris, n.id);
    expect(r.status, r.text).toBe(200);
    expect(r.data.autopilot_dropped).toBe(true);
    const row = await forgetRow(w, "F2");
    expect(row.autopilot.on).toBe(false);
    expect(rowText(row)).toContain("Back to asking · a note was restored Dec 16");
    const again = await addNote(w, { folder: "/pricing", title: "Holiday pricing (2024)", at: OLD, review_by: "2026-11-01" });
    model.verdicts.set("Holiday pricing (2024)", { verdict: "retire", reason: "Old holidays." });
    expect((await run(w, w.p.dana, "F2")).status).toBe(200);
    expect(await isArchived(w, again.id)).toBe(false);
    expect((await digestsOf(w, w.p.marcus)).some((d) => JSON.stringify(d).includes(again.id))).toBe(true);
  });
});

describe("story 3 — Control room carries no remove either", () => {
  const W = useWorld();
  it("EX-3.23 (Control room half) the Control room Memory response for a superadmin has no remove action and no visible \"delete\"", async () => {
    const w = W();
    const r = await session(w, w.p.sam, "GET", CONTROL_ROOM_MEMORY);
    expect(r.status, r.text).toBe(200);
    expect(strings(r.data).join(" ")).not.toMatch(/delete/i);
    expect(JSON.stringify(r.data)).not.toMatch(/"(remove|archive|delete)_url"/);
  });
});
