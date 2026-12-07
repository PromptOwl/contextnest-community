import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
  title?: string;
  testId?: string;
}

/**
 * A quiet segmented control: two or three exclusive choices in one bordered
 * pill. Same look as the view's Page | App switch and the Stream's source
 * filter, which can move onto it.
 */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  testId,
  className,
}: {
  value: T;
  options: SegmentedOption<T>[];
  onChange: (value: T) => void;
  /** Accessible name of the group. */
  label: string;
  testId?: string;
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      data-testid={testId}
      className={cn("inline-flex h-7 shrink-0 items-center rounded-md border p-0.5 text-xs", className)}
    >
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          data-testid={o.testId}
          aria-pressed={o.value === value}
          title={o.title}
          onClick={() => onChange(o.value)}
          className={cn(
            "h-6 rounded px-2.5 transition-colors",
            o.value === value ? "bg-muted font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
