import { describe, it, expect } from "vitest";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkMath from "remark-math";
import remarkRehype from "remark-rehype";
import rehypeKatex from "rehype-katex";
import remarkStringify from "remark-stringify";
import { visit } from "unist-util-visit";
import { remarkMathNoCurrency, unescapeMathSpans } from "./markdown-math";

function mathNodes(md: string) {
  const processor = unified()
    .use(remarkParse)
    .use(remarkMath)
    .use(remarkMathNoCurrency)
    .use(remarkStringify);
  const tree = processor.runSync(processor.parse(md), md as any);
  const found: string[] = [];
  visit(tree, (node: any) => {
    if (node.type === "inlineMath" || node.type === "math") found.push(node.value);
  });
  return found;
}

describe("remarkMathNoCurrency", () => {
  it("keeps real inline math", () => {
    expect(mathNodes("Inline $E=mc^2$ here.")).toEqual(["E=mc^2"]);
  });

  it("leaves currency amounts alone", () => {
    expect(mathNodes("Costs $5 and $10 today.")).toEqual([]);
  });

  it("keeps block math", () => {
    expect(mathNodes("$$\n\\int_0^1 x^2 dx\n$$")).toEqual(["\\int_0^1 x^2 dx"]);
  });
});

describe("KaTeX rendering", () => {
  // A typo between dollars must not take the page down with it: the whole app
  // sits under one error boundary, so a throw here would unmount everything.
  async function classes(md: string) {
    const processor = unified()
      .use(remarkParse)
      .use(remarkMath)
      .use(remarkMathNoCurrency)
      .use(remarkRehype)
      .use(rehypeKatex);
    const tree: any = await processor.run(processor.parse(md), md as any);
    const found: string[] = [];
    visit(tree, (node: any) => {
      const cls = node.properties?.className;
      if (cls) found.push(...[].concat(cls));
    });
    return found;
  }

  it("renders valid math", async () => {
    expect(await classes("Inline $E=mc^2$")).toContain("katex");
  });

  it("marks malformed TeX instead of throwing", async () => {
    expect(await classes("Broken $\\frac{1}$ here")).toContain("katex-error");
  });
});

describe("unescapeMathSpans", () => {
  it("restores backslash commands the editor escaped", () => {
    expect(unescapeMathSpans("Inline $\\\\frac{1}{2}$.")).toBe(
      "Inline $\\frac{1}{2}$.",
    );
    expect(unescapeMathSpans("$$\\\\int\\_0^1 x^2 dx$$")).toBe(
      "$$\\int_0^1 x^2 dx$$",
    );
  });

  it("keeps an author's own LaTeX line break", () => {
    // `\\` in LaTeX is a line break; the serializer doubles it to `\\\\`.
    expect(unescapeMathSpans("$$a \\\\\\\\ b$$")).toBe("$$a \\\\ b$$");
  });

  it("leaves prose escapes and currency alone", () => {
    expect(unescapeMathSpans("A \\_literal\\_ underscore.")).toBe(
      "A \\_literal\\_ underscore.",
    );
    expect(unescapeMathSpans("costs $5 and $10")).toBe("costs $5 and $10");
  });

  it("leaves math that needs no unescaping untouched", () => {
    expect(unescapeMathSpans("$E=mc^2$")).toBe("$E=mc^2$");
  });
});

// PO-1651: the rule for single-dollar inline math. Currency is told by
// whitespace just inside either dollar, or a digit right after the closing
// one. A digit after the OPENING dollar is not a signal: `$2x + 3$` is math.
describe("currency rule (PO-1651)", () => {
  it("EX-1 drops the span in '$100 per person (was $80)'", () => {
    expect(mathNodes("Client dinners up to $100 per person (was $80).")).toEqual([]);
  });

  it("EX-3 drops '$100perperson$80' (closing $ followed by a digit)", () => {
    expect(mathNodes("Up to $100perperson$80 now.")).toEqual([]);
  });

  it("drops a span whose closing $ is followed by a digit", () => {
    expect(mathNodes("from $a to b$5 later")).toEqual([]);
  });

  it("keeps math that only looks close to currency", () => {
    expect(mathNodes("Area $x^2$, energy $E=mc^2$.")).toEqual(["x^2", "E=mc^2"]);
  });

  it("does not apply the single-dollar rule to $$ spans", () => {
    expect(mathNodes("Inline $$2x$$ here.")).toEqual(["2x"]);
  });

  it("EX-7 never unescapes inside a currency span", () => {
    expect(unescapeMathSpans("Up to $100\\_a\\_b$80")).toBe("Up to $100\\_a\\_b$80");
    expect(unescapeMathSpans("Up to $100 per \\_x (was $80)")).toBe(
      "Up to $100 per \\_x (was $80)",
    );
  });
});

describe("editor round-trip shape (PO-1651)", () => {
  it("EX-6 keeps a display block the editor wrote back on one line", () => {
    // TipTap has no math node: a `$$` block comes back as one paragraph,
    // padded inside the fences. It must still typeset in the Preview.
    expect(mathNodes("$$ \\int_0^1 x^2 dx $$")).toEqual(["\\int_0^1 x^2 dx"]);
  });
});

// Red team 2026-12-07: the leading-digit rule turned real math into text.
describe("inline math that starts with a digit (PO-1651 fix)", () => {
  // Plain loops, not it.each: vitest reads `$name` in an each-title as a field.
  for (const value of ["2x + 3", "0 < x < 1", "1/2", "10^{-3}"]) {
    it(`typesets ${value} between single dollars`, () => {
      expect(mathNodes(`So $${value}$ holds.`)).toEqual([value]);
    });
  }

  it("restores < > & the editor wrote as entities inside math (found by the e2e run: $0 < x < 1$ in Preview)", () => {
    expect(unescapeMathSpans("So $0 &lt; x &lt; 1$ holds.")).toBe("So $0 < x < 1$ holds.");
    expect(unescapeMathSpans("$a &gt; b$ and $$p &amp; q$$")).toBe("$a > b$ and $$p & q$$");
    // Prose keeps its entities; so does a price line.
    expect(unescapeMathSpans("a &lt; b, costs $5 &lt; $10")).toBe("a &lt; b, costs $5 &lt; $10");
    expect(mathNodes(unescapeMathSpans("So $0 &lt; x &lt; 1$ holds."))).toEqual(["0 < x < 1"]);
  });

  it("unescapes editor escapes inside digit-led math", () => {
    expect(unescapeMathSpans("$2x\\_1 + 3$")).toBe("$2x_1 + 3$");
  });

  const prices = [
    "Costs $5 and $10 today.",
    "Client dinners up to $100 per person (was $80).",
    "Up to $100perperson$80 now.",
    "From $1,200 to $3,000 a month.",
    "Tickets are $5-$10 at the door.",
    "Lunch $12, dinner $30, taxi $8.50.",
    "A single $20 bill.",
  ];
  prices.forEach((md, i) => {
    it(`still reads price sentence ${i + 1} as text`, () => {
      expect(mathNodes(md)).toEqual([]);
      expect(unescapeMathSpans(md)).toBe(md);
    });
  });
});

// po-1792: the Globex pricing note on dev. Fixed by the PO-1651 rule (the
// closing $ has a space inside it); kept as a regression.
describe("po-1792 currency in a paragraph", () => {
  const md = "**Note:** Pro increased from $25 to $30 in November 2026.";
  it("reads '$25 to $30' as text, dollars and spaces kept", () => {
    expect(mathNodes(md)).toEqual([]);
    expect(unescapeMathSpans(md)).toBe(md);
  });
});
