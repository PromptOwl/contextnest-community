/**
 * PO-1629 follow-up (2026-12-05): after a decision the "Needs your decision"
 * counts (Stream's switch badge and filter, the Documents header, My Work and
 * the Home rail) must not keep the old number until a reload.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import { keys } from "./queries";
import { refreshAfterDecision } from "./decision-refresh";

const src = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");

describe("refreshAfterDecision", () => {
  it("marks every count a decision changes stale, and nothing of another nest", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
    const seeded = [
      keys.nestDecisionCount("n1"),
      keys.nestStreamPage("n1", "needs"),
      keys.reviewQueue("n1", "pending"),
      keys.externalEditCount("n1"),
      keys.deletionRequests("n1", "all"),
      [...keys.myWorkAll(), "home-rail"],
      keys.myWork(50, 0, 0, false),
      keys.nestDecisionCount("n2"),
    ];
    for (const k of seeded) qc.setQueryData(k, { needs_decision: 3 });
    await refreshAfterDecision(qc, "n1");
    const stale = (k: readonly unknown[]) => qc.getQueryState(k)?.isInvalidated;
    for (const k of seeded.slice(0, -1)) expect(stale(k), JSON.stringify(k)).toBe(true);
    expect(stale(keys.nestDecisionCount("n2"))).toBe(false);
  });
});

describe("every decision path refreshes the counts", () => {
  const nestView = src("../components/NestView.tsx");
  const stream = src("../components/nest/NestStream.tsx");
  it("Stream's own Publish / Accept / Reject go through refreshAfterDecision", () => {
    expect(stream).toMatch(/refreshAfterDecision\(qc, nestId\)/);
  });
  it("the nest page re-reads its own queue after a Stream decision (Documents header)", () => {
    expect(nestView).toMatch(/<NestStream[\s\S]*?onDecided=\{reconcileSoon\}/);
  });
  it("the nest page's review pane decisions refresh Stream's badge and My Work", () => {
    for (const handler of ["handleApprove", "handleRequestChanges", "handleReject"]) {
      const body = nestView.slice(nestView.indexOf(`const ${handler} = async`));
      expect(body.slice(0, body.indexOf("\n  };")), handler).toMatch(/refreshAfterDecision\(qc, nestId\)/);
    }
  });
});
