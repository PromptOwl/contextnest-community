import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { decisionRows, dueLabel, pinnedNestRows, railTasks, RAIL_EMPTY } from "./home-rail";

// PO-1628 (One nest shape, story 4): the Home rail's pure logic.

const TODAY = "2026-12-04"; // a Friday

describe("dueLabel: how a task's due date reads in My tasks", () => {
  it("past due reads Overdue, today reads Today", () => {
    expect(dueLabel("2026-12-01", TODAY)).toEqual({ text: "Overdue", tone: "late" });
    expect(dueLabel("2026-12-04", TODAY)).toEqual({ text: "Today", tone: "late" });
  });
  it("tomorrow, then the weekday for the next six days", () => {
    expect(dueLabel("2026-12-05", TODAY)).toEqual({ text: "Tomorrow", tone: "soon" });
    expect(dueLabel("2026-12-08", TODAY)).toEqual({ text: "Tue", tone: "soon" });
    expect(dueLabel("2026-12-10", TODAY)).toEqual({ text: "Thu", tone: "soon" });
  });
  it("further out reads as a short date; no due date reads nothing", () => {
    expect(dueLabel("2026-12-24", TODAY)).toEqual({ text: "Dec 24", tone: "later" });
    expect(dueLabel(null, TODAY)).toBeNull();
    expect(dueLabel("not-a-date", TODAY)).toBeNull();
  });
});

describe("EX-30: railTasks keeps open tasks, due first, each with its nest", () => {
  const t = (title: string, due: string | null, extra: Record<string, unknown> = {}) =>
    ({ nest_id: "n1", nest_name: "Fernhill", node_id: `nodes/${title}`, title, type: "task", due, priority: null, assigned_at: null, tags: [], ...extra }) as any;
  it("drops finished tasks and keeps the server's due order", () => {
    const rows = railTasks([t("a", "2026-12-04"), t("b", "2026-12-10", { done: true }), t("c", null)]);
    expect(rows.map((r) => r.title)).toEqual(["a", "c"]);
    expect(rows[0].nest_name).toBe("Fernhill");
  });
  it("sorts due first even when given out of order", () => {
    const rows = railTasks([t("late", null), t("fri", "2026-12-11"), t("today", "2026-12-04")]);
    expect(rows.map((r) => r.title)).toEqual(["today", "fri", "late"]);
  });
});

describe("decisionRows: what the server says waits on me, as rail rows (red team 2026-12-07)", () => {
  // One row of My Work's `decisions` section: a nest's Stream item plus its nest.
  const review = { id: "review:r1", kind: "review", nest_id: "n1", nest_name: "Fernhill", document_id: "nodes/notes", title: "Account notes", by: "dana@fernhill.test", by_name: null, at: "2026-12-04T08:00:00Z" } as any;
  const edit = { id: "edit:s1", kind: "external_edit", nest_id: "n2", nest_name: "Juniper rollout", document_id: "nodes/sop", title: "Onboarding SOP", by: "system", by_name: null, at: "2026-12-04T09:00:00Z", suggestion_id: "s1" } as any;
  it("labels each kind and says where it came from", () => {
    const rows = decisionRows([edit, review]);
    expect(rows.map((r) => [r.kind, r.title, r.sub])).toEqual([
      ["external_edit", "Onboarding SOP", "Made outside the app · Juniper rollout"],
      ["review", "Account notes", "In review · from dana@fernhill.test · Fernhill"],
    ]);
    expect(rows[0]).toMatchObject({ key: "n2:edit:s1", nest_id: "n2", node_id: "nodes/sop" });
  });
  it("names deletion and access requests", () => {
    const rows = decisionRows([
      { ...review, id: "deletion:d1", kind: "deletion", title: "Old page", at: "2026-12-03T00:00:00Z" },
      { ...review, id: "access:a1", kind: "access", title: "Pricing", at: "2026-12-02T00:00:00Z" },
    ]);
    expect(rows.map((r) => r.sub)).toEqual([
      "Deletion request · from dana@fernhill.test · Fernhill",
      "Access request · from dana@fernhill.test · Fernhill",
    ]);
  });
  it("follow-up 2026-12-05: names the requester by display name, the email only when they set none (PO-1640)", () => {
    const rows = decisionRows([{ ...review, by_name: "Dana Ortiz" }, { ...review, id: "review:r2", title: "Other", at: "2026-12-03T00:00:00Z" }]);
    expect(rows.map((r) => r.sub)).toEqual(["In review · from Dana Ortiz · Fernhill", "In review · from dana@fernhill.test · Fernhill"]);
  });
  // Recording 07 (2026-12-07): the rail and the Stream listed a same-second
  // batch as Office note 45, 46, 47 …. The order is decided once, on the
  // server (decision-service newestWaitingFirst, test/nest-stream-waiting);
  // the rail keeps it, whatever the rows say.
  it("keeps the server's order: it does not re-sort", () => {
    const older = { ...review, id: "review:r0", title: "Older", at: "2026-12-01 10:00:00" };
    const rows = decisionRows([older, edit, review]);
    expect(rows.map((r) => r.title)).toEqual(["Older", "Onboarding SOP", "Account notes"]);
  });
  it("handles a missing section", () => {
    expect(decisionRows(undefined)).toEqual([]);
  });
});

describe("a decision opens its nest's Stream, on every server", () => {
  const rail = readFileSync(new URL("../components/HomeRail.tsx", import.meta.url), "utf8");
  it("the rail no longer asks whether the cross-nest stream experiment is on", () => {
    expect(rail).not.toMatch(/docStreamEnabled/);
    expect(rail).toMatch(/openNestTab\?\.\(d\.nest_id, d\.nest_name, "stream"\)/);
  });
  it("the rail reads one list: My Work's decisions section", () => {
    const api = readFileSync(new URL("./api.ts", import.meta.url), "utf8");
    expect(api).toMatch(/\/me\/work\?sections=assigned,decisions/);
  });
});

describe("EX-23: pinnedNestRows counts new and to-decide per pinned nest", () => {
  const nests = [
    { id: "n1", name: "Fernhill", pinned: true },
    { id: "n2", name: "Juniper rollout", pinned: true },
    { id: "n3", name: "Board pack", pinned: false },
  ];
  const chat = { nests: [{ nest_id: "n1", unread: 3 }, { nest_id: "n3", unread: 9 }] };
  // What waits, per nest: My Work's decisions_by_nest (each nest's Stream count).
  const decisions = { n1: 2, n3: 1 };
  it("lists only pinned nests, with 3 new and 2 to decide on Fernhill", () => {
    expect(pinnedNestRows(nests, chat, decisions)).toEqual([
      { id: "n1", name: "Fernhill", newCount: 3, decideCount: 2 },
      { id: "n2", name: "Juniper rollout", newCount: 0, decideCount: 0 },
    ]);
  });
  it("to decide is the nest's Stream count, past the rows the rail read (recording 07)", () => {
    expect(pinnedNestRows(nests, chat, { n1: 140 })[0]).toMatchObject({ id: "n1", decideCount: 140 });
  });
  it("counts nothing for a nest that is not in the list the viewer may read", () => {
    expect(pinnedNestRows([], chat, decisions)).toEqual([]);
  });
});

describe("EX-22: empty sections say so in one line", () => {
  it("has one short line per section", () => {
    for (const line of Object.values(RAIL_EMPTY)) {
      expect(line).not.toMatch(/\n/);
      expect(line.length).toBeLessThan(60);
    }
  });
});
