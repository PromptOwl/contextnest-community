/**
 * The nest header badge for distill schedules: it shows when schedules write
 * drafts into this nest, and lists them. The server gives the list only to a
 * person who can edit the nest (they review the drafts); for others the
 * list is empty and the badge does not show.
 */
import { useQuery } from "@tanstack/react-query";
import { CalendarClock } from "lucide-react";
import * as api from "../../lib/api";
import { describeTiming, distillPath, lastRunText } from "../../lib/distill";
import { nextRunText } from "./DistillForm";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

export function NestDistillBadge({ nestId }: { nestId: string }) {
  const { data } = useQuery({
    queryKey: ["distill", "schedules", "nest", nestId],
    queryFn: () => api.listNestDistillSchedules(nestId),
    staleTime: 60_000,
  });
  const list = data?.schedules ?? [];
  if (!list.length) return null;
  const active = list.filter((s) => s.status === "active").length;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="nest-distill-schedules"
          title="Distill schedules write drafts into this nest"
          className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md border px-2 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <CalendarClock className="h-3 w-3" aria-hidden />
          {active ? `Scheduled (${active})` : "Schedules paused"}
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 space-y-2 p-3">
        <p className="text-sm font-medium">Distill schedules into this nest</p>
        <ul className="space-y-2" data-testid="nest-distill-schedule-list">
          {list.map((s) => (
            <li key={s.id} className="space-y-0.5 rounded-md border p-2 text-xs">
              <p className="flex items-center justify-between gap-2">
                <span className="truncate font-medium">{s.name}</span>
                <span className="shrink-0 text-muted-foreground">{s.status === "active" ? "Active" : "Paused"}</span>
              </p>
              {s.locator && <p className="truncate text-muted-foreground">{s.locator}</p>}
              <p className="truncate text-muted-foreground">
                {describeTiming(s)}
                {s.status === "active" ? ` · Next run ${nextRunText(s.next_due_at)}` : ""}
              </p>
              <p className="truncate text-muted-foreground">
                {s.mine ? "Your schedule" : `Schedule of ${s.owner_name}`} · {lastRunText({ ...s, last_error: null, enabled: s.status === "active", failures: 0 })}
              </p>
            </li>
          ))}
        </ul>
        <a className="inline-block text-xs underline underline-offset-2" href={distillPath({ section: "schedules" })}>
          Open the Schedules tab of Distill
        </a>
      </PopoverContent>
    </Popover>
  );
}
