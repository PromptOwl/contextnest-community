import { describe, expect, it } from "vitest";
import { mergeDisjointParagraphs, mergeDocument } from "./merge-conflict";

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

describe("po-2148 mergeDocument", () => {
  const base = { title: "Plan", content: "First.\n\nLast.", tags: ["a"], schedule: "" };

  it("keeps my title and text changes along with their text change", () => {
    const mine = { ...base, title: "Plan B", content: "First.\n\nLast by Ben." };
    const theirs = { ...base, content: "First by Ana.\n\nLast." };
    expect(mergeDocument(base, mine, theirs)).toEqual({
      doc: { ...base, title: "Plan B", content: "First by Ana.\n\nLast by Ben." },
      clashes: [],
    });
  });

  it("a title-only edit keeps their text, and never sends my old tags over theirs", () => {
    const mine = { ...base, title: "Plan B" };
    const theirs = { ...base, content: "Rewritten by Ana.", tags: ["a", "b"] };
    expect(mergeDocument(base, mine, theirs)).toEqual({ doc: { ...theirs, title: "Plan B" }, clashes: [] });
  });

  it("names each clash and keeps mine there, with their other changes", () => {
    const mine = { ...base, title: "Ben's", content: "Ben.\n\nLast." };
    const theirs = { ...base, title: "Ana's", content: "Ana.\n\nLast.", tags: ["b"] };
    expect(mergeDocument(base, mine, theirs)).toEqual({
      doc: { ...mine, tags: ["b"] },
      clashes: ["text", "title"],
    });
  });

  it("keeps extra blank lines, for example inside a code block", () => {
    const code = "```\na\n\n\nb\n```";
    const b = { ...base, content: `One.\n\n${code}\n\nTwo.` };
    const mine = { ...b, content: `One.\n\n${code}\n\nTwo by Ben.` };
    const theirs = { ...b, content: `One by Ana.\n\n${code}\n\nTwo.` };
    expect(mergeDocument(b, mine, theirs).doc.content).toBe(`One by Ana.\n\n${code}\n\nTwo by Ben.`);
  });
});
