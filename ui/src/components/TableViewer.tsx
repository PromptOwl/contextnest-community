import { useMemo, useState } from "react";
import { ArrowDown, ArrowUp, ArrowUpDown, ListFilter, Play, Search, Table2, X } from "lucide-react";
import { Input } from "./ui/input";
import { Button } from "./ui/button";
import { Badge } from "./ui/badge";
import { Segmented } from "./ui/segmented";
import { cn } from "@/lib/utils";
import * as api from "../lib/api";
import { parseTableBody } from "../lib/csv-table";
import type { CsvTableEdit } from "../lib/csv-table";
import { readDocPagePrefs, writeDocPagePrefs } from "../lib/doc-page";
import type { DocPagePrefs } from "../lib/doc-page";
import {
  NO_FILTER,
  columnTypes,
  isFiltering,
  nextSort,
  tableViewOrder,
} from "../lib/table-view";
import type { ColumnFilter, ColumnType, SortState, TableFilter } from "../lib/table-view";

/**
 * Table documents (PO-1755). One grid for reading and editing, one Table | CSV
 * switch, and sort and filter as view state: they pick which source rows show
 * and in which order, and never change the CSV.
 *
 *   - TableViewer: the read view (switch, query box, grid or raw CSV).
 *   - TableView: the grid with its search, column filters and sort.
 *   - TableGrid: the grid alone; editable when given `onEdit`.
 */

type TableViewChoice = DocPagePrefs["tableView"];

// Storage can be missing (server render) or blocked; the choice then lasts the visit.
const prefsStore = () =>
  typeof localStorage === "undefined"
    ? { getItem: () => null, setItem: () => {} }
    : localStorage;

/** The reader's Table | CSV choice, kept per browser with the other document-page preferences. */
export function useTableViewChoice(): [TableViewChoice, (v: TableViewChoice) => void] {
  const [view, setView] = useState<TableViewChoice>(() => readDocPagePrefs(prefsStore()).tableView);
  const choose = (v: TableViewChoice) => {
    setView(v);
    writeDocPagePrefs(prefsStore(), { tableView: v });
  };
  return [view, choose];
}

export function TableViewSwitch({
  value,
  onChange,
}: {
  value: TableViewChoice;
  onChange: (v: TableViewChoice) => void;
}) {
  return (
    <Segmented
      label="Show the table as"
      testId="table-view-switch"
      value={value}
      onChange={onChange}
      options={[
        { value: "table", label: "Table", title: "The rows as a grid", testId: "table-view-table" },
        { value: "csv", label: "CSV", title: "The raw CSV", testId: "table-view-csv" },
      ]}
    />
  );
}

export function TableViewer({
  nestId,
  nodeId,
  csv,
}: {
  nestId: string;
  nodeId: string;
  csv: string;
}) {
  const [view, setView] = useTableViewChoice();
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<{
    columns: string[];
    rows: string[][];
    matched: number;
    returned: number;
    total: number;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

  const parsed = useMemo(() => {
    const t = parseTableBody(csv);
    return { ...t, rows: t.rows.map((r) => r.map((c) => c.trim())) };
  }, [csv]);

  const runLookup = async () => {
    setRunning(true);
    setError(null);
    try {
      setResult(await api.tableQuery(nestId, nodeId, query));
    } catch (err) {
      setResult(null);
      setError(err instanceof Error ? err.message : "Query failed");
    } finally {
      setRunning(false);
    }
  };

  // A query result keeps its columns' types: map each result column back to its header.
  const header = result
    ? result.columns.map((c) => parsed.header[parsed.columns.indexOf(c)] ?? c)
    : parsed.header;
  const rows = result ? result.rows : parsed.rows;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <TableViewSwitch value={view} onChange={setView} />
        {/* Directive-annotated headers surface as chips so column semantics
            are visible without opening the editor. */}
        {parsed.header
          .filter((h) => h.includes(":"))
          .map((h) => (
            <Badge key={h} variant="outline" className="text-[10px] font-mono font-normal">
              {h.trim()}
            </Badge>
          ))}
      </div>
      {view === "csv" ? (
        <pre
          className="max-h-[70vh] overflow-auto rounded-lg border bg-muted/30 p-4 font-mono text-xs leading-relaxed [contain:inline-size]"
          data-testid="table-csv-source"
        >
          {csv}
        </pre>
      ) : (
        <>
          {/* The query box — same grammar agents use via table-query / MCP. */}
          <div className="flex items-center gap-2">
            <Table2 className="h-4 w-4 text-muted-foreground shrink-0" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void runLookup()}
              placeholder='Query: where region = "EU" and price > 100 select sku, price limit 5'
              className="h-8 min-w-0 flex-1 text-xs font-mono"
              data-testid="table-query-input"
            />
            <Button size="sm" variant="outline" className="h-8" disabled={running} onClick={() => void runLookup()}>
              <Play className="h-3.5 w-3.5 mr-1" /> Query
            </Button>
          </div>
          {error && (
            <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
              {error}
            </div>
          )}
          {result && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground" data-testid="table-query-result">
              Query returned {result.returned.toLocaleString()} of {result.matched.toLocaleString()} matching
              rows ({result.total.toLocaleString()} total).
              <Button
                size="sm"
                variant="ghost"
                className="h-7 text-xs"
                onClick={() => {
                  setResult(null);
                  setError(null);
                }}
              >
                Show all
              </Button>
            </div>
          )}
          {/* Keyed on the columns: a query result with other columns starts a fresh sort and filter. */}
          <TableView key={header.join("\u0000")} header={header} rows={rows} />
        </>
      )}
    </div>
  );
}

const GRID_ROW_LIMIT = 500;

/**
 * The grid with its view controls: a search box, column filters and header
 * sort. Everything here is view state. With `onEdit` the cells edit in place
 * and each edit goes to the row's source index.
 */
export function TableView({
  header,
  rows,
  onEdit,
}: {
  /** Raw header cells, directives kept (`price:number`). */
  header: string[];
  rows: string[][];
  onEdit?: (edit: CsvTableEdit) => void;
}) {
  const [sort, setSort] = useState<SortState>(null);
  const [filter, setFilter] = useState<TableFilter>(NO_FILTER);
  const [showFilters, setShowFilters] = useState(false);
  const types = useMemo(() => columnTypes(header), [header]);
  const order = useMemo(() => tableViewOrder(rows, types, sort, filter), [rows, types, sort, filter]);
  const filtering = isFiltering(filter);
  const columns = onEdit ? header : header.map((h) => h.split(":")[0].trim());

  const setColumnFilter = (col: number, f: ColumnFilter) =>
    setFilter((prev) => ({ ...prev, columns: { ...prev.columns, [col]: f } }));

  return (
    <div className="space-y-2" data-testid="table-view">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1 basis-40 sm:max-w-xs">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={filter.search}
            onChange={(e) => setFilter((prev) => ({ ...prev, search: e.target.value }))}
            placeholder="Search rows"
            aria-label="Search rows"
            className="h-8 pl-8 text-xs"
            data-testid="table-search"
          />
        </div>
        <Button
          type="button"
          size="sm"
          variant={showFilters ? "secondary" : "ghost"}
          className="h-8 text-xs"
          aria-pressed={showFilters}
          onClick={() => setShowFilters((s) => !s)}
          data-testid="table-filters-toggle"
        >
          <ListFilter className="h-3.5 w-3.5 mr-1.5" />
          Column filters
        </Button>
        {(sort || filtering) && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-8 text-xs text-muted-foreground"
            onClick={() => {
              setSort(null);
              setFilter(NO_FILTER);
            }}
            data-testid="table-view-clear"
          >
            <X className="h-3.5 w-3.5 mr-1" />
            Clear
          </Button>
        )}
        <span className="ml-auto text-xs text-muted-foreground tabular-nums" data-testid="table-row-count">
          {filtering
            ? `${order.length.toLocaleString()} of ${rows.length.toLocaleString()} rows`
            : `${rows.length.toLocaleString()} row${rows.length === 1 ? "" : "s"}`}
        </span>
      </div>
      <TableGrid
        columns={columns}
        rows={rows}
        order={order}
        types={types}
        sort={sort}
        onSort={(col) => setSort((s) => nextSort(s, col))}
        filter={showFilters ? filter : undefined}
        onColumnFilter={setColumnFilter}
        onEdit={onEdit}
      />
    </div>
  );
}

/**
 * The grid itself: the read view, the editor and the version compare all draw
 * it. `order` lists the source rows to show; every row keeps its source index,
 * so `rowClassName` and `onEdit` always name the source row. With `onEdit`,
 * cells edit in place (committed on blur or Enter) and rows and columns can be
 * removed from their ×.
 */
export function TableGrid({
  columns,
  rows,
  order,
  limit = GRID_ROW_LIMIT,
  rowClassName,
  types,
  sort,
  onSort,
  filter,
  onColumnFilter,
  onEdit,
}: {
  columns: string[];
  rows: string[][];
  order?: number[];
  limit?: number;
  /** Extra classes per source row — used by the version diff to tint changed rows. */
  rowClassName?: (index: number) => string;
  types?: ColumnType[];
  sort?: SortState;
  onSort?: (col: number) => void;
  /** Shows the column filter row. */
  filter?: TableFilter;
  onColumnFilter?: (col: number, f: ColumnFilter) => void;
  onEdit?: (edit: CsvTableEdit) => void;
}) {
  const all = order ?? rows.map((_, i) => i);
  const shown = all.slice(0, limit);
  // In the editor the last source row stays on screen, so a row just added can be filled in.
  const last = rows.length - 1;
  if (onEdit && all.length > limit && all.includes(last) && !shown.includes(last)) shown.push(last);
  const hidden = all.length - shown.length;

  const cellInput = (row: number, col: number, text: string, isHeader = false) => (
    <input
      // Keyed on the text so an edit made in the CSV source re-seeds the cell.
      key={`${row}:${col}:${text}`}
      defaultValue={text}
      aria-label={isHeader ? `Column ${col + 1} header` : `Row ${row + 1}, column ${col + 1}`}
      onBlur={(e) => {
        if (e.target.value !== text) onEdit?.({ op: "set-cell", row, col, value: e.target.value });
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
      }}
      className={cn(
        "w-full min-w-24 rounded-sm bg-transparent px-2 py-1 font-mono focus:outline-none focus:ring-1 focus:ring-ring",
        isHeader && "font-semibold",
      )}
    />
  );

  const sortButton = (col: number, name: string) => {
    const dir = sort?.col === col ? sort.dir : null;
    const Icon = dir === "asc" ? ArrowUp : dir === "desc" ? ArrowDown : ArrowUpDown;
    const next = dir === "asc" ? "descending" : dir === "desc" ? "source order" : "ascending";
    return (
      <button
        type="button"
        onClick={() => onSort?.(col)}
        title={`Sort ${name || `column ${col + 1}`}: ${next}`}
        className={cn(
          "inline-flex shrink-0 items-center gap-1 rounded-sm text-left hover:text-foreground",
          dir ? "text-foreground" : "text-muted-foreground",
        )}
        data-testid={`table-sort-${col}`}
      >
        {!onEdit && <span className="font-semibold">{name}</span>}
        <Icon className={cn("h-3 w-3", !dir && "opacity-40 dark:opacity-60")} />
      </button>
    );
  };

  const filterCell = (col: number) => {
    const f = filter?.columns[col] ?? {};
    const set = (patch: ColumnFilter) => onColumnFilter?.(col, { ...f, ...patch });
    const box =
      "h-7 w-full min-w-0 rounded-sm border border-input bg-background px-2 text-xs font-normal placeholder:text-muted-foreground focus:outline-none focus:ring-1 focus:ring-ring";
    const name = columns[col]?.split(":")[0].trim() || `column ${col + 1}`;
    return types?.[col] === "number" ? (
      <div className="flex min-w-28 gap-1">
        <input
          value={f.min ?? ""}
          onChange={(e) => set({ min: e.target.value })}
          placeholder="Min"
          inputMode="decimal"
          aria-label={`${name} minimum`}
          className={box}
          data-testid={`table-filter-min-${col}`}
        />
        <input
          value={f.max ?? ""}
          onChange={(e) => set({ max: e.target.value })}
          placeholder="Max"
          inputMode="decimal"
          aria-label={`${name} maximum`}
          className={box}
          data-testid={`table-filter-max-${col}`}
        />
      </div>
    ) : (
      <input
        value={f.text ?? ""}
        onChange={(e) => set({ text: e.target.value })}
        placeholder="Contains"
        aria-label={`${name} contains`}
        className={cn(box, "min-w-24")}
        data-testid={`table-filter-${col}`}
      />
    );
  };

  return (
    // inline-size containment: a wide table scrolls inside its box instead of
    // widening the page (the document column sizes to its content on phones).
    <div
      className="overflow-x-auto rounded-lg border [contain:inline-size]"
      data-testid={onEdit ? "table-grid-editor" : "table-grid"}
    >
      <table className="w-full text-xs">
        <thead>
          <tr className="bg-muted/50 text-left text-muted-foreground">
            {columns.map((h, j) => (
              <th
                key={j}
                aria-sort={sort?.col === j ? (sort.dir === "asc" ? "ascending" : "descending") : undefined}
                className={cn("align-middle", onEdit ? "p-1" : "px-3 py-2 font-semibold whitespace-nowrap")}
              >
                {onEdit ? (
                  <div className="flex items-center gap-0.5">
                    {cellInput(-1, j, h, true)}
                    {onSort && sortButton(j, h.split(":")[0].trim())}
                    <button
                      type="button"
                      title="Delete column"
                      onClick={() => onEdit({ op: "delete-column", col: j })}
                      className="shrink-0 rounded p-0.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                      data-testid={`table-grid-delete-column-${j}`}
                    >
                      <X className="h-3 w-3" />
                    </button>
                  </div>
                ) : onSort ? (
                  sortButton(j, h)
                ) : (
                  h
                )}
              </th>
            ))}
            {onEdit && <th className="w-6" />}
          </tr>
          {filter && (
            <tr className="border-t bg-muted/30" data-testid="table-filter-row">
              {columns.map((_, j) => (
                <th key={j} className="p-1 font-normal">
                  {filterCell(j)}
                </th>
              ))}
              {onEdit && <th className="w-6" />}
            </tr>
          )}
        </thead>
        <tbody>
          {shown.map((i) => (
            <tr
              key={i}
              data-source-row={i}
              className={cn("border-t align-top", !onEdit && "hover:bg-muted/30", rowClassName?.(i))}
            >
              {columns.map((_, j) =>
                onEdit ? (
                  <td key={j} className="p-1">
                    {cellInput(i, j, rows[i][j] ?? "")}
                  </td>
                ) : (
                  <td key={j} className="px-3 py-1.5 whitespace-pre font-mono">
                    {rows[i][j] ?? ""}
                  </td>
                ),
              )}
              {onEdit && (
                <td className="w-6 p-1">
                  <button
                    type="button"
                    title="Delete row"
                    onClick={() => onEdit({ op: "delete-row", row: i })}
                    className="rounded p-0.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                    data-testid={`table-grid-delete-row-${i}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </td>
              )}
            </tr>
          ))}
          {shown.length === 0 && rows.length > 0 && (
            <tr className="border-t">
              <td colSpan={columns.length + (onEdit ? 1 : 0)} className="px-3 py-6 text-center text-muted-foreground">
                No rows match.
              </td>
            </tr>
          )}
        </tbody>
      </table>
      {hidden > 0 && (
        <p className="px-3 py-2 text-[11px] text-muted-foreground border-t">
          Showing {shown.length.toLocaleString()} of {all.length.toLocaleString()} rows. Search or filter to find
          the others.
        </p>
      )}
    </div>
  );
}
