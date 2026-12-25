/**
 * Comment formatting. A comment body is markdown — the same format as a
 * document — typed in a plain textarea, so the toolbar inserts the syntax
 * (applyFormat) and CommentBody renders it, mentions kept (mentionsToLinks).
 */
import type { MentionSegment } from "./comment-mentions";

export type CommentFormat = "bold" | "heading" | "bullet" | "numbered";

/** `value` with `kind` applied to the selection [start, end), and the selection to restore. */
export function applyFormat(
  value: string,
  start: number,
  end: number,
  kind: CommentFormat,
): { value: string; start: number; end: number } {
  if (kind === "bold") {
    // Keep leading/trailing whitespace outside `**...**` so CommonMark renders
    // the word bold instead of literal asterisks (e.g. double-clicking on Windows
    // often includes the trailing space).
    const selected = value.slice(start, end);
    const lead = selected.match(/^\s*/)?.[0].length ?? 0;
    const trail = selected.match(/\s*$/)?.[0].length ?? 0;
    const from = lead + trail < selected.length ? start + lead : start;
    const to = lead + trail < selected.length ? end - trail : end;
    const next = `${value.slice(0, from)}**${value.slice(from, to)}**${value.slice(to)}`;
    return { value: next, start: from + 2, end: to + 2 };
  }
  // Line formats toggle on every line the selection touches (po-1582): off when
  // all of them already have it, else on, replacing any other line marker.
  const from = value.lastIndexOf("\n", start - 1) + 1;
  const nl = value.indexOf("\n", end);
  const to = nl === -1 ? value.length : nl;
  const lines = value.slice(from, to).split("\n");
  const own = kind === "heading" ? HEADING : kind === "bullet" ? BULLET : NUMBERED;
  const off = lines.every((l) => own.test(l));
  // A numbered list continues the one on the line above instead of restarting at 1.
  const above = NUMBERED.exec(value.slice(value.lastIndexOf("\n", from - 2) + 1, Math.max(from - 1, 0)));
  const first = above ? Number(above[1]) + 1 : 1;
  const block = lines
    .map((l) => l.replace(MARKER, ""))
    .map((l, i) => (off ? l : (kind === "heading" ? "### " : kind === "bullet" ? "- " : `${first + i}. `) + l))
    .join("\n");
  return { value: value.slice(0, from) + block + value.slice(to), start: from, end: from + block.length };
}

const HEADING = /^#{1,6} /;
const BULLET = /^[-*+] /;
const NUMBERED = /^(\d+)[.)] /;
const MARKER = /^(?:#{1,6} |[-*+] |\d+[.)] )/;

/**
 * Enter on a list line (po-1582): the next line gets the next marker ("2. ",
 * "- "); Enter on an empty item ends the list. Null when the caret line is
 * not a list item, so the textarea adds its plain newline.
 */
export function continueList(value: string, start: number, end: number): { value: string; start: number; end: number } | null {
  const from = value.lastIndexOf("\n", start - 1) + 1;
  const line = value.slice(from, start);
  const m = /^([-*+]|\d+[.)]) /.exec(line);
  if (!m) return null;
  const eol = value.indexOf("\n", end);
  if (line.trim() === m[1] && !value.slice(end, eol === -1 ? value.length : eol).trim()) {
    const next = value.slice(0, from) + value.slice(end);
    return { value: next, start: from, end: from };
  }
  const n = /^(\d+)([.)])$/.exec(m[1]);
  const marker = n ? `${Number(n[1]) + 1}${n[2]} ` : `${m[1]} `;
  const at = start + 1 + marker.length;
  return { value: `${value.slice(0, start)}\n${marker}${value.slice(end)}`, start: at, end: at };
}

/** Markdown with each mention as a `#mention-<i>` link, so the renderer can style it as segment i. */
export function mentionsToLinks(segments: MentionSegment[]): string {
  return segments
    .map((s, i) => (s.kind === "text" ? s.text : `[${s.text.replace(/[[\]\\]/g, "\\$&")}](#mention-${i})`))
    .join("");
}

const BULLET_LINE = /^[ \t]*(?:[-*+•●◦▪‣]|\d+[.)])[ \t]/;

/**
 * po-1606: a list pasted from elsewhere often has blank lines between its
 * items, which renders as a loose list (each item a spaced paragraph). Drop
 * the blank lines between two bullet lines; fenced code is left alone.
 */
export function compactLists(markdown: string): string {
  return markdown
    .split(/(^```[\s\S]*?^```)/m)
    .map((part, i) => {
      if (i % 2) return part;
      const lines = part.split("\n");
      const out: string[] = [];
      for (let j = 0; j < lines.length; j++) {
        if (lines[j].trim() === "" && out.length && BULLET_LINE.test(out[out.length - 1])) {
          let k = j;
          while (k < lines.length && lines[k].trim() === "") k++;
          if (k < lines.length && BULLET_LINE.test(lines[k])) {
            j = k - 1;
            continue;
          }
        }
        out.push(lines[j]);
      }
      return out.join("\n");
    })
    .join("");
}
