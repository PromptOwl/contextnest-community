/**
 * DiffViewer — renders a unified patch GitHub-style: per-line old/new line
 * numbers, a +/- sign gutter, and clear add/delete row backgrounds.
 *
 * Patch parsing (hunk headers, line numbering) lives in
 * diff-rows.ts so it stays unit-testable without a DOM.
 */
import { useState } from "react";
import { cn } from "@/lib/utils";
import { foldRows, toRows, type Row } from "./diff-rows";
import { MAX_CHANGED_LINES } from "./diff-util";

interface DiffViewerProps {
  /** The patch, or null when unifiedDiff() found too many changed lines to
   *  compare: the viewer then says so instead of drawing a diff. */
  patch: string | null;
  /** Where the too-large state sends the reader for the whole document. */
  onOpenFull?: () => void;
  className?: string;
  /** Fold unchanged runs, keeping this many lines of context around each
   *  change (PO-1678). Off by default: the history panel and the editor's
   *  unsaved-changes preview show every line. */
  fold?: number;
}

const ROW_BG: Record<Row["kind"], string> = {
  add: "bg-green-100 dark:bg-green-950/50",
  del: "bg-red-100 dark:bg-red-950/50",
  ctx: "",
  hunk: "bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300",
};

const SIGN: Record<Row["kind"], string> = {
  add: "+",
  del: "-",
  ctx: " ",
  hunk: "",
};

const GUTTER_CELL =
  "select-none w-10 shrink-0 px-1 text-right tabular-nums text-[10px] text-muted-foreground/70 border-r border-border/60";

export function DiffViewer({ patch, className, fold, onOpenFull }: DiffViewerProps) {
  const parsed = toRows(patch ?? "");
  // Folds the reader opened, by their position in the folded list, for this
  // patch only: a refetch that changes the text starts folded again, so an
  // index never opens a different run.
  const [openedFor, setOpenedFor] = useState<{ patch: string | null | undefined; opened: Set<number> }>(() => ({ patch, opened: new Set() }));
  const opened = openedFor.patch === patch ? openedFor.opened : new Set<number>();
  const open = (index: number) => setOpenedFor({ patch, opened: new Set(opened).add(index) });
  const rows: Row[] = [];
  const folds = new Map<number, { index: number; count: number }>();
  if (fold == null) rows.push(...parsed);
  else {
    foldRows(parsed, fold).forEach((r, index) => {
      if (r.kind !== "fold") rows.push(r);
      else if (opened.has(index)) rows.push(...r.rows);
      else {
        folds.set(rows.length, { index, count: r.rows.length });
        rows.push({ kind: "ctx", oldNo: null, newNo: null, text: "" });
      }
    });
  }

  if (patch == null) {
    return (
      <div className={cn("rounded-md border bg-background px-4 py-3 text-sm", className)} data-testid="diff-too-large">
        <p className="text-muted-foreground">
          This version has too many lines changed to compare them one by one (more than{" "}
          {MAX_CHANGED_LINES.toLocaleString("en-US")} added and removed). Read the full document instead.
        </p>
        {onOpenFull && (
          <button
            type="button"
            onClick={onOpenFull}
            className="mt-2 text-sm font-medium text-primary underline-offset-4 hover:underline"
            data-testid="diff-open-full"
          >
            Open the full document
          </button>
        )}
      </div>
    );
  }

  return (
    <div
      className={cn(
        // Lines wrap instead of scrolling sideways: a horizontally scrolled row
        // paints its add/delete background only as far as the visible box, so
        // long lines showed a stripe that stopped mid-row.
        "rounded-md border bg-background font-mono text-xs leading-relaxed overflow-y-auto max-h-96",
        className,
      )}
      data-testid="diff-viewer"
    >
      {rows.map((r, i) => {
        const folded = folds.get(i);
        if (folded) {
          return (
            <button
              key={`fold-${folded.index}`}
              type="button"
              onClick={() => open(folded.index)}
              className="block w-full border-y border-border/60 bg-muted/50 px-3 py-1 text-left font-sans text-[11px] text-muted-foreground hover:bg-muted hover:text-foreground"
              data-testid="diff-fold"
              title="Show these lines"
            >
              {folded.count} unchanged {folded.count === 1 ? "line" : "lines"}
            </button>
          );
        }
        // Hunk headers span the full width without line-number gutters.
        if (r.kind === "hunk") {
          return (
            <div
              key={i}
              className={cn(
                "px-3 whitespace-pre-wrap break-words",
                ROW_BG[r.kind],
              )}
            >
              {r.text || " "}
            </div>
          );
        }
        // items-stretch keeps the gutter rule running the full height of a
        // wrapped row; the number itself still sits on the first line.
        return (
          <div key={i} className={cn("flex items-stretch", ROW_BG[r.kind])}>
            <span className={GUTTER_CELL}>{r.oldNo ?? ""}</span>
            <span className={GUTTER_CELL}>{r.newNo ?? ""}</span>
            <span
              className={cn(
                "select-none w-4 shrink-0 text-center",
                r.kind === "add" && "text-green-700 dark:text-green-300",
                r.kind === "del" && "text-red-700 dark:text-red-300",
              )}
            >
              {SIGN[r.kind]}
            </span>
            <code className="block flex-1 min-w-0 pr-3 whitespace-pre-wrap break-words">
              {r.text || " "}
            </code>
          </div>
        );
      })}
    </div>
  );
}
