/** PO-1558: the one setup screen asks what to keep current, what it reads,
 *  what it may do, how often and how much; the status says where it stands. */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { EMPTY_INPUT, KeepCurrentFields, KeepCurrentStatus, TestRunReport } from "./KeepCurrentSetup";

describe("po-1558 KeepCurrentFields", () => {
  it("EX-1: one screen holds the instructions, what it reads, what it may do, how often and how much", () => {
    const h = renderToStaticMarkup(<KeepCurrentFields input={EMPTY_INPUT} onChange={() => {}} folders={["competitors"]} />);
    for (const id of ["keep-current-name", "keep-current-instructions", "keep-current-read-all", "keep-current-suggest", "keep-current-cadence-weekly", "keep-current-effort-standard"]) {
      expect(h).toContain(`data-testid="${id}"`);
    }
    expect(h).toContain("It never publishes. Everything it suggests goes to a reviewer.");
    // Weekly is the default; the folder list shows only when "Only these folders" is picked.
    expect(EMPTY_INPUT.cadence).toBe("weekly");
    expect(h).not.toContain('data-testid="keep-current-folder-competitors"');
  });

  it("EX-1: weekly asks for the day and time (Monday 8:00 by default); hourly asks for neither", () => {
    const h = renderToStaticMarkup(<KeepCurrentFields input={EMPTY_INPUT} onChange={() => {}} folders={[]} />);
    expect(h).toContain('data-testid="keep-current-weekday"');
    expect(h).toContain('data-testid="keep-current-time"');
    expect([EMPTY_INPUT.weekday, EMPTY_INPUT.time]).toEqual([1, "08:00"]);
    const hourly = renderToStaticMarkup(<KeepCurrentFields input={{ ...EMPTY_INPUT, cadence: "hourly" }} onChange={() => {}} folders={[]} />);
    expect(hourly).not.toContain('data-testid="keep-current-time"');
  });

  it("lists the nest's folders when it reads only some", () => {
    const h = renderToStaticMarkup(<KeepCurrentFields input={{ ...EMPTY_INPUT, readAll: false }} onChange={() => {}} folders={["competitors", "competitors/pricing"]} />);
    expect(h).toContain('data-testid="keep-current-folder-competitors/pricing"');
  });
});

describe("po-1558 KeepCurrentStatus", () => {
  it("EX-2 and EX-10: shows each status line and the cost so far", () => {
    const h = renderToStaticMarkup(
      <KeepCurrentStatus
        lines={["Waiting for approval by Alex. Scheduled runs are skipped until then.", "Paused. It does not run and costs nothing until you resume it."]}
        stats={{ window_days: 30, est_cost_usd: 0.42, tokens: 120000, runs: { total: 3 } }}
      />,
    );
    expect(h).toContain("Waiting for approval by Alex");
    expect(h).toContain("Paused.");
    expect(h).toContain("Last 30 days: 3 runs, about $0.42.");
  });
});

describe("po-1558 TestRunReport", () => {
  it("EX-3: what it read, what it would suggest and what it cost; nothing is filed", () => {
    const h = renderToStaticMarkup(
      <TestRunReport
        status="succeeded"
        trace={{
          dry_run: true,
          read: ["nodes/competitors/acme"],
          would: [{ tool: "propose_edit", node_id: "nodes/competitors/acme", note: "Acme raised its price.", text: "# Acme\n\n$12 per seat." }],
          est_cost_usd: 0.07,
        }}
      />,
    );
    expect(h).toContain("Test run: nothing was filed.");
    expect(h).toContain("nodes/competitors/acme");
    expect(h).toContain("Would suggest an edit to");
    expect(h).toContain("Acme raised its price.");
    expect(h).toContain("It cost about $0.07.");
  });

  it("says it is still running", () => {
    expect(renderToStaticMarkup(<TestRunReport status="running" trace={null} />)).toContain("Test run in progress");
  });
});
