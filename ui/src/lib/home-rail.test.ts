import { describe, it, expect } from "vitest";
import { decisionRows, decisionTarget, dueLabel, pinnedNestRows, railTasks, RAIL_EMPTY } from "./home-rail";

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

describe("decisionRows: reviews, requests and external edits as one list", () => {
  const review = { type: "review", nest_id: "n1", nest_name: "Fernhill", node_id: "nodes/notes", title: "Account notes", requested_by: "dana@fernhill.test", requested_at: "2026-12-04T08:00:00Z", priority: "normal" } as any;
  const external = { type: "external", nest_id: "n2", nest_name: "Juniper rollout", node_id: "nodes/sop", title: "Onboarding SOP", suggestion_id: "s1", source: "external", detected_by: "system", detected_at: "2026-12-04T09:00:00Z" } as any;
  it("labels each kind and says where it came from, newest first", () => {
    const rows = decisionRows([review], [external]);
    expect(rows.map((r) => [r.kind, r.title, r.sub])).toEqual([
      ["external", "Onboarding SOP", "Made outside the app · Juniper rollout"],
      ["review", "Account notes", "Draft · from dana@fernhill.test · Fernhill"],
    ]);
  });
  it("names deletion and access requests", () => {
    const rows = decisionRows(
      [
        { ...review, type: "deletion", title: "Old page", requested_at: "2026-12-03T00:00:00Z" },
        { ...review, type: "access", title: "Pricing", requested_at: "2026-12-02T00:00:00Z" },
      ],
      [],
    );
    expect(rows.map((r) => r.sub)).toEqual([
      "Delete request · from dana@fernhill.test · Fernhill",
      "Access request · from dana@fernhill.test · Fernhill",
    ]);
  });
  it("follow-up 2026-12-05: names the requester by display name, the email only when they set none (PO-1640)", () => {
    const rows = decisionRows([{ ...review, requested_by_name: "Dana Ortiz" }, { ...review, title: "Other", requested_by_name: null, requested_at: "2026-12-03T00:00:00Z" }], []);
    expect(rows.map((r) => r.sub)).toEqual(["Draft · from Dana Ortiz · Fernhill", "Draft · from dana@fernhill.test · Fernhill"]);
  });
  it("orders SQL and ISO timestamps as instants", () => {
    const rows = decisionRows([{ ...review, requested_at: "2026-12-04 10:00:00" }], [{ ...external, detected_at: "2026-12-04T09:00:00.000Z" }]);
    expect(rows.map((r) => r.kind)).toEqual(["review", "external"]);
  });
  // Recording 07 (2026-12-07): a batch of 54 drafts submitted within a few
  // seconds listed as "Office note 45, 46, 47 …, then 37 … 44": newest
  // second first, but oldest first inside each second (the order SQL gave).
  // One order, end to end: newest first; within the same second, by title
  // descending with numbers compared as numbers, so a numbered batch reads
  // 54, 53 … 01 like the rest of the list.
  it("a batch submitted in the same second still reads newest first, 54 … 01", () => {
    const at = (n: number) => (n > 44 ? "2026-12-07 10:00:02" : n > 36 ? "2026-12-07 10:00:01" : "2026-12-07 10:00:00");
    const batch = Array.from({ length: 54 }, (_, k) => k + 1).map((n) => ({
      ...review,
      request_id: `r${n}`,
      title: `Office note ${String(n).padStart(2, "0")}`,
      requested_at: at(n),
    }));
    // SQL hands each second's rows oldest first.
    const rows = decisionRows([...batch].sort((a, b) => b.requested_at.localeCompare(a.requested_at)), []);
    expect(rows.map((r) => r.title)).toEqual(batch.map((b) => b.title).reverse());
  });
  it("the order does not depend on the order the rows arrived in", () => {
    const a = { ...review, request_id: "a", title: "Alpha", requested_at: "2026-12-07 10:00:00" };
    const b = { ...review, request_id: "b", title: "Beta", requested_at: "2026-12-07 10:00:00" };
    expect(decisionRows([a, b], []).map((r) => r.title)).toEqual(decisionRows([b, a], []).map((r) => r.title));
  });
  it("handles a missing section", () => {
    expect(decisionRows(undefined, undefined)).toEqual([]);
  });
});

describe("decisionTarget: a decision opens its nest's Stream", () => {
  const row = (kind: string) => ({ kind, nest_id: "n1", nest_name: "Fernhill", node_id: "nodes/x" }) as any;
  it("opens the Stream when the nest has one", () => {
    expect(decisionTarget(row("review"), true)).toEqual({ to: "nest-tab", tab: "stream" });
    expect(decisionTarget(row("external"), true)).toEqual({ to: "nest-tab", tab: "stream" });
  });
  it("without a Stream, opens where the decision is made today", () => {
    expect(decisionTarget(row("external"), false)).toEqual({ to: "nest-tab", tab: "external-edits" });
    expect(decisionTarget(row("review"), false)).toEqual({ to: "review-pane" });
    expect(decisionTarget(row("access"), false)).toEqual({ to: "review-pane" });
  });
});

describe("EX-23: pinnedNestRows counts new and to-decide per pinned nest", () => {
  const nests = [
    { id: "n1", name: "Fernhill", pinned: true },
    { id: "n2", name: "Juniper rollout", pinned: true },
    { id: "n3", name: "Board pack", pinned: false },
  ];
  const chat = { nests: [{ nest_id: "n1", unread: 3 }, { nest_id: "n3", unread: 9 }] };
  const decisions = [{ nest_id: "n1" }, { nest_id: "n1" }, { nest_id: "n3" }] as any;
  it("lists only pinned nests, with 3 new and 2 to decide on Fernhill", () => {
    expect(pinnedNestRows(nests, chat, decisions)).toEqual([
      { id: "n1", name: "Fernhill", newCount: 3, decideCount: 2 },
      { id: "n2", name: "Juniper rollout", newCount: 0, decideCount: 0 },
    ]);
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
