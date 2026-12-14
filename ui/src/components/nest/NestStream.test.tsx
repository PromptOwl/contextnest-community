/**
 * The nest's Stream (PO-1629, One nest shape story 2). Static render with the
 * page seeded into the query cache, like the server answers it: what shows,
 * which buttons a viewer gets, and where decided items go.
 */
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NestStream } from "./NestStream";
import { keys } from "../../lib/queries";
import type { NestStreamDecision, NestStreamPage } from "../../lib/api";
import type { StreamFilter } from "../../lib/nest-tabs";

const NEST = "n1";
const noop = () => {};

const draft = (over: Partial<NestStreamDecision> = {}): NestStreamDecision => ({
  id: "review:r1",
  kind: "review",
  document_id: "nodes/deals/juniper-health-account-notes",
  title: "Juniper Health account notes",
  type: "document",
  at: "2026-12-04 09:15:00",
  by: "dana@fernhill.test",
  by_name: "Dana",
  by_agent: false,
  note: "From #deals",
  source: null,
  version: 1,
  suggestion_id: null,
  changes: [{ op: "+", text: "CFO needs pricing by Thursday." }],
  more_changes: 0,
  can_decide: true,
  decided: null,
  ...over,
});

const outside = (over: Partial<NestStreamDecision> = {}): NestStreamDecision =>
  draft({
    id: "edit:s1",
    kind: "external_edit",
    document_id: "nodes/sops/customer-onboarding",
    title: "Customer Onboarding",
    by: "sam@fernhill.test",
    by_name: "Sam",
    note: null,
    source: "out-of-band-edit",
    version: null,
    suggestion_id: "s1",
    changes: [
      { op: "-", text: "Standard onboarding takes 45 days." },
      { op: "+", text: "Standard onboarding takes 30 days; enterprise 45." },
    ],
    ...over,
  });

function render(filter: StreamFilter, page: Partial<NestStreamPage>, permission?: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const full: NestStreamPage = {
    filter,
    needs_decision: 0,
    pending: [],
    pending_total: page.pending?.length ?? 0,
    pending_offset: 0,
    decided: [],
    activity: [],
    activity_next_offset: null,
    ...page,
  };
  // The Stream reads in pages (an infinite query): seed its first.
  qc.setQueryData(keys.nestStreamPage(NEST, filter), { pages: [full], pageParams: [{ offset: 0, pendingOffset: 0 }] });
  qc.setQueryData(keys.nestDecisionCount(NEST), { needs_decision: full.needs_decision });
  if (permission) qc.setQueryData(keys.nest(NEST), { nest: { id: NEST }, permission, roles: [] });
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <NestStream nestId={NEST} filter={filter} onFilterChange={noop} onOpenDocument={noop} onResolveDeletion={noop} />
    </QueryClientProvider>,
  );
}

const count = (html: string, id: string) => html.split(`data-testid="${id}"`).length - 1;

describe("the nest's Stream", () => {
  it("offers the seven filters, Needs your decision first with its count", () => {
    const html = render("needs", { needs_decision: 2, pending: [draft(), outside()] });
    const filters = [...html.matchAll(/data-testid="nest-stream-filter-(\w+)"/g)].map((m) => m[1]);
    expect(filters).toEqual(["needs", "everything", "documents", "apps", "agents", "outside", "people"]);
    expect(html).toMatch(/data-testid="nest-stream-needs-count"[^>]*>2</);
  });

  it("EX-7 / #768 W-2: a change in review reads In review and shows its diff with Publish, Edit, Request changes and Reject", () => {
    const html = render("needs", { needs_decision: 1, pending: [draft()] });
    expect(html).toContain("In review");
    expect(count(html, "nest-stream-request-changes")).toBe(1);
    expect(html).toContain("Juniper Health account notes");
    expect(html).toContain("proposed by Dana");
    expect(html).toContain("CFO needs pricing by Thursday.");
    expect(html).toContain("Publish");
    expect(count(html, "nest-stream-edit")).toBe(1);
    expect(count(html, "nest-stream-reject")).toBe(1);
  });

  it("EX-8: an edit made outside the app is labelled so, with Accept / Reject and no Edit", () => {
    const html = render("needs", { needs_decision: 1, pending: [outside()] });
    expect(html).toContain("Made outside the app");
    expect(html).toContain("changed outside the app by Sam");
    expect(html).toContain("Accept the edit");
    expect(count(html, "nest-stream-edit")).toBe(0);
    expect(html).toContain("Standard onboarding takes 45 days.");
  });

  it("EX-11: a viewer who may not decide sees the item with no buttons, and no count", () => {
    const html = render("everything", { needs_decision: 0, pending: [draft({ can_decide: false }), outside({ can_decide: false })] });
    expect(count(html, "nest-stream-pending")).toBe(2);
    expect(count(html, "nest-stream-accept")).toBe(0);
    expect(count(html, "nest-stream-reject")).toBe(0);
    expect(count(html, "nest-stream-needs-count")).toBe(0);
  });

  it("EX-10: a decided draft sits under Earlier, naming who decided", () => {
    const html = render("everything", {
      decided: [draft({ can_decide: false, decided: { status: "approved", by: "priya@fernhill.test", by_name: "Priya", at: "2026-12-04 10:00:00", note: null } })],
    });
    // Earlier holds plain activity too (an edit, a new task), not only decisions.
    expect(html).toMatch(/id="nest-stream-earlier"[^>]*>Earlier</);
    expect(html).not.toContain("already decided");
    expect(count(html, "nest-stream-decided")).toBe(1);
    expect(html).toMatch(/Priya.*published.*Juniper Health account notes/);
    expect(count(html, "nest-stream-pending")).toBe(0);
  });

  it("under Everything, what waits has its own heading; under Needs your decision the chip says it", () => {
    expect(render("everything", { pending: [draft()] })).toContain("Waiting for a decision</h2>");
    // W2-8: nothing here waits on this viewer, so it is "In review".
    const theirs = render("everything", { pending: [draft({ can_decide: false })] });
    expect(theirs).toContain("In review</h2>");
    expect(theirs).not.toContain("Waiting for a decision");
    expect(count(render("needs", { needs_decision: 1, pending: [draft()] }), "nest-stream-waiting-heading")).toBe(0);
  });

  it("W2-8: a reader gets no Needs your decision tab and no Waiting for a decision section", () => {
    const html = render("everything", { pending: [draft({ can_decide: false })] }, "read");
    expect(html).not.toContain('data-testid="nest-stream-filter-needs"');
    expect(html).not.toContain("Waiting for a decision");
    expect(html).toContain('data-testid="nest-stream-filter-everything"');
    // A writer keeps the tab.
    expect(render("everything", {}, "write")).toContain('data-testid="nest-stream-filter-needs"');
  });

  it("Given nothing waits under Needs your decision, then it says so", () => {
    expect(render("needs", {})).toContain("Nothing waits on your decision.");
  });

  it("PO-1648: a reassigned task reads as reassigned to a name, never as published", () => {
    const task = {
      id: "n1:nodes/sops/sop@2", document_id: "nodes/sops/sop", title: "Update the incident escalation SOP", type: "task",
      kind: "fields" as const, status: "published", version: 2, at: "2026-12-06 09:00:00",
      by: "priya@fernhill.test", by_name: "Priya Raman", by_agent: false, summary: "",
      fields: [{ field: "assignee" as const, from: "Sam Lee", to: "Dana Okafor" }],
    };
    const html = render("everything", { activity: [task] });
    expect(html).toMatch(/Priya Raman.*reassigned.*Update the incident escalation SOP.*to Dana Okafor/);
    expect(html).not.toMatch(/published/);
    expect(html).not.toContain("@fernhill");
  });

  it("Red team: a deletion request the viewer decides is an item like a draft, with Delete and Reject", () => {
    const html = render("needs", {
      needs_decision: 1,
      pending: [draft({ id: "deletion:d1", kind: "deletion", request_id: "d1", target_type: "document", title: "Old pricing", note: "Out of date", changes: [] })],
    });
    expect(count(html, "nest-stream-pending")).toBe(1);
    expect(html).toContain("Deletion request");
    expect(html).toContain("Old pricing");
    expect(html).toContain("Out of date");
    expect(count(html, "nest-stream-delete")).toBe(1);
    expect(count(html, "nest-stream-reject")).toBe(1);
    expect(count(html, "nest-stream-edit")).toBe(0);
  });

  it("Red team: an access request the viewer decides is an item with Give access and Decline", () => {
    const html = render("needs", {
      needs_decision: 1,
      pending: [draft({ id: "access:a1", kind: "access", request_id: "a1", target_type: "node", level: "write", by_name: "Vic", title: "Customer Onboarding", note: "fixing typos", changes: [] })],
    });
    expect(html).toContain("Access request");
    expect(html).toMatch(/Vic asks to edit/);
    expect(html).toContain("fixing typos");
    expect(count(html, "nest-stream-accept")).toBe(1);
    expect(html).toContain("Give access");
    expect(count(html, "nest-stream-reject")).toBe(1);
  });

  it("Red team: the filters are one row that scrolls sideways, never three wrapped rows", () => {
    const html = render("everything", {});
    const row = html.match(/<div role="tablist"[^>]*>/)![0];
    expect(row).toContain("overflow-x-auto");
    expect(row).not.toContain("flex-wrap");
  });

  it("Red team: when more waits than the page holds, or more changes follow, it offers Show more", () => {
    expect(count(render("needs", { needs_decision: 60, pending: [draft()], pending_total: 60 }), "nest-stream-more")).toBe(1);
    expect(count(render("everything", { activity_next_offset: 30 }), "nest-stream-more")).toBe(1);
    expect(count(render("everything", { pending: [draft()] }), "nest-stream-more")).toBe(0);
  });
});
