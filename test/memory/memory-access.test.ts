/**
 * Access table 7.3 (routes × principal), one test per deny or hidden cell.
 * Most cells name an example row whose own Then exercises only one route;
 * these tests cover the rest of each row (listed in missing-examples.md).
 * A refused request must change nothing and must not call the model.
 * Written blind to the implementation.
 */
import { describe, it, expect } from "vitest";
import { useWorld, req, memory, memoryPath, model, seed, digestsOf, CONTROL_ROOM_MEMORY, DRAFT_2A1, RULES, type World, type Who } from "./fixture.js";

type Principal = "editor" | "reader" | "superadmin" | "ro_key" | "other_key" | "anon";
type Expect = [number, string];
const H404: Expect = [404, "not_found"];
const NM: Expect = [403, "not_a_member"];
const RO: Expect = [403, "read_only_key"];
const FR: Expect = [403, "forbidden_role"];
const UN: Expect = [401, "unauthenticated"];

type Route = { name: string; method: string; path: (w: World, ctx: Ctx) => string; body?: (w: World, ctx: Ctx) => any; cells: Partial<Record<Principal, Expect>> };
type Ctx = { digestId: string; retiredNode: string };

const nestCells = (editor?: Expect): Partial<Record<Principal, Expect>> => ({ ...(editor ? { editor } : {}), reader: H404, superadmin: NM, ro_key: RO, other_key: H404, anon: UN });
const readCells: Partial<Record<Principal, Expect>> = { reader: H404, superadmin: NM, other_key: H404, anon: UN };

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
    cells: { editor: [403, "superadmin_only"], reader: [403, "superadmin_only"], ro_key: [403, "superadmin_only"], other_key: [403, "superadmin_only"], anon: UN },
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
      if (e[0] === 404 || p === "anon" || p === "superadmin") for (const leak of [RULES.F1.name, RULES.F3.name, "Weekly pricing distill"]) expect(res.text).not.toContain(leak);
      expect(model.calls).toBe(0);
    });
  }

  it("ACCESS after: nothing the refused calls touched has changed", async () => {
    const w = W();
    expect(JSON.stringify((await memory(w, w.p.dana)).data?.forget?.map((x: any) => [x.name, x.state]) ?? null)).toBe(snapshot);
    expect((await memory(w, w.p.dana)).data.settings.weekly_review_budget).toBe(25);
  });
});
