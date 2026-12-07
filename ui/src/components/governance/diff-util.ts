/**
 * Pure unified line-diff, framework-free so it's unit-testable without a DOM.
 * Emits lines prefixed `+ ` / `- ` / `  ` that DiffViewer colorizes.
 *
 * The diff is jsdiff's Myers line diff (the `diff` package the engine already
 * ships for its stored patches), so two edits at opposite ends of a long
 * document are two edits, not "everything between them rewritten". Its cost
 * grows with the number of changed lines, not the size of the document, and is
 * bounded: past MAX_CHANGED_LINES added + removed lines it stops and returns
 * null, which DiffViewer shows as "too many lines changed" with a way to the
 * full document. It never draws a diff it did not compute.
 */
import { diffArrays } from "diff";

/** Added + removed lines past which no line diff is drawn (about half a
 *  second of work in the worst case; a 20,000-line document with a handful of
 *  edits takes milliseconds). */
export const MAX_CHANGED_LINES = 2000;

/** CRLF, lone CR and LF are one line ending: a document saved from Windows is
 *  not a rewrite of every line. */
const lf = (text: string | null | undefined): string => (text ?? "").replace(/\r\n?/g, "\n");

/** Whether two texts are the same once line endings are set aside. */
export function sameText(a: string | null | undefined, b: string | null | undefined): boolean {
  return lf(a) === lf(b);
}

// The last answer: the review pane asks for the same diff from its summary
// line and its Changes tab, and again on every render.
let last: { a: string; b: string; out: string | null } | null = null;

/** The line diff of two texts, or null when too many lines changed to compare
 *  (see MAX_CHANGED_LINES). */
export function unifiedDiff(oldText: string, newText: string): string | null {
  const a = lf(oldText);
  const b = lf(newText);
  if (last && last.a === a && last.b === b) return last.out;
  const parts = diffArrays(a.split("\n"), b.split("\n"), { maxEditLength: MAX_CHANGED_LINES });
  const out = parts
    ? parts.flatMap((p) => p.value.map((line) => (p.added ? "+ " : p.removed ? "- " : "  ") + line)).join("\n")
    : null;
  last = { a, b, out };
  return out;
}
