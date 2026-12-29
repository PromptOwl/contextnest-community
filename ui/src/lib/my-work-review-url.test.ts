import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { myWorkReviewFromSearch, myWorkReviewParam, sameMyWorkReview } from "./review-pane";

const NEST = "0918c6ae-07a2-4ba2-b0b8-cd8f254b23a2";

describe("PO-1825: My Work puts the open change in the URL", () => {
  it("EX-1: the change round-trips through ?review=, node ids with slashes and colons included", () => {
    for (const nodeId of ["nodes/pricing/plans", "nodes/a:b"]) {
      const q = new URLSearchParams({ review: myWorkReviewParam({ nestId: NEST, nodeId }) }).toString();
      expect(myWorkReviewFromSearch(`?${q}`)).toEqual({ nestId: NEST, nodeId });
    }
  });

  it("a link without a change, or a malformed one, opens the list", () => {
    for (const s of ["", "?review=", "?review=nodes/x", `?review=${NEST}:`, "?review=:nodes/x"]) {
      expect(myWorkReviewFromSearch(s)).toBeNull();
    }
  });

  it("two picks of the same change are one, whatever else they carry", () => {
    expect(sameMyWorkReview({ nestId: NEST, nodeId: "n" }, { nestId: NEST, nodeId: "n" })).toBe(true);
    expect(sameMyWorkReview(null, undefined)).toBe(true);
    expect(sameMyWorkReview(null, { nestId: NEST, nodeId: "n" })).toBe(false);
  });

  const app = readFileSync(join(__dirname, "..", "App.tsx"), "utf8");
  const page = readFileSync(join(__dirname, "..", "pages", "app", "my-work", "page.tsx"), "utf8");

  it("EX-1/EX-3: App writes ?review= for My Work and opens a pasted link on that change", () => {
    expect(app).toContain('params.set("review", myWorkReviewParam(view.openReview))');
    expect(app).toContain("myWorkReviewFromSearch(window.location.search)");
  });

  it("EX-2: each change opened is a Back stop, and Back hands the change back to the page", () => {
    expect(app).toMatch(/view\.page === "dashboard" && view\.openReview\) return `review:/);
    expect(page).toContain("selectReview(openRev ?");
    expect(page).toContain("initialReview ?? null");
  });

  it("the change the page opens by itself stays out of the URL (CN-WORK-005)", () => {
    expect(page).toMatch(/autoOpenedRef\.current = true;[\s\S]*openRow\(firstRow/);
    expect(page).toMatch(/if \(autoOpenedRef\.current\) \{\s*autoOpenedRef\.current = false;\s*return;/);
  });
});
