/**
 * Unified-patch parser for {@link DiffViewer}. Framework-free so it's
 * unit-testable without a DOM or the `@/` alias, same as diff-util.ts.
 *
 * Handles both patch flavours the app renders:
 *   - what the engine stores per version (`createPatch` output: an `Index: vN`
 *     header, an `====` underline, `---`/`+++` file lines, then `@@` hunks)
 *   - the `+ `/`- `/`  ` prefixed form unifiedDiff() emits for the editor's
 *     unsaved-changes preview, which has no hunk headers at all
 */

export type Row = {
  kind: "add" | "del" | "ctx" | "hunk";
  oldNo: number | null;
  newNo: number | null;
  text: string;
};

function parseHunkHeader(
  line: string,
): { oldStart: number; newStart: number } | null {
  // @@ -oldStart,oldLen +newStart,newLen @@
  const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
  if (!m) return null;
  return { oldStart: Number(m[1]), newStart: Number(m[2]) };
}

export function toRows(patch: string): Row[] {
  const lines = patch.split(/\r?\n/);
  const rows: Row[] = [];
  // Lines are numbered from 1 on both sides. A stored patch's hunk headers
  // set the numbers; unifiedDiff()'s form has none and starts at line 1.
  let oldNo = 1;
  let newNo = 1;
  let inHunk = false;
  for (const line of lines) {
    // The `Index: vN` / `====` / `---` / `+++` preamble is pure metadata and is
    // dropped: the UI already heads the diff with "Changes in vN (from vM)".
    // Only skipped before the first @@ — inside a hunk `----` is a deleted
    // markdown frontmatter rule, not a file header.
    if (
      !inHunk &&
      (line.startsWith("+++") ||
        line.startsWith("---") ||
        line.startsWith("diff ") ||
        line.startsWith("index ") ||
        line.startsWith("Index: ") ||
        /^=+$/.test(line))
    ) {
      continue;
    }
    const hunk = parseHunkHeader(line);
    if (hunk) {
      oldNo = hunk.oldStart;
      newNo = hunk.newStart;
      inHunk = true;
      rows.push({ kind: "hunk", oldNo: null, newNo: null, text: line });
      continue;
    }
    if (line.startsWith("+")) {
      rows.push({ kind: "add", oldNo: null, newNo: newNo++, text: line.slice(1) });
    } else if (line.startsWith("-")) {
      rows.push({ kind: "del", oldNo: oldNo++, newNo: null, text: line.slice(1) });
    } else {
      // context (leading space) or blank tail line
      const text = line.startsWith(" ") ? line.slice(1) : line;
      rows.push({ kind: "ctx", oldNo: oldNo++, newNo: newNo++, text });
    }
  }
  return rows;
}

/** A run of unchanged lines folded away (PO-1678); `rows` are what it hides. */
export type FoldRow = { kind: "fold"; rows: Row[] };

/**
 * Keep `context` unchanged lines around each change and fold the rest, the way
 * a GitHub "Files changed" view does. A run only folds when it would hide more
 * than `context` lines, so a fold never hides less than it costs to show.
 * Hunk headers are dropped when folding: the fold rows say where lines went.
 */
export function foldRows(rows: Row[], context = 3): Array<Row | FoldRow> {
  const body = rows.filter((r) => r.kind !== "hunk");
  const out: Array<Row | FoldRow> = [];
  let i = 0;
  while (i < body.length) {
    if (body[i].kind !== "ctx") {
      out.push(body[i++]);
      continue;
    }
    let j = i;
    while (j < body.length && body[j].kind === "ctx") j++;
    const run = body.slice(i, j);
    const keepHead = i === 0 ? 0 : context;
    const keepTail = j === body.length ? 0 : context;
    if (run.length - keepHead - keepTail > context) {
      out.push(...run.slice(0, keepHead));
      out.push({ kind: "fold", rows: run.slice(keepHead, run.length - keepTail) });
      out.push(...run.slice(run.length - keepTail));
    } else {
      out.push(...run);
    }
    i = j;
  }
  return out;
}
