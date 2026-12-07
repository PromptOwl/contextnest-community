import { useMemo, useRef, useState } from "react";
import type { ChangeEvent, ClipboardEvent } from "react";
import { AlertTriangle, Plus, Upload } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  editCsvTable,
  looksLikeDelimitedRow,
  looksLikeDelimitedTable,
  parseTableBody,
  readUploadedTable,
  rowsToCsv,
  tableTypeIssueMessage,
  typedColumnIssues,
  uploadedTableErrorMessage,
} from "../lib/csv-table";
import type { CsvTableEdit } from "../lib/csv-table";
import { TableView, TableViewSwitch, useTableViewChoice } from "./TableViewer";

/**
 * Source editor for TABLE nodes — a monospace textarea over the node's
 * canonical body format (raw CSV: header row + data rows, optional
 * `:key/:number/:date` directives and `#` comment lines), with the CSV
 * affordances a fact store wants:
 *
 *   - "Replace from CSV / TSV" file upload. A table node's body IS the
 *     table, so the semantics are replace-content, not insert-into-doc.
 *     Comma files are kept byte-for-byte (preserves quoting, directives,
 *     comments); TSV/semicolon files are re-serialized to canonical CSV.
 *   - Paste of a tab/semicolon grid (spreadsheet clipboards) converts to
 *     CSV and replaces the body — pasting raw TSV into a CSV body would
 *     corrupt the store. Comma pastes are already canonical, so they paste
 *     normally at the caret (row-level editing stays possible).
 *
 * Table | CSV switch (PO-1755): Table, the default, is the editable grid with
 * sort and filter as view state; CSV is this source box. Never side by side.
 *
 * Both replace paths offer a one-click Undo via toast. No TipTap, no
 * markdown round-trip: the string in this textarea is byte-for-byte what
 * the server's table parser and /table-query will read.
 */

export interface TableSourceEditorProps {
  value: string;
  onChange: (next: string) => void;
  onBlur?: () => void;
  readOnly?: boolean;
}

export function TableSourceEditor({
  value,
  onChange,
  onBlur,
  readOnly = false,
}: TableSourceEditorProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  // Upload does a real amount of async waiting (rAF yields, file.text(),
  // parsing) before it overwrites the body with a value closed over at
  // click-time — lock the textarea for that window so concurrent typing
  // isn't silently discarded when the upload resolves.
  const [uploading, setUploading] = useState(false);
  const locked = readOnly || uploading;
  const [view, setView] = useTableViewChoice();

  // The grid's rows. Comment lines and header directives are stripped the
  // same way the read view strips them. Rows of empty cells are kept so a row
  // just added in the grid stays visible until it is filled in.
  const table = useMemo(() => {
    const t = parseTableBody(value, true);
    // A grid that renders bad data as if it were fine is what made the typed
    // header look enforced when nothing checked it.
    return { ...t, issues: typedColumnIssues([t.header, ...t.rows]) };
  }, [value]);

  const applyEdit = (edit: CsvTableEdit) => {
    if (locked) return;
    onChange(editCsvTable(value, edit));
  };

  const replaceWith = (next: string, summary: string) => {
    const prev = value;
    onChange(next);
    toast(
      summary,
      prev.trim()
        ? { action: { label: "Undo", onClick: () => onChange(prev) } }
        : undefined,
    );
  };

  const onFilePicked = async (e: ChangeEvent<HTMLInputElement>) => {
    if (locked) return; // defense independent of the button's disabled
    const file = e.target.files?.[0];
    e.target.value = ""; // allow re-picking the same file
    if (!file) return;
    setUploading(true);
    try {
      const toastId = toast.loading("Processing file…");
      // Let the loader actually paint before the (synchronous, possibly heavy)
      // read + parse blocks the main thread — two frames clears the commit+paint.
      // Table CSVs are plausibly the largest uploads in the app.
      await new Promise((r) =>
        requestAnimationFrame(() => requestAnimationFrame(() => r(null))),
      );
      // Size cap, read, delimiter resolution, parse — shared with the
      // markdown editor's table import (csv-table.readUploadedTable).
      const res = await readUploadedTable(file);
      if (!res.ok) {
        toast.error(uploadedTableErrorMessage(res.error, file), { id: toastId });
        return;
      }
      // Comma files are already the canonical body format — keep them
      // verbatim so quoting, `#` comments, and header directives survive.
      const next = res.delimiter === "," ? res.text : rowsToCsv(res.rows);
      // Toast counts DATA rows only: skip `#` comment lines (the server's
      // table parser ignores them) and the header row.
      const dataRows = Math.max(
        0,
        res.rows.filter((r) => !(r[0] ?? "").trimStart().startsWith("#")).length -
          1,
      );
      // replaceWith pops its own result toast; drop the loader first.
      toast.dismiss(toastId);
      replaceWith(
        next,
        `Table replaced from ${file.name} — ${dataRows.toLocaleString()} data row${dataRows === 1 ? "" : "s"}.`,
      );
    } finally {
      setUploading(false);
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (locked) return;
    const text = e.clipboardData.getData("text/plain");

    // Multi-row tab/semicolon grid → convert + replace the whole body (a
    // table node's body is one grid). Comma pastes are already canonical
    // CSV — default caret paste applies.
    const detected = looksLikeDelimitedTable(text);
    if (detected && detected.delimiter !== ",") {
      e.preventDefault();
      replaceWith(
        rowsToCsv(detected.rows),
        `Pasted grid converted to CSV — table body replaced (${detected.rows.length.toLocaleString()} rows).`,
      );
      return;
    }
    if (detected) return;

    // Single spreadsheet ROW (`A\tB\tC`, no newline — looksLikeDelimitedTable
    // requires ≥2 rows) → convert to one CSV line and INSERT at the caret:
    // one row is an edit within the grid, not a new grid, and letting the
    // default paste through would land literal tabs inside one comma-cell.
    const row = looksLikeDelimitedRow(text);
    if (!row) return;
    e.preventDefault();
    const el = e.currentTarget;
    const start = el.selectionStart ?? value.length;
    const end = el.selectionEnd ?? start;
    const inserted = rowsToCsv(row.rows);
    onChange(value.slice(0, start) + inserted + value.slice(end));
    // Restore the caret after React re-renders the controlled value.
    const caret = start + inserted.length;
    requestAnimationFrame(() => el.setSelectionRange(caret, caret));
  };

  return (
    <div data-testid="table-source-editor" className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <TableViewSwitch value={view} onChange={setView} />
        {view === "csv" && (
          <p className="text-xs text-muted-foreground min-w-0 flex-1">
            Header first; directives welcome (<code>sku:key, price:number</code>). Pasting a
            spreadsheet/TSV grid converts it to CSV.
          </p>
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="ml-auto h-7 shrink-0"
          disabled={locked}
          onClick={() => fileRef.current?.click()}
          data-testid="table-source-upload"
        >
          <Upload className="h-3.5 w-3.5 mr-1.5" />
          Replace from CSV / TSV
        </Button>
        <input
          ref={fileRef}
          type="file"
          accept=".csv,.tsv,text/csv,text/tab-separated-values"
          className="hidden"
          onChange={onFilePicked}
        />
      </div>
      {table.issues.length > 0 && (
        <div
          className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200"
          data-testid="table-source-issues"
        >
          <div className="flex items-start gap-2">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <div className="min-w-0">
              <b>
                {table.issues.length} column
                {table.issues.length === 1 ? "" : "s"} disagree with the header
              </b>{" "}
              — table-query trusts these types.
              <ul className="mt-1 list-disc space-y-0.5 pl-4">
                {table.issues.slice(0, 5).map((issue, i) => (
                  <li key={`${issue.column}-${issue.kind}-${i}`}>{tableTypeIssueMessage(issue)}</li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      )}
      {view === "csv" ? (
        <textarea
          value={value}
          onChange={(e) => {
            if (locked) return;
            onChange(e.target.value);
          }}
          onBlur={onBlur}
          onPaste={onPaste}
          readOnly={locked}
          spellCheck={false}
          placeholder={"sku:key, price:number, region\nOWL-100, 149, EU"}
          className="w-full min-h-[360px] border rounded-lg bg-background shadow-sm p-4 font-mono text-sm leading-relaxed resize-y focus:outline-none focus:ring-2 focus:ring-ring"
          data-testid="table-source-textarea"
        />
      ) : table.header.length > 0 ? (
        // Keyed on the column count: sort and filters name columns by position,
        // so adding or deleting a column starts them fresh.
        <TableView
          key={table.header.length}
          header={table.header}
          rows={table.rows}
          onEdit={locked ? undefined : applyEdit}
        />
      ) : (
        <p className="rounded-lg border border-dashed px-4 py-6 text-center text-xs text-muted-foreground">
          No columns yet. Add one, or paste a spreadsheet in the CSV view.
        </p>
      )}
      {view === "table" && !locked && (
        <div className="flex gap-2">
          {table.header.length > 0 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7"
              onClick={() => applyEdit({ op: "add-row" })}
              data-testid="table-grid-add-row"
            >
              <Plus className="h-3.5 w-3.5 mr-1.5" />
              Add row
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7"
            onClick={() => applyEdit({ op: "add-column" })}
            data-testid="table-grid-add-column"
          >
            <Plus className="h-3.5 w-3.5 mr-1.5" />
            Add column
          </Button>
        </div>
      )}
    </div>
  );
}
