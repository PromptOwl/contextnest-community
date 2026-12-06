/**
 * remark-math is greedy with single dollars: "costs $5 and $10" parses the
 * span between them as math. Apply the remark-math / pandoc rule for
 * single-dollar inline math and put the offenders back as the literal source
 * text they came from:
 *   - the opening `$` is not followed by whitespace or a digit,
 *   - the closing `$` is not preceded by whitespace or followed by a digit.
 * Inline `$$…$$` keeps only the no-surrounding-whitespace part (GitHub's rule).
 *
 * The reverted node is replaced outright, not retyped: remark-math puts
 * `data.hName`/`hProperties` on math nodes and remark-rehype follows them
 * whatever the node's type, so a retyped node still reached KaTeX (PO-1651).
 */
import type { Plugin } from "unified";
import type { Root } from "mdast";
import { visit } from "unist-util-visit";

/** `raw` is the span as written, dollars included; `after` the next char. */
export function isCurrencySpan(raw: string, after: string): boolean {
  const fence = raw.startsWith("$$") ? 2 : 1;
  const inner = raw.slice(fence, raw.length - fence);
  if (/^\s|\s$/.test(inner)) return true;
  if (fence === 2) return false;
  return /^\d/.test(inner) || /^\d/.test(after);
}

export const remarkMathNoCurrency: Plugin<[], Root> = () => (tree, file) => {
  const source = String(file);
  visit(tree, "inlineMath", (node: any, index, parent: any) => {
    if (!parent || index === undefined || index === null) return;
    const { start, end } = node.position ?? {};
    const known = !!(start && end) && end.offset <= source.length;
    const raw = known ? source.slice(start.offset, end.offset) : `$${node.value ?? ""}$`;
    const after = known ? source.charAt(end.offset) : "";
    if (!isCurrencySpan(raw, after)) return;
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
 * Undo that escaping inside math spans only — LaTeX reaches KaTeX as typed
 * while ordinary prose keeps its escapes. Currency ("costs $5 and $10") is
 * skipped by the same rule the renderer applies (see remarkMathNoCurrency).
 */
const MATH_SPAN = /\$\$([\s\S]+?)\$\$|\$(?![\s$\d])([^\n$]*[^\s$])\$(?!\d)/g;
const MD_ESCAPE = /\\([`*\\~[\]_])/g;

export function unescapeMathSpans(md: string): string {
  return md.replace(MATH_SPAN, (whole, block?: string, inline?: string) => {
    const body = block ?? inline;
    if (body === undefined) return whole;
    const bare = body.replace(MD_ESCAPE, "$1");
    return block === undefined ? `$${bare}$` : `$$${bare}$$`;
  });
}
