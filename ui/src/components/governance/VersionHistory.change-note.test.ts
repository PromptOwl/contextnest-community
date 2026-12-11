/** #768 W2-3: the history names the person and the verb, never a review id. */
import { describe, it, expect } from "vitest";
import { parseChangeNote } from "./VersionHistory";

describe("parseChangeNote", () => {
  it("labels a publish from review and from a batch, today's notes and the old ones alike", () => {
    expect(parseChangeNote("Published by Rita").action?.label).toBe("Published in review");
    expect(parseChangeNote("Published in a batch by Rita").action?.label).toBe("Published in a batch");
    expect(parseChangeNote("Approved in bulk review").action?.label).toBe("Published in a batch");
    expect(parseChangeNote("Approved review request 1b2c3d4e-0000").action?.label).toBe("Published in review");
    expect(parseChangeNote("Rejected review request 1b2c3d4e-0000").action).toMatchObject({ label: "Review Rejected", rejected: true });
  });
  it("leaves a person's own note alone", () => {
    expect(parseChangeNote("Tightened the intro")).toEqual({ note: "Tightened the intro" });
  });
});
