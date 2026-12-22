/** po-1799: an open task's relations re-read when the tab gets focus back, so a blocker closed elsewhere clears its Blocked badge. */
import { describe, expect, it } from "vitest";
import { reads } from "./queries";

describe("po-1799: the task detail's relations are not stale after a blocker is done elsewhere", () => {
  it("coming back to the tab re-reads the relations at once", () => {
    expect(reads.nodeRelations("n1", "nodes/a").refetchOnWindowFocus).toBe("always");
  });
});
