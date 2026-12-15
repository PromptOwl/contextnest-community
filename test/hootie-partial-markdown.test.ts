/**
 * PO-1661 EX-2: a streamed answer renders without raw markdown flashing
 * (src/hootie/partial-markdown.ts), on Home and in a channel thread.
 */
import { describe, it, expect } from "vitest";
import { settlePartialMarkdown } from "../src/hootie/partial-markdown.js";

describe("PO-1661 settlePartialMarkdown", () => {
  it("EX-2 the recorded flash: bold and a wiki link both still open", () => {
    expect(settlePartialMarkdown("**CFO dinner — [[Travel")).toBe("**CFO dinner —**");
  });
  it("EX-2 holds back an unfinished wiki link and keeps a finished one", () => {
    expect(settlePartialMarkdown("See [[Pricing plan]] and [[Trav")).toBe("See [[Pricing plan]] and");
    expect(settlePartialMarkdown("See [[Pricing plan]].")).toBe("See [[Pricing plan]].");
  });
  it("EX-2 holds back an unfinished markdown link", () => {
    expect(settlePartialMarkdown("Read [the plan](https://exa")).toBe("Read");
    expect(settlePartialMarkdown("Read [the pl")).toBe("Read");
    expect(settlePartialMarkdown("Read [the plan](x) now")).toBe("Read [the plan](x) now");
  });
  it("EX-2 closes open emphasis and inline code; drops a lone trailing marker", () => {
    expect(settlePartialMarkdown("This is **impor")).toBe("This is **impor**");
    expect(settlePartialMarkdown("This is *quite")).toBe("This is *quite*");
    expect(settlePartialMarkdown("Run `ctx ad")).toBe("Run `ctx ad`");
    expect(settlePartialMarkdown("Done. **")).toBe("Done.");
    expect(settlePartialMarkdown("Done *")).toBe("Done");
  });
  it("EX-2 list bullets and closed emphasis are left alone", () => {
    const list = "* one\n* two **bold** and *it*";
    expect(settlePartialMarkdown(list)).toBe(list);
    expect(settlePartialMarkdown("- a\n- b")).toBe("- a\n- b");
  });
  it("EX-2 an open code fence is closed; emphasis inside code is not touched", () => {
    expect(settlePartialMarkdown("Try:\n```\nconst a = 2 **")).toBe("Try:\n```\nconst a = 2 **\n```");
    expect(settlePartialMarkdown("`a*b` and **x")).toBe("`a*b` and **x**");
  });
  it("EX-2 empty stays empty", () => {
    expect(settlePartialMarkdown("")).toBe("");
  });
});
