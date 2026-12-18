/** po-1606: pasted bullet lists render compact. */
import { describe, it, expect } from "vitest";
import { compactLists } from "./comment-format";

describe("compactLists", () => {
  it("drops blank lines between markdown bullets", () => {
    expect(compactLists("- a\n\n- b\n\n\n- c")).toBe("- a\n- b\n- c");
  });
  it("handles numbered items and pasted • bullets", () => {
    expect(compactLists("1. a\n\n2. b")).toBe("1. a\n2. b");
    expect(compactLists("• a\n\n• b")).toBe("• a\n• b");
  });
  it("keeps the blank line between a list and a paragraph", () => {
    expect(compactLists("- a\n\nAfter")).toBe("- a\n\nAfter");
    expect(compactLists("Before\n\n- a")).toBe("Before\n\n- a");
  });
  it("leaves fenced code alone", () => {
    const code = "```\n- a\n\n- b\n```";
    expect(compactLists(code)).toBe(code);
  });
});
