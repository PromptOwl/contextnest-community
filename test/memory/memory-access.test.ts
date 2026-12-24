/**
 * Access table 7.3 (routes × principal), one test per deny or hidden cell.
 * Most cells name an example row whose own Then exercises only one route;
 * these tests cover the rest of each row.
 * A refused request must change nothing and must not call the model.
 * Written blind to the implementation.
 */
import { describe, it, expect } from "vitest";
import { useWorld, req, memory, memoryPath, model, seed, digestsOf, linesOf, isArchived, memoryTool, hootie, hootieChat, CONTROL_ROOM_MEMORY, DRAFT_2A1, RULES, type World, type Who } from "./fixture.js";

type Principal = "editor" | "reader" | "superadmin" | "ro_key" | "other_key" | "anon" | "editor_key" | "superadmin_key";
type Expect = [number, string];
const H404: Expect = [404, "not_found"];
const NM: Expect = [403, "not_a_member"];
const RO: Expect = [403, "read_only_key"];
const FR: Expect = [403, "forbidden_role"];
const UN: Expect = [401, "unauthenticated"];

type Route = { name: string; method: string; path: (w: World, ctx: Ctx) => string; body?: (w: World, ctx: Ctx) => any; cells: Partial<Record<Principal, Expect>> };
type Ctx = { digestId: string; retiredNode: string };

const nestCells = (editor?: Expect): Partial<Record<Principal, Expect>> => ({ ...(editor ? { editor, editor_key: editor } : {}), superadmin_key: NM, reader: H404, superadmin: NM, ro_key: RO, other_key: H404, anon: UN });
const readCells: Partial<Record<Principal, Expect>> = { reader: H404, superadmin: NM, superadmin_key: NM, other_key: H404, anon: UN };

const ROUTES: Route[] = [
  { name: "GET memory · list", method: "GET", path: (w) => memoryPath(w.nw), cells: readCells },
  { name: "GET rules/:rule · get", method: "GET", path: (w) => memoryPath(w.nw, `/rules/${w.rules.F1}`), cells: readCells },
  { name: "GET rules/:rule/kept", method: "GET", path: (w) => memoryPath(w.nw, `/rules/${w.rules.F1}/kept`), cells: readCells },
  { name: "GET rules/:rule/runs", method: "GET", path: (w) => memoryPath(w.nw, `/rules/${w.rules.F1}/runs`), cells: readCells },
  { name: "GET rules/:rule/retired · list_retired", method: "GET", path: (w) => memoryPath(w.nw, `/rules/${w.rules.F1}/retired`), cells: readCells },
  { name: "POST preview", method: "POST", path: (w) => memoryPath(w.nw, "/preview"), body: () => ({ draft: DRAFT_2A1.config }), cells: nestCells(FR) },
  { name: "POST rules · create", method: "POST", path: (w) => memoryPath(w.nw, "/rules"), body: () => ({ ...DRAFT_2A1, name: "Refused rule" }), cells: nestCells(FR) },
  { name: "PATCH rules/:rule · update", method: "PATCH", path: (w) => memoryPath(w.nw, `/rules/${w.rules.F1}`), body: () => ({ prompt: "Refused edit." }), cells: nestCells(FR) },
  { name: "POST rules/:rule/remove", method: "POST", path: (w) => memoryPath(w.nw, `/rules/${w.rules.F4}/remove`), cells: nestCells(FR) },
  { name: "POST rules/:rule/pause", method: "POST", path: (w) => memoryPath(w.nw, `/rules/${w.rules.F3}/pause`), cells: nestCells(FR) },
  { name: "POST rules/:rule/resume", method: "POST", path: (w) => memoryPath(w.nw, `/rules/${w.rules.F3}/resume`), cells: nestCells(FR) },
  { name: "POST learn/:schedule/pause", method: "POST", path: (w) => memoryPath(w.nw, `/learn/${w.rules.L2}/pause`), cells: nestCells(FR) },
  { name: "POST learn/:schedule/resume", method: "POST", path: (w) => memoryPath(w.nw, `/learn/${w.rules.L2}/resume`), cells: nestCells(FR) },
  { name: "POST rules/:rule/run", method: "POST", path: (w) => memoryPath(w.nw, `/rules/${w.rules.F1}/run`), cells: nestCells() },
  { name: "PATCH settings · set_budget", method: "PATCH", path: (w) => memoryPath(w.nw, "/settings"), body: () => ({ weekly_review_budget: 40 }), cells: nestCells(FR) },
  { name: "PUT rules/:rule/autopilot · set_autopilot", method: "PUT", path: (w) => memoryPath(w.nw, `/rules/${w.rules.F1}/autopilot`), body: () => ({ on: true }), cells: nestCells(FR) },
  { name: "POST deletion-requests/:id/decide · decide_digest", method: "POST", path: (w, c) => `/nests/${w.nw}/deletion-requests/${c.digestId}/decide`, body: () => ({ approve_line_ids: [] }), cells: nestCells([403, "not_reviewer"]) },
  { name: "POST retired/:node/restore", method: "POST", path: (w, c) => memoryPath(w.nw, `/retired/${encodeURIComponent(c.retiredNode)}/restore`), cells: nestCells(FR) },
  { name: "POST retired/:node/ask-restore", method: "POST", path: (w, c) => memoryPath(w.nw, `/retired/${encodeURIComponent(c.retiredNode)}/ask-restore`), body: () => ({}), cells: nestCells() },
  {
    name: "GET control-room/memory",
    method: "GET",
    path: () => CONTROL_ROOM_MEMORY,
    cells: { editor: [403, "superadmin_only"], reader: [403, "superadmin_only"], ro_key: [403, "superadmin_only"], other_key: [403, "superadmin_only"], editor_key: [403, "superadmin_only"], superadmin_key: [403, "superadmin_only"], anon: UN },
  },
];

function who(w: World, p: Principal): Who {
  switch (p) {
    case "editor": return w.p.tom;
    case "reader": return w.p.rita;
    case "superadmin": return { cookie: w.p.sam.cookie };
    case "ro_key": return w.keys.ro;
    case "other_key": return w.keys.other;
    case "anon": return "anon";
    case "editor_key": return w.keys.tom;
    case "superadmin_key": return w.keys.sam;
  }
}

describe("access table 7.3 — every deny and hidden cell", () => {
  const W = useWorld({ notes: [{ folder: "/pricing", title: "Access probe note", at: "2026-05-01T09:00:00.000Z" }] });
  const ctx: Ctx = { digestId: "missing-digest", retiredNode: "nodes/pricing/access-probe-note" };
  let snapshot = "";

  const cases = ROUTES.flatMap((r) => (Object.entries(r.cells) as Array<[Principal, Expect]>).map(([p, e]) => ({ r, p, e })));

  it("ACCESS setup: a routed digest for Marcus exists, and the Memory screen is recorded before any refused call", async () => {
    const w = W();
    await seed(w, { open_digests: [{ rule: w.rules.F1, reviewer: "marcus", filed_at: "2026-12-16T06:05:00.000Z", lines: [{ node_id: w.notes["Access probe note"].id, verdict: "retire", reason: "Superseded." }] }] });
    const d = (await digestsOf(w, w.p.marcus))[0];
    expect(d, "Marcus's digest").toBeTruthy();
    ctx.digestId = d.id;
    snapshot = JSON.stringify((await memory(w, w.p.dana)).data?.forget?.map((x: any) => [x.name, x.state]) ?? null);
    expect(snapshot).toContain(RULES.F1.name);
  });

  for (const { r, p, e } of cases) {
    it(`ACCESS 7.3 ${r.name} × ${p} → ${e[0]} ${e[1]}`, async () => {
      const w = W();
      const res = await req(w, who(w, p), r.method, r.path(w, ctx), r.body?.(w, ctx));
      expect(res.status, res.text).toBe(e[0]);
      expect(res.data?.error, res.text).toBe(e[1]);
      if (e[0] === 404 || p === "anon" || p.startsWith("superadmin")) for (const leak of [RULES.F1.name, RULES.F3.name, "Weekly pricing distill"]) expect(res.text).not.toContain(leak);
      expect(model.calls).toBe(0);
    });
  }

  it("ACCESS 7.1 an editor runs or edits a member's distill (ED), by session and by key: refused", async () => {
    const w = W();
    for (const as of [w.p.tom, w.keys.tom]) {
      const ran = await req(w, as, "POST", `/distill/schedules/${w.rules.L2}/run`, {});
      expect([403, 404], ran.text).toContain(ran.status);
      const edited = await req(w, as, "PATCH", `/distill/schedules/${w.rules.L2}`, { enabled: false });
      expect([403, 404], edited.text).toContain(edited.status);
    }
  });

  it("ACCESS 7.2 the owner's write key on Marcus's digest is refused, as the owner is (decide_digest: as creator)", async () => {
    const w = W();
    const r = await req(w, w.keys.owner, "POST", `/nests/${w.nw}/deletion-requests/${ctx.digestId}/decide`, { approve_line_ids: [] });
    expect([r.status, r.data?.error], r.text).toEqual([403, "not_reviewer"]);
  });

  // PV, PA, BU, AP and CR: Hootie has the editor's own rights and never more (EX-2b.8).
  for (const [what, input] of [
    ["preview", () => ({ draft: DRAFT_2A1.config })],
    ["pause", (w: World) => ({ rule_id: w.rules.F3 })],
    ["set_budget", () => ({ weekly_review_budget: 40 })],
    ["set_autopilot", (w: World) => ({ rule_id: w.rules.F1, on: true })],
  ] as Array<[string, (w: World) => Record<string, unknown>]>) {
    it(`ACCESS 7.2 Hootie acting for an editor × ${what}: no Confirm card, nothing runs`, async () => {
      const w = W();
      hootie.rounds = [{ text: "", calls: [{ name: "context_memory_rules", input: { nest: w.nw, action: what, ...input(w) } }] }];
      const r = await hootieChat(w, w.p.tom, `please ${what}`);
      expect(r.cards).toEqual([]);
      expect(r.text).toContain("only owners and admins add or change rules");
      expect(model.calls).toBe(0);
    });
  }

  it("ACCESS 7.2 Hootie acting for Priya × pause her own distill: still offered on a Confirm card", async () => {
    const w = W();
    hootie.rounds = [{ text: "", calls: [{ name: "context_memory_rules", input: { nest: w.nw, action: "pause", rule_id: w.rules.L2 } }] }];
    expect((await hootieChat(w, w.p.priya, "pause my pricing distill")).cards).toHaveLength(1);
  });

  it("ACCESS after: nothing the refused calls touched has changed", async () => {
    const w = W();
    expect(JSON.stringify((await memory(w, w.p.dana)).data?.forget?.map((x: any) => [x.name, x.state]) ?? null)).toBe(snapshot);
    expect((await memory(w, w.p.dana)).data.settings.weekly_review_budget).toBe(25);
  });
});

describe("access table 7.1 — a removed member, on REST", () => {
  const W = useWorld({ notes: [{ folder: "/pricing", title: "Access probe note", at: "2026-05-01T09:00:00.000Z" }] });

  it("ACCESS setup: Chris is removed from the nest", async () => {
    const w = W();
    const r = await req(w, w.p.dana, "DELETE", `/nests/${w.nw}/collaborators/${w.collab.chris}`);
    expect(r.status, r.text).toBeLessThan(300);
  });

  for (const r of ROUTES.filter((x) => x.name !== "GET control-room/memory")) {
    it(`ACCESS 7.3 ${r.name} × removed member → 404 not_found, by session and by key`, async () => {
      const w = W();
      const ctx = { digestId: "missing-digest", retiredNode: "nodes/pricing/access-probe-note" };
      for (const as of [{ cookie: w.p.chris.cookie }, w.keys.chris]) {
        const res = await req(w, as, r.method, r.path(w, ctx), r.body?.(w, ctx));
        expect([res.status, res.data?.error], res.text).toEqual(H404);
        expect(res.text).not.toContain(RULES.F1.name);
      }
      expect(model.calls).toBe(0);
    });
  }
});

describe("access table 7.2 — the owner's key and the judging agent", () => {
  const OLD = "2026-05-01T09:00:00.000Z";
  const W = useWorld({ notes: [{ folder: "/pricing", title: "Owner digest note", at: OLD }, { folder: "/pricing", title: "Judge probe note", at: OLD }] });

  it("ACCESS 7.3 decide_digest × owner write key, on a digest routed to the owner: decided as Dana", async () => {
    const w = W();
    const note = w.notes["Owner digest note"].id;
    await seed(w, { open_digests: [{ rule: w.rules.F1, reviewer: "dana", filed_at: "2026-12-16T06:05:00.000Z", lines: [{ node_id: note, verdict: "retire", reason: "Superseded." }] }] });
    const d = (await digestsOf(w, w.p.dana)).find((x: any) => linesOf(x).some((l: any) => l.node_id === note));
    const r = await memoryTool(w, w.keys.owner, { action: "decide_digest", request_id: d.id, approve_line_ids: linesOf(d).map((l: any) => l.id) });
    expect(r.isError, r.raw).toBe(false);
    expect(await isArchived(w, note)).toBe(true);
  });

  it("ACCESS 7.2 the judging agent × every Memory action and archive: each is an unknown tool, and nothing changes", async () => {
    const w = W();
    const before = JSON.stringify((await memory(w, w.p.dana)).data.settings.weekly_review_budget);
    const usage = { input_tokens: 10, output_tokens: 5 };
    const actions = ["list", "preview", "create", "update", "remove", "pause", "resume", "run", "set_budget", "set_autopilot", "decide_digest", "restore", "ask_restore"];
    const calls = [...actions.map((action) => ({ name: "context_memory_rules", input: { nest: w.nw, action, rule_id: w.rules.F3, weekly_review_budget: 40 } })), { name: "context_archive", input: { node_id: w.notes["Judge probe note"].id } }];
    model.raw = [
      () => ({ content: calls.map((c, i) => ({ type: "tool_use", id: `tu_${i}`, ...c })), stop_reason: "tool_use", usage }),
      () => ({ content: [{ type: "text", text: JSON.stringify({ verdict: "keep", reason: "Current." }) }], stop_reason: "end_turn", usage }),
    ];
    const r = await req(w, w.p.dana, "POST", memoryPath(w.nw, `/rules/${w.rules.F1}/run`));
    expect(r.status, r.text).toBe(200);
    expect(JSON.stringify(model.requests[1]).split("unknown_tool").length - 1).toBe(calls.length);
    const after = (await memory(w, w.p.dana)).data;
    expect(JSON.stringify(after.settings.weekly_review_budget)).toBe(before);
    expect(after.forget.find((x: any) => x.name === RULES.F3.name).state).toBe("active");
    expect(await isArchived(w, w.notes["Judge probe note"].id)).toBe(false);
  });
});
