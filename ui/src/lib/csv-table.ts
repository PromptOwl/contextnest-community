/**
 * csv-table — deterministic CSV/TSV → GitHub-flavored-markdown table.
 *
 * Pure functions, no DOM, no AI. Used by the markdown editor's paste
 * interceptor and the "Insert table from CSV" toolbar action. The output is
 * a plain GFM pipe table, so nothing new is stored — tiptap-markdown parses
 * it into the existing table nodes and `Table.ts` serializes it back.
 *
 * Parsing follows RFC 4180-ish rules:
 *   - fields may be wrapped in double quotes
 *   - `""` inside a quoted field is a literal quote
 *   - delimiters and newlines inside a quoted field are literal
 *   - both `\n` and `\r\n` row endings; a UTF-8 BOM is ignored
 *   - a stray quote inside an unquoted field is literal (lenient)
 */

export type Delimiter = "," | "\t" | ";";

/** Data-row count above which callers should confirm before inserting. */
export const LARGE_TABLE_ROW_THRESHOLD = 500;

/**
 * Split delimited text into rows of raw cell strings.
 * Rows that are entirely empty (blank lines, trailing newline) are dropped.
 * `keepBlankCellRows` keeps a row of empty cells (`,,`) — a row just added
 * in the grid editor that the author has not filled yet.
 */
export function parseDelimited(
  text: string,
  delimiter: Delimiter,
  keepBlankCellRows = false,
): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  // Skip a UTF-8 BOM (common in Excel CSV exports).
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;

  const endField = () => {
    row.push(field);
    field = "";
  };
  const endRow = () => {
    endField();
    rows.push(row);
    row = [];
  };

  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      field += ch;
      i++;
      continue;
    }
    if (ch === '"' && (field === "" || (delimiter !== "\t" && field.trim() === ""))) {
      // Opening quote counts at the start of a field, including after leading
      // whitespace in comma/semicolon CSV (e.g. `Blue, "Big, quiet", 2`, po-2051).
      // A quote in the middle of an unquoted field is still treated literally.
      field = "";
      inQuotes = true;
      i++;
      continue;
    }
    if (ch === delimiter) {
      endField();
      i++;
      continue;
    }
    if (ch === "\r") {
      if (text[i + 1] === "\n") i++;
      endRow();
      i++;
      continue;
    }
    if (ch === "\n") {
      endRow();
      i++;
      continue;
    }
    field += ch;
    i++;
  }
  if (field !== "" || row.length > 0) endRow();

  return rows.filter(
    (r) => r.some((c) => c.trim() !== "") || (keepBlankCellRows && r.length > 1),
  );
}

function consistentColumns(rows: string[][]): boolean {
  return rows.length > 0 && rows.every((r) => r.length === rows[0].length);
}

/**
 * Pick the delimiter that yields a coherent grid: every row parses to the
 * same column count, with at least 2 columns. Tab is checked first because
 * spreadsheet clipboards are TSV and cell values often contain commas;
 * then comma, then semicolon (common in European locales).
 */
export function detectDelimiter(text: string): Delimiter | null {
  const candidates: Delimiter[] = ["\t", ",", ";"];
  for (const d of candidates) {
    if (!text.includes(d)) continue;
    const rows = parseDelimited(text, d);
    if (rows.length >= 1 && rows[0].length >= 2 && consistentColumns(rows)) {
      return d;
    }
  }
  return null;
}

// Plain numbers plus the common spreadsheet dressings: sign, thousands
// separators, decimals, currency, percent. "Revenue" fails; "1,204.50" passes.
const NUMERIC_LIKE = /^[+-]?[$€£]?\d[\d,]*(\.\d+)?%?$/;

export function isNumericLike(cell: string): boolean {
  return NUMERIC_LIKE.test(cell.trim());
}

/** One column's worth of data that contradicts its declared header type. */
export interface TableTypeIssue {
  /** Column name, directives stripped. */
  column: string;
  kind: "duplicate-key" | "not-a-number" | "not-a-date";
  /** First offending value, for the message. */
  value: string;
  /** 1-based data row the first offender sits on (the header is row 0). */
  row: number;
  /** How many cells in this column hit this issue. */
  count: number;
}

/**
 * Check data rows against the `:key` / `:number` / `:date` directives their
 * header declares — the constraints table-query relies on. Advisory, not a
 * gate: a table is a human-maintained fact store, and an import with one bad
 * cell is still worth saving. Blank cells are "not filled in", never invalid.
 *
 * `rows` is header-first and already stripped of `#` comment lines, matching
 * what the server's parseTable reads.
 */
export function typedColumnIssues(rows: string[][]): TableTypeIssue[] {
  const header = rows[0] ?? [];
  const issues: TableTypeIssue[] = [];

  header.forEach((raw, col) => {
    const parts = raw.split(":").map((p) => p.trim());
    const name = parts[0];
    const directives = new Set(parts.slice(1).map((d) => d.toLowerCase()));
    const isKey = directives.has("key");
    const wrongType = directives.has("number")
      ? (cell: string) => !isNumericLike(cell)
      : directives.has("date")
        ? (cell: string) => Number.isNaN(Date.parse(cell))
        : null;
    if (!isKey && !wrongType) return;

    const seen = new Set<string>();
    let duplicate: TableTypeIssue | null = null;
    let mistyped: TableTypeIssue | null = null;

    for (let i = 1; i < rows.length; i++) {
      const cell = (rows[i][col] ?? "").trim();
      if (!cell) continue;
      if (isKey) {
        const k = cell.toLowerCase();
        if (seen.has(k)) {
          if (duplicate) duplicate.count += 1;
          else
            duplicate = {
              column: name,
              kind: "duplicate-key",
              value: cell,
              row: i,
              count: 1,
            };
        } else {
          seen.add(k);
        }
      }
      if (wrongType?.(cell)) {
        if (mistyped) mistyped.count += 1;
        else
          mistyped = {
            column: name,
            kind: directives.has("number") ? "not-a-number" : "not-a-date",
            value: cell,
            row: i,
            count: 1,
          };
      }
    }
    if (duplicate) issues.push(duplicate);
    if (mistyped) issues.push(mistyped);
  });

  return issues;
}

/** One-line, human-readable rendering of an issue. */
export function tableTypeIssueMessage(issue: TableTypeIssue): string {
  const more = issue.count > 1 ? ` (+${issue.count - 1} more)` : "";
  const where = `row ${issue.row}`;
  if (issue.kind === "duplicate-key") {
    return `"${issue.column}" is a :key column but "${issue.value}" repeats at ${where}${more}.`;
  }
  const expected = issue.kind === "not-a-number" ? "a number" : "a date";
  return `"${issue.column}" expects ${expected} but ${where} has "${issue.value}"${more}.`;
}

/**
 * Heuristic: does the first row look like a header?
 *
 * Header when the first row is fully populated with non-numeric text AND
 * either (a) some later cell is numeric-like — labels over data — or
 * (b) the data is all-text but the first row's labels are unique.
 * Deterministic; callers can override via `hasHeader`.
 */
export function detectHeaderRow(rows: string[][]): boolean {
  if (rows.length < 2) return false;
  const first = rows[0];
  if (first.length === 0) return false;
  if (first.some((c) => c.trim() === "")) return false;
  if (first.some(isNumericLike)) return false;
  const rest = rows.slice(1);
  if (rest.some((r) => r.some(isNumericLike))) return true;
  const labels = new Set(first.map((c) => c.trim().toLowerCase()));
  return labels.size === first.length;
}

/**
 * Make a cell safe inside a GFM pipe table: escape backslashes then pipes
 * (same order as the editor's table serializer), and collapse in-cell
 * newlines to `<br>` — GFM cells cannot contain raw line breaks.
 */
function escapeCell(cell: string): string {
  return cell
    .trim()
    .replace(/\\/g, "\\\\")
    .replace(/\|/g, "\\|")
    .replace(/\r\n|\r|\n/g, "<br>");
}

/**
 * Rows → GFM markdown table string (no trailing newline).
 *
 * GFM requires a header row: when `hasHeader` is false (or the heuristic
 * says the first row is data), synthetic `Column N` headers are generated
 * and every input row becomes a data row. Ragged rows are padded with empty
 * cells to the widest row.
 */
export function rowsToMarkdownTable(
  rows: string[][],
  opts: { hasHeader?: boolean } = {},
): string {
  if (rows.length === 0) return "";
  // reduce, not Math.max(...spread): spreading one argument per row can
  // overflow the call stack on very large inputs (the row-count confirm is
  // a warning, not a cap).
  const width = rows.reduce((max, r) => Math.max(max, r.length), 0);
  if (width === 0) return "";
  const grid = rows.map((r) => {
    const cells = r.map(escapeCell);
    while (cells.length < width) cells.push("");
    return cells;
  });
  const hasHeader = opts.hasHeader ?? detectHeaderRow(rows);
  const header = hasHeader
    ? grid[0]
    : Array.from({ length: width }, (_, i) => `Column ${i + 1}`);
  const body = hasHeader ? grid.slice(1) : grid;
  const line = (cells: string[]) => `| ${cells.join(" | ")} |`;
  const separator = `| ${Array.from({ length: width }, () => "---").join(" | ")} |`;
  return [line(header), separator, ...body.map(line)].join("\n");
}

/** RFC-4180 cell quoting: wrap when the cell carries a comma, quote, or newline. */
function csvEscapeCell(cell: string): string {
  return /[",\n\r]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell;
}

/**
 * Rows → canonical comma-CSV (no trailing newline). Used by the table-node
 * source editor to normalize TSV/semicolon grids (spreadsheet clipboards,
 * European exports) into the body format the server's table parser and
 * /table-query read.
 */
export function rowsToCsv(rows: string[][]): string {
  return rows.map((r) => r.map(csvEscapeCell).join(",")).join("\n");
}

/** One grid-editor change to a table-node CSV body. `row` is a data-row index; -1 is the header. */
export type CsvTableEdit =
  | { op: "set-cell"; row: number; col: number; value: string }
  | { op: "add-row" }
  | { op: "delete-row"; row: number }
  | { op: "add-column" }
  | { op: "delete-column"; col: number };

const isCommentRow = (r: string[]) => (r[0] ?? "").trimStart().startsWith("#");

/**
 * Apply a grid edit to a table-node CSV body and re-serialize it. `#` comment
 * lines stay where they are; only header + data rows take part in the edit.
 */
export function editCsvTable(csv: string, edit: CsvTableEdit): string {
  const rows = parseDelimited(csv, ",", true);
  const grid = rows.filter((r) => !isCommentRow(r)); // same arrays as `rows`
  if (!grid.length) {
    const header: string[] = [];
    rows.push(header);
    grid.push(header);
  }
  const width = grid.reduce((w, r) => Math.max(w, r.length), 0);
  const target = "row" in edit ? grid[edit.row + 1] : undefined;

  switch (edit.op) {
    case "set-cell":
      if (target) {
        while (target.length <= edit.col) target.push("");
        target[edit.col] = edit.value;
      }
      break;
    case "add-row":
      // ≥2 cells so the row survives a re-parse (a lone "" is a blank line).
      rows.push(Array(Math.max(width, 2)).fill(""));
      break;
    case "delete-row":
      if (target && edit.row >= 0) rows.splice(rows.indexOf(target), 1);
      break;
    case "add-column":
      grid.forEach((r, i) => {
        while (r.length < width) r.push("");
        r.push(i === 0 ? `column_${width + 1}` : "");
      });
      break;
    case "delete-column":
      grid.forEach((r) => r.splice(edit.col, 1));
      break;
  }
  // Comment lines were never quoted CSV — rejoin them raw.
  return rows.map((r) => (isCommentRow(r) ? r.join(",") : rowsToCsv([r]))).join("\n");
}

/** A table node's body, parsed: the raw header (directives kept, `price:number`),
 *  the column names, and the data rows. */
export interface TableBody {
  header: string[];
  columns: string[];
  rows: string[][];
}

/**
 * The one parser for a table node's body, shared by the read view, the editor
 * and the version compare. `#` comment lines and blank lines are dropped, the
 * same rows the server's table parser reads. Data-row indexes match
 * `editCsvTable`'s, so a grid row can be written back. `keepBlankCellRows`
 * keeps a row of empty cells: one just added in the grid editor.
 */
export function parseTableBody(body: string, keepBlankCellRows = false): TableBody {
  const grid = parseDelimited(body, ",", keepBlankCellRows).filter((r) => !isCommentRow(r));
  const header = grid[0] ?? [];
  return { header, columns: header.map((h) => h.split(":")[0].trim()), rows: grid.slice(1) };
}

export interface DetectedTable {
  delimiter: Delimiter;
  rows: string[][];
}

// A pasted "cell" longer than this reads as prose, not tabular data.
const MAX_DETECTED_CELL_LENGTH = 200;

/**
 * Conservative paste detection: is this plain text almost certainly a table?
 *
 * TSV (contains tabs): ≥2 rows, ≥2 columns, every row the same width —
 * tab-delimited multi-row text is a strong spreadsheet-clipboard signal.
 * CSV / semicolon-SV (no tabs): those delimiters appear constantly in
 * prose, so the bar is higher — ≥3 rows, ≥2 columns, consistent width, and
 * no cell long enough to read as a sentence. Comma is tried before
 * semicolon (mirroring detectDelimiter's order). Anything ambiguous returns
 * null so the paste falls through to the editor's default plain-text
 * handling.
 */
export function looksLikeDelimitedTable(text: string): DetectedTable | null {
  const trimmed = text.replace(/\s+$/, "");
  if (!trimmed || !trimmed.includes("\n")) return null;

  if (trimmed.includes("\t")) {
    const rows = parseDelimited(trimmed, "\t");
    if (rows.length >= 2 && rows[0].length >= 2 && consistentColumns(rows)) {
      return { delimiter: "\t", rows };
    }
    return null;
  }

  const proseyDelimiters: Delimiter[] = [",", ";"];
  for (const delimiter of proseyDelimiters) {
    if (!trimmed.includes(delimiter)) continue;
    const rows = parseDelimited(trimmed, delimiter);
    if (
      rows.length >= 3 &&
      rows[0].length >= 2 &&
      consistentColumns(rows) &&
      rows.every((r) => r.every((c) => c.length <= MAX_DETECTED_CELL_LENGTH))
    ) {
      return { delimiter, rows };
    }
  }
  return null;
}

/**
 * Single-ROW variant of the paste detection: is this one line (no newline)
 * a tab- or semicolon-delimited grid row? Copying a single row from a
 * spreadsheet yields exactly this (`A\tB\tC`, no trailing newline), which
 * `looksLikeDelimitedTable` deliberately rejects (it requires ≥2 rows) —
 * without this check the literal tabs would land inside one comma-cell.
 *
 * Tab: ≥2 cells is a strong spreadsheet signal. Semicolon: appears in
 * prose, so additionally no cell may read as a sentence (same length cap
 * as the multi-row heuristic). Comma lines are already canonical CSV and
 * are never matched.
 */
export function looksLikeDelimitedRow(text: string): DetectedTable | null {
  const trimmed = text.replace(/\s+$/, "");
  if (!trimmed || trimmed.includes("\n") || trimmed.includes("\r")) return null;

  if (trimmed.includes("\t")) {
    const rows = parseDelimited(trimmed, "\t");
    if (rows.length === 1 && rows[0].length >= 2) {
      return { delimiter: "\t", rows };
    }
    return null;
  }

  if (trimmed.includes(";") && !trimmed.includes(",")) {
    const rows = parseDelimited(trimmed, ";");
    if (
      rows.length === 1 &&
      rows[0].length >= 2 &&
      rows[0].every((c) => c.length <= MAX_DETECTED_CELL_LENGTH)
    ) {
      return { delimiter: ";", rows };
    }
  }
  return null;
}

/** Refuse to read absurdly large files into memory — a table this size
 *  would be unusable in the editor anyway. Shared by every "table from
 *  CSV/TSV file" upload button. */
export const MAX_CSV_FILE_BYTES = 10 * 1024 * 1024; // 10 MB

export type UploadedTableError = "too-large" | "unreadable" | "empty";

export type UploadedTableResult =
  | { ok: true; text: string; delimiter: Delimiter; rows: string[][] }
  | { ok: false; error: UploadedTableError };

/**
 * Shared upload pipeline for the CSV/TSV file buttons (markdown editor's
 * "Table from CSV / TSV" insert + the table-node source editor's replace):
 * size cap → read → delimiter resolution (a `.tsv` extension pins tab;
 * otherwise auto-detect, with comma as the harmless single-column
 * fallback) → parse → empty check. Callers map the error codes to toasts
 * via uploadedTableErrorMessage so the guard copy stays in one place.
 *
 * The `file` parameter is structural (name/size/text) rather than the DOM
 * `File` type, keeping this module DOM-free and the pipeline testable.
 */
export async function readUploadedTable(file: {
  name: string;
  size: number;
  text: () => Promise<string>;
}): Promise<UploadedTableResult> {
  if (file.size > MAX_CSV_FILE_BYTES) return { ok: false, error: "too-large" };
  let text: string;
  try {
    text = await file.text();
  } catch {
    return { ok: false, error: "unreadable" };
  }
  const delimiter = /\.tsv$/i.test(file.name)
    ? "\t"
    : (detectDelimiter(text) ?? ",");
  const rows = parseDelimited(text, delimiter);
  if (rows.length === 0) return { ok: false, error: "empty" };
  return { ok: true, text, delimiter, rows };
}

/** One toast string per UploadedTableError, shared by both upload buttons. */
export function uploadedTableErrorMessage(
  error: UploadedTableError,
  file: { size: number },
): string {
  switch (error) {
    case "too-large":
      return (
        `That file is ${(file.size / (1024 * 1024)).toFixed(1)} MB — ` +
        `the limit for table import is 10 MB.`
      );
    case "unreadable":
      return "Couldn't read that file.";
    case "empty":
      return "No table rows found in that file.";
  }
}

export interface ConvertedTable {
  markdown: string;
  /** Rows below the header (what actually renders as table body). */
  dataRows: number;
  hasHeader: boolean;
}

/**
 * One-call conversion for the file-upload path: detect (or accept) a
 * delimiter, parse, detect (or accept) a header row, emit markdown.
 * Returns null when no rows survive parsing.
 */
export function delimitedToMarkdownTable(
  text: string,
  opts: { delimiter?: Delimiter; hasHeader?: boolean } = {},
): ConvertedTable | null {
  // Single-column files have no delimiter to detect; comma is a harmless
  // fallback (no commas → one cell per line).
  const delimiter = opts.delimiter ?? detectDelimiter(text) ?? ",";
  const rows = parseDelimited(text, delimiter);
  if (rows.length === 0) return null;
  const hasHeader = opts.hasHeader ?? detectHeaderRow(rows);
  return {
    markdown: rowsToMarkdownTable(rows, { hasHeader }),
    dataRows: rows.length - (hasHeader ? 1 : 0),
    hasHeader,
  };
}

/** One side of a table-vs-table comparison, ready to render as a grid. */
export interface TableDiffSide {
  columns: string[];
  rows: string[][];
  /** Per row: true when the other version has no matching row. */
  changed: boolean[];
}


/**
 * Compare two CSV table bodies row-wise, so each version can render as a grid
 * with its added/removed rows marked. A table diffed as prose collapses into
 * one run-on paragraph — exactly what a reviewer cannot check.
 *
 * Matching is whole-row and multiset-aware (two identical rows on one side
 * need two on the other), which is all a fact store needs: the row is the unit
 * that gets added, dropped or corrected.
 */
export function tableDiffSides(
  past: string,
  current: string,
): { past: TableDiffSide; current: TableDiffSide } {
  const key = (row: string[]) => row.map((c) => c.trim()).join(" ");
  const side = (body: string) => {
    const { columns, rows } = parseTableBody(body);
    return { columns, rows };
  };
  const a = side(past);
  const b = side(current);

  const counts = (rows: string[][]) => {
    const m = new Map<string, number>();
    for (const r of rows) {
      const k = key(r);
      m.set(k, (m.get(k) ?? 0) + 1);
    }
    return m;
  };
  // Each match consumes one from the other side's tally, so duplicates pair
  // up one-for-one instead of every copy matching the same row.
  const mark = (rows: string[][], other: Map<string, number>) =>
    rows.map((r) => {
      const k = key(r);
      const left = other.get(k) ?? 0;
      if (left <= 0) return true;
      other.set(k, left - 1);
      return false;
    });

  return {
    past: { ...a, changed: mark(a.rows, counts(b.rows)) },
    current: { ...b, changed: mark(b.rows, counts(a.rows)) },
  };
}
