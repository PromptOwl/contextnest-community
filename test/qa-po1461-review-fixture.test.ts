import { describe, expect, it } from "vitest";

// QA fixture for PO-1461: this PR is a review test and is closed without merging.
describe("PO-1461 review fixture", () => {
  it("EX-1: a test named for the first example", () => {
    expect(1 + 1).toBe(2);
  });

  it("EX-2: a test named for the second example", () => {
    expect("a".length).toBe(1);
  });
});
