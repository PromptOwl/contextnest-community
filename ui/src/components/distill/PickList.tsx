/**
 * A list to pick one item from: the first 5 items in the panel, and all of
 * them in a dialog behind "Show all". In the dialog the person can search,
 * use a quick filter and choose the sort. The GitHub repositories and the
 * Drive files of the Distill page use it.
 */
import { useMemo, useState, type ReactNode } from "react";
import { Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

export const PICK_LIST_SHOWN = 5;

export interface PickSort<T> {
  id: string;
  label: string;
  compare: (a: T, b: T) => number;
}

export interface PickFilter<T> {
  id: string;
  label: string;
  test: (item: T) => boolean;
}

const LIST = "divide-y rounded-md border";
const ROW = "flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none";

/** The items in order: `first` items before the rest (folders), each group by the sort. */
export function orderItems<T>(items: T[], compare: ((a: T, b: T) => number) | undefined, first?: (item: T) => boolean): T[] {
  return [...items].sort((a, b) => {
    const pin = first ? Number(first(b)) - Number(first(a)) : 0;
    return pin || (compare ? compare(a, b) : 0);
  });
}

export function PickList<T>({
  items,
  keyOf,
  textOf,
  render,
  onPick,
  disabled,
  label,
  title,
  testId,
  sorts = [],
  filters = [],
  first,
}: {
  items: T[];
  keyOf: (item: T) => string;
  /** The text that the dialog search matches. */
  textOf: (item: T) => string;
  render: (item: T) => ReactNode;
  onPick: (item: T) => void;
  disabled: boolean;
  /** The accessible name of the list. */
  label: string;
  /** The title of the dialog. */
  title: string;
  testId: string;
  /** The sorts of the dialog. The first one is the default, also in the panel. */
  sorts?: PickSort<T>[];
  /** Quick filters of the dialog, after "All". */
  filters?: PickFilter<T>[];
  /** Items that come before the rest, whatever the sort (folders). */
  first?: (item: T) => boolean;
}) {
  const [open, setOpen] = useState(false);
  const [sortId, setSortId] = useState(sorts[0]?.id ?? "");
  const [filterId, setFilterId] = useState("all");
  const [search, setSearch] = useState("");

  const panelItems = useMemo(() => orderItems(items, sorts[0]?.compare, first).slice(0, PICK_LIST_SHOWN), [items, sorts, first]);
  const dialogItems = useMemo(() => {
    const filter = filters.find((f) => f.id === filterId);
    const needle = search.trim().toLowerCase();
    const kept = items.filter((i) => (!filter || filter.test(i)) && (!needle || textOf(i).toLowerCase().includes(needle)));
    return orderItems(kept, sorts.find((s) => s.id === sortId)?.compare, first);
  }, [items, filters, filterId, search, textOf, sorts, sortId, first]);

  const row = (item: T) => (
    <li key={keyOf(item)}>
      <button
        type="button"
        className={ROW}
        disabled={disabled}
        onClick={() => {
          onPick(item);
          setOpen(false);
        }}
      >
        {render(item)}
      </button>
    </li>
  );

  return (
    <>
      <ul className={LIST} aria-label={label} data-testid={testId}>
        {panelItems.map(row)}
      </ul>
      {items.length > PICK_LIST_SHOWN && (
        <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => setOpen(true)} data-testid={`${testId}-more`}>
          Show all {items.length}
        </Button>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="flex max-h-[85vh] w-[calc(100vw-2rem)] max-w-4xl flex-col gap-3">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>Click one to choose it.</DialogDescription>
          </DialogHeader>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[12rem] flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" aria-hidden />
              <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search this list" className="pl-8" aria-label="Search this list" data-testid={`${testId}-search`} />
            </div>
            {sorts.length > 1 && (
              <label className="flex items-center gap-2 text-sm text-muted-foreground">
                Sort by
                <select
                  className="h-9 rounded-md border bg-background px-2 text-sm text-foreground"
                  value={sortId}
                  onChange={(e) => setSortId(e.target.value)}
                  data-testid={`${testId}-sort`}
                >
                  {sorts.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {filters.length > 0 && (
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Quick filter" data-testid={`${testId}-filters`}>
              {[{ id: "all", label: "All", test: () => true } as PickFilter<T>, ...filters].map((f) => {
                const count = f.id === "all" ? items.length : items.filter(f.test).length;
                return (
                  <button
                    key={f.id}
                    type="button"
                    role="radio"
                    aria-checked={filterId === f.id}
                    onClick={() => setFilterId(f.id)}
                    data-testid={`${testId}-filter-${f.id}`}
                    className={cn(
                      "rounded-full border px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      filterId === f.id ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted",
                    )}
                  >
                    {f.label} <span className="opacity-70 dark:opacity-100">{count}</span>
                  </button>
                );
              })}
            </div>
          )}
          <ul className={cn("min-h-0 flex-1 overflow-y-auto", LIST)} aria-label={label} data-testid={`${testId}-all`}>
            {dialogItems.map(row)}
            {!dialogItems.length && <li className="px-3 py-6 text-center text-sm text-muted-foreground">Nothing matches.</li>}
          </ul>
        </DialogContent>
      </Dialog>
    </>
  );
}
