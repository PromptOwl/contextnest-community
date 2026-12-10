/**
 * Markdown that is still arriving, made safe to render (PO-1661).
 *
 * A streamed answer is cut at an arbitrary point: "**CFO dinner — [[Travel"
 * renders its `**` and `[[` as raw characters until the rest arrives, then
 * snaps into bold and a chip. Settling the tail hides that flash:
 *
 *   - an unfinished `[[wiki link` or `[link](…` is held back until it closes;
 *   - an open `**`, `*` or inline `` ` `` is closed at the end of the text;
 *   - an open ``` fence is closed;
 *   - a lone marker at the very end (`*`, `**`, `` ` ``, `[`) is dropped.
 *
 * Text only: it never adds a link, a URL or anything the full answer won't
 * have. Run it on the raw model text BEFORE `inertAnswer` (which escapes link
 * syntax). The finished answer is rendered as it is, never through this.
 */

/** A channel answer's body until its first words arrive (agents/thread-answer.ts). */
export const WORKING_LINE = "Looking in the nest…";

const FENCE = /^\s{0,3}(```|~~~)/;

export function settlePartialMarkdown(text: string): string {
  if (!text) return text;
  // Code fences: an odd count means the last one is still open.
  const lines = text.split("\n");
  let open = false;
  let lastFence = -1;
  for (let i = 0; i < lines.length; i++) {
    if (FENCE.test(lines[i])) {
      open = !open;
      lastFence = i;
    }
  }
  if (open) {
    // Settle only what is before the fence; the code itself shows as it comes.
    const before = settleProse(lines.slice(0, lastFence).join("\n"));
    const code = lines.slice(lastFence).join("\n");
    return `${before}${before ? "\n" : ""}${code}\n${lines[lastFence].trim().slice(0, 3)}`;
  }
  // The prose after the last closed fence is the only part still changing.
  if (lastFence >= 0) {
    const head = lines.slice(0, lastFence + 1).join("\n");
    const tail = lines.slice(lastFence + 1).join("\n");
    return `${head}\n${settleProse(tail)}`;
  }
  return settleProse(text);
}

/** The prose tail: hold back unfinished links, close open emphasis. */
function settleProse(text: string): string {
  let s = text;
  // An unfinished wiki link: `[[` with no `]]` after it.
  const wiki = s.lastIndexOf("[[");
  if (wiki >= 0 && s.indexOf("]]", wiki) < 0) s = s.slice(0, wiki);
  // An unfinished markdown link: `[text` or `[text](url` not yet closed.
  const link = /\[(?!\[)[^\]\n]*(\]\([^)\n]*)?$/.exec(s);
  if (link && !(link[0].endsWith(")") && link[1])) s = s.slice(0, link.index);
  s = s.replace(/\s+$/, "");
  // A lone marker at the very end says nothing yet.
  s = s.replace(/(\*{1,3}|`|\[)$/, "").replace(/\s+$/, "");

  // Inline code first: inside it, `*` is literal.
  const ticks = countOutsideCode(s, "`");
  if (ticks % 2 === 1) return `${s}\``;
  const bold = countOutsideCode(s, "**");
  const italic = countItalicStars(s);
  let close = "";
  if (italic % 2 === 1) close += "*";
  if (bold % 2 === 1) close += "**";
  return close ? `${s}${close}` : s;
}

/** Occurrences of `mark` outside inline code spans. */
function countOutsideCode(s: string, mark: string): number {
  if (mark === "`") return (s.match(/`/g) ?? []).length;
  let n = 0;
  for (const part of s.split("`").filter((_, i) => i % 2 === 0)) {
    let at = part.indexOf(mark);
    while (at >= 0) {
      n++;
      at = part.indexOf(mark, at + mark.length);
    }
  }
  return n;
}

/** Single `*` emphasis markers: not part of `**`, not a list bullet. */
function countItalicStars(s: string): number {
  let n = 0;
  for (const part of s.split("`").filter((_, i) => i % 2 === 0)) {
    const stripped = part.replace(/\*\*/g, "").replace(/^(\s*)\*(?=\s)/gm, "$1");
    n += (stripped.match(/\*/g) ?? []).length;
  }
  return n;
}
