// PO-1651: dollar amounts render as written; real math still typesets.
// Rendered end to end through DocumentViewer, because the earlier bug lived
// between the mdast fix-up and remark-rehype (a reverted span kept its
// `data.hName`, so KaTeX still typeset it while the mdast looked like text).
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { DocumentViewer } from "./DocumentViewer";

const render = (md: string) => renderToStaticMarkup(<DocumentViewer content={md} />);
const textOf = (html: string) => html.replace(/<[^>]+>/g, "");

describe("DocumentViewer math vs currency", () => {
  it("EX-1 renders a sentence with two prices exactly as written", () => {
    const html = render("- Client dinners up to $100 per person (was $80).");
    expect(html).not.toContain("katex");
    expect(html).not.toContain("math-inline");
    expect(textOf(html)).toContain("Client dinners up to $100 per person (was $80).");
  });

  it("EX-2 leaves '$5 and $10' alone", () => {
    const html = render("Costs $5 and $10 today.");
    expect(html).not.toContain("katex");
    expect(textOf(html)).toContain("Costs $5 and $10 today.");
  });

  it("EX-3 leaves '$100perperson$80' alone (closing $ followed by a digit)", () => {
    const html = render("Up to $100perperson$80 now.");
    expect(html).not.toContain("katex");
    expect(textOf(html)).toContain("Up to $100perperson$80 now.");
  });

  it("EX-4 still typesets real inline math", () => {
    const html = render("Inline $x^2$ and $E=mc^2$.");
    expect(html.match(/class="katex"/g)?.length).toBe(2);
  });

  it("EX-6 typesets the one-line $$ block the editor Preview renders", () => {
    expect(render("$$ \\int_0^1 x^2 dx $$")).toContain("class=\"katex\"");
  });

  it("EX-5 still typesets $$ display math", () => {
    const html = render("$$\n\\int_0^1 x^2 dx\n$$");
    expect(html).toContain("katex-display");
  });

  it("typesets inline math that starts with a digit", () => {
    const html = render("Solve $2x + 3$, where $0 < x < 1$, half is $1/2$ and tiny is $10^{-3}$.");
    expect(html.match(/class="katex"/g)?.length).toBe(4);
  });

  it("leaves '$1,200 to $3,000' alone", () => {
    const html = render("From $1,200 to $3,000 a month.");
    expect(html).not.toContain("katex");
    expect(textOf(html)).toContain("From $1,200 to $3,000 a month.");
  });
});
