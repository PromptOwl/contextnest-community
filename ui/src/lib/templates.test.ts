import { describe, it, expect } from "vitest";
import { canRetire, retireMessage, reviewQueueLink, statusLabel, templateDocLink } from "./templates";

describe("templates admin (PO-1620)", () => {
  it("labels each status", () => {
    expect(statusLabel({ status: "published" })).toEqual({ text: "Published", tone: "ok" });
    expect(statusLabel({ status: "draft" }).text).toBe("Draft, not published");
    expect(statusLabel({ status: "retired" }).text).toBe("Retired");
    expect(statusLabel({ status: "marketplace" }).text).toBe("Marketplace (not served)");
    expect(statusLabel({ status: "invalid" }).tone).toBe("warn");
  });
  it("EX-13: links a library template's manifest and the library's review queue; a built-in one has no document link", () => {
    expect(templateDocLink({ library_nest_id: "L1", id: "acme" })).toBe("/nest/L1?doc=nodes%2Fseeds%2Facme%2Fseed");
    expect(templateDocLink({ library_nest_id: null, id: "ideation" })).toBeNull();
    expect(reviewQueueLink("L1")).toBe("/nest/L1?tab=review");
  });
  it("only library templates that load can be retired or brought back", () => {
    expect(canRetire({ source: "library", status: "published" })).toBe(true);
    expect(canRetire({ source: "library", status: "retired" })).toBe(true);
    expect(canRetire({ source: "library", status: "draft" })).toBe(false);
    expect(canRetire({ source: "bundled", status: "published" })).toBe(false);
  });
  it("says that a retire waits for review", () => {
    expect(retireMessage({ template_id: "acme", library_nest_id: "L", retired: true, status: "draft", manifest_id: "m", review_id: "r" })).toMatch(/review queue.*take it off/);
    expect(retireMessage({ template_id: "acme", library_nest_id: "L", retired: false, status: "unchanged", manifest_id: "m", review_id: null })).toBe("acme is already offered.");
  });
});
