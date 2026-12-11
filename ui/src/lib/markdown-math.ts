/**
 * remark-math is greedy with single dollars: "costs $5 and $10" parses the
 * span between them as math. A single-dollar span is currency, and goes back
 * to the literal source text it came from, when:
 *   - there is whitespace just inside either dollar ("$5 and $"), or
 *   - a digit follows the closing dollar ("$5-$10").
 * A digit after the opening dollar is NOT a signal: `$2x + 3$`, `$1/2$` and
 * `$10^{-3}$` are math. What that leaves ambiguous is a lone span with no
 * inner edge space and no digit after it, such as "$50k$": it is math.
 * Inline `$$…$$` is never currency, and keeps the rule it had before: only a
 * parsed value that starts or ends with whitespace goes back to text. The
 * editor writes a display block back as `$$ \int … $$` on one line, so the
 * padding inside the fence must not count.
 *
 * The reverted node is replaced outright, not retyped: remark-math puts
 * `data.hName`/`hProperties` on math nodes and remark-rehype follows them
 * whatever the node's type, so a retyped node still reached KaTeX (PO-1651).
 */
import type { Plugin } from "unified";
import type { Root } from "mdast";
import { visit } from "unist-util-visit";

/**
 * `raw` is the span as written, dollars included; `after` the character
 * right after it; `value` remark-math's parsed body.
 */
export function isCurrencySpan(raw: string, after: string, value = ""): boolean {
  if (raw.startsWith("$$")) return /^\s|\s$/.test(value);
  const inner = raw.slice(1, -1);
  return /^\s|\s$/.test(inner) || /^\d/.test(after);
}

export const remarkMathNoCurrency: Plugin<[], Root> = () => (tree, file) => {
  const source = String(file);
  visit(tree, "inlineMath", (node: any, index, parent: any) => {
    if (!parent || index === undefined || index === null) return;
    const { start, end } = node.position ?? {};
    const known = !!(start && end) && end.offset <= source.length;
    const raw = known ? source.slice(start.offset, end.offset) : `$${node.value ?? ""}$`;
    const after = known ? source.charAt(end.offset) : "";
    if (!isCurrencySpan(raw, after, node.value ?? "")) return;
    parent.children.splice(index, 1, { type: "text", value: raw, position: node.position });
    return index + 1;
  });
};

/**
 * The editor's markdown serializer escapes markdown's own specials in every
 * text node, so `\frac` leaves it as `\\frac` and `x_1` as `x\_1`. Inside
 * `$…$` that is not decoration: KaTeX reads `\\` as a line break and the
 * command name vanishes, rendering `\frac{1}{2}` as "frac12".
 *
 * It also writes `<` as `&lt;` (and `>`, `&` likewise), so `$0 < x < 1$`
 * reached KaTeX as "0 &lt; x &lt; 1".
 *
 * Undo that escaping inside math spans only — LaTeX reaches KaTeX as typed
 * while ordinary prose keeps its escapes. Currency ("costs $5 and $10") is
 * skipped by the same rule the renderer applies (see remarkMathNoCurrency).
 * The lookarounds here and `isCurrencySpan` are one rule written twice:
 * change them together (#718 review).
 */
const MATH_SPAN = /\$\$([\s\S]+?)\$\$|\$(?![\s$])([^\n$]*[^\s$])\$(?!\d)/g;
const MD_ESCAPE = /\\([`*\\~[\]_])/g;
// The serializer also writes `<`, `>` and `&` in text as HTML entities.
const ENTITIES: Record<string, string> = { "&lt;": "<", "&gt;": ">", "&amp;": "&" };

export function unescapeMathSpans(md: string): string {
  return md.replace(MATH_SPAN, (whole, block?: string, inline?: string) => {
    const body = block ?? inline;
    if (body === undefined) return whole;
    const bare = body.replace(MD_ESCAPE, "$1").replace(/&(?:lt|gt|amp);/g, (e) => ENTITIES[e]);
    return block === undefined ? `$${bare}$` : `$$${bare}$$`;
  });
}
