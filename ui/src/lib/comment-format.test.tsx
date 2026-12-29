/** Support rich-text formatting in comments. */
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { applyFormat, continueList, mentionsToLinks } from "./comment-format";
import { CommentBody } from "../components/MentionTextarea";

describe("applyFormat", () => {
  it("bold wraps the selection, or drops a ** pair at the caret", () => {
    expect(applyFormat("make this bold", 5, 9, "bold")).toEqual({ value: "make **this** bold", start: 7, end: 11 });
    expect(applyFormat("ab", 1, 1, "bold")).toEqual({ value: "a****b", start: 3, end: 3 });
  });

  it("bold leaves leading and trailing whitespace outside the ** markers", () => {
    expect(applyFormat("please review the budget today", 18, 25, "bold")).toEqual({
      value: "please review the **budget** today",
      start: 20,
      end: 26,
    });
    expect(applyFormat("please review the budget today", 17, 24, "bold")).toEqual({
      value: "please review the **budget** today",
      start: 20,
      end: 26,
    });
    expect(applyFormat("please review the budget today", 17, 25, "bold")).toEqual({
      value: "please review the **budget** today",
      start: 20,
      end: 26,
    });
    expect(applyFormat("a   b", 1, 4, "bold")).toEqual({ value: "a**   **b", start: 3, end: 6 });
  });

  it("line formats prefix every line the selection touches", () => {
    const v = "intro\none\ntwo\noutro";
    expect(applyFormat(v, 7, 11, "bullet").value).toBe("intro\n- one\n- two\noutro");
    expect(applyFormat(v, 7, 11, "numbered").value).toBe("intro\n1. one\n2. two\noutro");
    expect(applyFormat("Title", 2, 2, "heading")).toEqual({ value: "### Title", start: 0, end: 9 });
  });

  // po-1582: toggling never stacks markers, and numbering continues.
  it("po-1582 toggles a list off and on without stacking markers", () => {
    const on = applyFormat("item", 0, 0, "numbered").value;
    expect(on).toBe("1. item");
    const off = applyFormat(on, 3, 3, "numbered").value;
    expect(off).toBe("item");
    expect(applyFormat(off, 0, 0, "numbered").value).toBe("1. item");
    expect(applyFormat("- item", 2, 2, "numbered").value).toBe("1. item");
    expect(applyFormat("- item", 2, 2, "bullet").value).toBe("item");
  });

  it("po-1582 continues the numbering of the line above", () => {
    expect(applyFormat("1. one\ntwo", 8, 8, "numbered").value).toBe("1. one\n2. two");
  });
});

describe("continueList (po-1582)", () => {
  it("Enter on a list item adds the next marker", () => {
    expect(continueList("1. one", 6, 6)).toEqual({ value: "1. one\n2. ", start: 10, end: 10 });
    expect(continueList("- one", 5, 5)).toEqual({ value: "- one\n- ", start: 8, end: 8 });
  });

  it("Enter on an empty item ends the list", () => {
    expect(continueList("1. one\n2. ", 10, 10)).toEqual({ value: "1. one\n", start: 7, end: 7 });
  });

  it("leaves a plain line to the textarea", () => {
    expect(continueList("plain", 5, 5)).toBeNull();
  });
});

describe("mentionsToLinks", () => {
  it("turns mentions into indexed links, escaping brackets", () => {
    expect(
      mentionsToLinks([
        { kind: "text", text: "hi " },
        { kind: "mention", text: "@[Ada]", name: "Ada", resolved: true },
      ]),
    ).toBe("hi [@\\[Ada\\]](#mention-1)");
  });
});

describe("CommentBody", () => {
  const html = (body: string) => renderToStaticMarkup(<CommentBody body={body} members={[]} />);

  it("renders markdown: bold, headings, lists", () => {
    const h = html("### Steps\n\n1. **Open** the board\n2. Drag a card");
    expect(h).toContain("<h3>Steps</h3>");
    expect(h).toContain("<ol>");
    expect(h).toContain("<strong>Open</strong>");
  });

  it("renders bold applied to a selection with a trailing space", () => {
    const formatted = applyFormat("please review the budget today", 18, 25, "bold").value;
    const h = html(formatted);
    expect(h).toContain("<strong>budget</strong>");
    expect(h).not.toContain("**");
  });

  it("keeps a plain comment's line breaks and still styles mentions", () => {
    const h = html("line one\nline two @ada@acme.dev");
    expect(h).toContain("line one\nline two");
    expect(h).toContain("whitespace-pre-wrap");
    expect(h).toContain("bg-primary/10");
  });
});
