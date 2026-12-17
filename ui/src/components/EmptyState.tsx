/**
 * The one empty state (PO-1853 EX-6 to EX-8): what this is, in one line, and
 * the next step that fits the person's role (lib/empty-state.ts `stepsFor`).
 * With no step left for them, `readerHint` (or `hint`) says what happens here
 * instead, so the screen is never blank and never offers what they can't do.
 *
 * Replaces the chat harness's and the control room's own empty states.
 */
import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { stepsFor, type EmptyStep } from "@/lib/empty-state";

export function EmptyState({
  icon: Icon,
  title,
  hint,
  readerHint,
  steps,
  permission,
  children,
  compact,
  className,
  testId = "empty-state",
}: {
  icon?: LucideIcon;
  /** What this is (or why it is empty), one line. */
  title: string;
  /** What to do next, for someone who may. */
  hint?: ReactNode;
  /** Said instead of `hint` when no step is left for this person. */
  readerHint?: ReactNode;
  steps?: readonly EmptyStep[];
  /** The caller's nest role; steps that need more are dropped. */
  permission?: string | null;
  /** A next step that is not a button (a form, a link row). */
  children?: ReactNode;
  /** A line in a list or a sidebar, not a centred block. */
  compact?: boolean;
  className?: string;
  testId?: string;
}) {
  const mine = stepsFor(steps, permission);
  const line = mine.length === 0 && !children && readerHint !== undefined ? readerHint : hint;
  if (compact) {
    return (
      <div className={cn("px-2 py-2 text-sm", className)} data-testid={testId}>
        <p className="text-muted-foreground">{title}</p>
        {line && <p className="mt-0.5 text-xs text-muted-foreground">{line}</p>}
        {mine.length > 0 && (
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {mine.map((s) => (
              <Step key={s.label} step={s} small />
            ))}
          </div>
        )}
        {children}
      </div>
    );
  }
  return (
    <div className={cn("flex flex-col items-center justify-center px-6 py-12 text-center", className)} data-testid={testId}>
      {Icon && (
        <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-muted text-muted-foreground">
          <Icon className="h-5 w-5" aria-hidden />
        </span>
      )}
      <p className="mt-3 text-sm font-medium">{title}</p>
      {line && <div className="mt-1 max-w-sm text-sm text-muted-foreground">{line}</div>}
      {mine.length > 0 && (
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          {mine.map((s, i) => (
            <Step key={s.label} step={s} primary={i === 0} />
          ))}
        </div>
      )}
      {children && <div className="mt-4 flex justify-center">{children}</div>}
    </div>
  );
}

function Step({ step, primary, small }: { step: EmptyStep; primary?: boolean; small?: boolean }) {
  const props = { size: "sm" as const, variant: primary && !small ? ("default" as const) : ("outline" as const), "data-testid": step.testId, className: small ? "h-7 px-2 text-xs" : undefined };
  if (step.href) {
    return (
      <Button asChild {...props}>
        <a href={step.href}>{step.label}</a>
      </Button>
    );
  }
  return (
    <Button {...props} onClick={step.onClick}>
      {step.label}
    </Button>
  );
}
