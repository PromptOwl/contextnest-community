import { describe, expect, it } from "vitest";
import { mergeDisjointParagraphs } from "./merge-conflict";

describe("po-2148 mergeDisjointParagraphs", () => {
  const base = "First paragraph.\n\nMiddle paragraph.\n\nLast paragraph.";

  it("EX-1: merges disjoint edits to first and last paragraphs", () => {
    const theirs = "First paragraph by Ana.\n\nMiddle paragraph.\n\nLast paragraph.";
    const mine = "First paragraph.\n\nMiddle paragraph.\n\nLast paragraph by Ben.";
    expect(mergeDisjointParagraphs(base, mine, theirs)).toEqual({
      merged: "First paragraph by Ana.\n\nMiddle paragraph.\n\nLast paragraph by Ben.",
    });
  });

  it("EX-2: returns null when both edited the same paragraph differently", () => {
    const theirs = "First by Ana.\n\nMiddle paragraph.\n\nLast paragraph.";
    const mine = "First by Ben.\n\nMiddle paragraph.\n\nLast paragraph.";
    expect(mergeDisjointParagraphs(base, mine, theirs)).toEqual({ merged: null });
  });

  it("returns null on structural paragraph count mismatch", () => {
    const theirs = `${base}\n\nAdded paragraph by Ana.`;
    const mine = "First by Ben.\n\nMiddle paragraph.\n\nLast paragraph.";
    expect(mergeDisjointParagraphs(base, mine, theirs)).toEqual({ merged: null });
  });

  it("keeps identical edits from both sides cleanly", () => {
    const same = "Same edit.\n\nMiddle paragraph.\n\nLast paragraph.";
    expect(mergeDisjointParagraphs(base, same, same)).toEqual({ merged: same });
  });
});
