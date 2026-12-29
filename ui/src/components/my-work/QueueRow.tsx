/** One row of the review workspace's queue: title, where, who and when. A
 *  review row shows no document id: people know a document by its title
 *  (#768 W-5). A request about a folder or document names where it is. */
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function QueueRow({
  title,
  path,
  who,
  when,
  badge,
  selected,
  checkbox,
  action,
  onOpen,
}: {
  title: string;
  /** Where a request points (a folder or document path). Omitted for reviews
   *  and for a request about the nest itself, whose id means nothing. */
  path?: string;
  who: string;
  when: string;
  badge?: ReactNode;
  selected: boolean;
  checkbox?: ReactNode;
  /** Shown on the open row, and on hover or focus. */
  action?: ReactNode;
  onOpen: () => void;
}) {
  return (
    <div
      className={cn(
        "group relative flex items-start gap-2.5 border-b border-l-2 px-3 py-2.5",
        selected ? "border-l-primary bg-primary/10" : "border-l-transparent hover:bg-muted/50",
      )}
      data-testid="my-work-row"
    >
      {checkbox && <span className="pt-0.5">{checkbox}</span>}
      <button type="button" onClick={onOpen} aria-current={selected || undefined} className="min-w-0 flex-1 text-left">
        <span className="flex items-center gap-2">
          <span className={cn("truncate text-sm font-medium", selected && "text-primary")}>{title}</span>
          {badge}
        </span>
        {path && (
          <span className="mt-0.5 block truncate text-xs text-muted-foreground" title={path}>
            {path}
          </span>
        )}
        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
          <span className="font-medium text-foreground/80">{who}</span> · {when}
        </span>
      </button>
      {action && (
        <span
          className={cn(
            // In the row's flow, so the title truncates before it, not under it.
            "shrink-0 self-start",
            // Desktop: only the hovered row, never the open one too (po-1809). Opacity, not display:
            // the button stays clickable and reachable by Tab. Touch below lg has no hover.
            "lg:opacity-0 lg:group-focus-within:opacity-100 lg:group-hover:opacity-100",
          )}
        >
          {action}
        </span>
      )}
    </div>
  );
}
