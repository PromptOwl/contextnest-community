/**
 * Sort and filter for a table document's Table view (PO-1755). View state
 * only: `tableViewOrder` returns which source rows to show, in which order, and
 * never touches the CSV. A grid renders `rows[i]` for each `i` it returns and
 * writes an edit back to source row `i`, so an edit in a sorted or filtered
 * grid lands on the right row.
 */
import { isNumericLike } from "./csv-table";

export type ColumnType = "text" | "number" | "date";

/** Column types from the header's directives (`price:number`, `due:date`). */
export function columnTypes(header: string[]): ColumnType[] {
  return header.map((h) => {
    const directives = h.split(":").slice(1).map((d) => d.trim().toLowerCase());
    if (directives.includes("number")) return "number";
    if (directives.includes("date")) return "date";
    return "text";
  });
}

export type SortState = { col: number; dir: "asc" | "desc" } | null;

/** A header click: ascending, then descending, then off. Another column starts at ascending. */
export function nextSort(sort: SortState, col: number): SortState {
  if (!sort || sort.col !== col) return { col, dir: "asc" };
  return sort.dir === "asc" ? { col, dir: "desc" } : null;
}

/** A column's filter: `text` is a contains match; `min` / `max` apply to number columns. */
export interface ColumnFilter {
  text?: string;
  min?: string;
  max?: string;
}

export interface TableFilter {
  /** Matches a row when any cell contains it. */
  search: string;
  columns: Record<number, ColumnFilter>;
}

export const NO_FILTER: TableFilter = { search: "", columns: {} };

export function isFiltering(f: TableFilter): boolean {
  return (
    f.search.trim() !== "" ||
    Object.values(f.columns).some((c) => !!(c.text?.trim() || c.min?.trim() || c.max?.trim()))
  );
}

/** `$1,200` → 1200, `12.5%` → 12.5; null when the cell is not a number. */
function toNumber(cell: string): number | null {
  if (!isNumericLike(cell)) return null;
  const n = Number(cell.trim().replace(/[$€£,%]/g, ""));
  return Number.isFinite(n) ? n : null;
}

// ISO dates and date-times only: the same shape as the server's :date check
// (ISO_DATE_RE in src/tables/row-ops.ts). Date.parse alone takes "12" as a date.
const ISO_DATE = /^\d{4}-\d{2}-\d{2}([T ][0-9:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;

function toDate(cell: string): number | null {
  const v = cell.trim();
  if (!ISO_DATE.test(v)) return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : t;
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/**
 * Sort key of one cell: a rank, then a value. Rank 0 is a value of the
 * column's type, rank 1 a value that is not (`n/a` in a number column), rank 2
 * a blank. Ranks keep their place in both directions: blanks are always last.
 */
function sortKey(cell: string, type: ColumnType): [number, number | string] {
  const v = cell.trim();
  if (!v) return [2, ""];
  if (type === "text") return [0, v];
  const parsed = type === "number" ? toNumber(v) : toDate(v);
  return parsed === null ? [1, v] : [0, parsed];
}

function compareValues(a: number | string, b: number | string): number {
  return typeof a === "number" && typeof b === "number" ? a - b : collator.compare(String(a), String(b));
}

function rowMatches(row: string[], types: ColumnType[], filter: TableFilter, search: string): boolean {
  // A row of blank cells is one just added in the grid: it stays on screen to be filled in.
  if (row.every((c) => c.trim() === "")) return true;
  if (search && !row.some((c) => c.toLowerCase().includes(search))) return false;
  for (const [key, f] of Object.entries(filter.columns)) {
    const col = Number(key);
    const cell = (row[col] ?? "").trim();
    const text = f.text?.trim().toLowerCase();
    if (text && !cell.toLowerCase().includes(text)) return false;
    if (types[col] !== "number") continue;
    const min = f.min?.trim() ? toNumber(f.min) : null;
    const max = f.max?.trim() ? toNumber(f.max) : null;
    if (min === null && max === null) continue;
    const n = toNumber(cell);
    if (n === null || (min !== null && n < min) || (max !== null && n > max)) return false;
  }
  return true;
}

/** The source rows to show, filtered then sorted, as indexes into `rows`. Stable: ties keep source order. */
export function tableViewOrder(
  rows: string[][],
  types: ColumnType[],
  sort: SortState,
  filter: TableFilter,
): number[] {
  const search = filter.search.trim().toLowerCase();
  const shown = rows.map((_, i) => i).filter((i) => rowMatches(rows[i], types, filter, search));
  if (!sort) return shown;
  const type = types[sort.col] ?? "text";
  const keys = new Map(shown.map((i) => [i, sortKey(rows[i][sort.col] ?? "", type)]));
  const sign = sort.dir === "asc" ? 1 : -1;
  return shown.sort((a, b) => {
    const [ra, va] = keys.get(a)!;
    const [rb, vb] = keys.get(b)!;
    if (ra !== rb) return ra - rb;
    return sign * compareValues(va, vb) || a - b;
  });
}
