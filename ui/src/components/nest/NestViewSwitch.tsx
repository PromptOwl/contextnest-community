/**
 * The nest's one switch (PO-1627, One nest shape): Chat, Documents, Stream.
 * It sits in the nest header on the nest page and on the nest's Chat page, so
 * the three views are one click apart wherever you are in the nest. Stream
 * carries the count of what waits on the viewer's decision (story 2); 0 hides it.
 *
 * Tabs semantics (role="tablist"/"tab", aria-selected) so a screen reader and
 * the e2e page objects read it as the nest's tabs, as the old strip was.
 */
import { AlignLeft, FileText, MessageCircle } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import { NEST_VIEW_KEYS, NEST_VIEW_LABELS, type NestViewKey } from "../../lib/nest-tabs";

const ICONS: Record<NestViewKey, LucideIcon> = {
  chat: MessageCircle,
  documents: FileText,
  stream: AlignLeft,
};

interface Props {
  /** The view on screen; null when none of the three is (Setup is open). */
  value: NestViewKey | null;
  /** Chat is offered only to someone who has the nest's chat (a member, chat on). */
  chatAvailable: boolean;
  /** Stream is not offered to a share-grant-only reader (nestStreamAllowed). */
  streamAvailable?: boolean;
  /** Items waiting on this viewer's decision; 0 shows no badge. */
  streamCount?: number;
  onSelect: (view: NestViewKey) => void;
  className?: string;
}

export function NestViewSwitch({ value, chatAvailable, streamAvailable = true, streamCount = 0, onSelect, className }: Props) {
  const views = NEST_VIEW_KEYS.filter((v) => (v !== "chat" || chatAvailable) && (v !== "stream" || streamAvailable));
  return (
    <div
      role="tablist"
      aria-label="Nest views"
      data-testid="nest-view-switch"
      className={cn("inline-flex shrink-0 items-center gap-0.5 rounded-lg border bg-muted/60 p-0.5", className)}
    >
      {views.map((v) => {
        const Icon = ICONS[v];
        const selected = value === v;
        return (
          <button
            key={v}
            type="button"
            role="tab"
            aria-selected={selected}
            data-state={selected ? "active" : "inactive"}
            data-testid={`nest-view-${v}`}
            onClick={() => {
              if (!selected) onSelect(v);
            }}
            className={cn(
              "inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:px-3",
              selected
                ? "bg-background font-semibold text-foreground shadow-sm"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon className="h-4 w-4 shrink-0" aria-hidden />
            {NEST_VIEW_LABELS[v]}
            {v === "stream" && streamCount > 0 && (
              <span
                data-testid="nest-view-stream-count"
                aria-label={`${streamCount} waiting on your decision`}
                className="ml-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded-md bg-orange-100 px-1.5 text-xs font-semibold text-orange-700 dark:bg-orange-950/50 dark:text-orange-300"
              >
                {streamCount}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
