/**
 * The Schedules tab of the Distill page: the saved distills of the person, by
 * status. Active ones run on time. Inactive ones are paused, by the person or
 * after 3 failed runs in a row. Deleted ones wait to be restored or deleted
 * for good. A schedule is made in the Distill tab, with "Repeat on a schedule".
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Boxes, Loader2 } from "lucide-react";
import * as api from "../../lib/api";
import { relTime } from "../../lib/dates";
import { sourceIcon } from "../../lib/distill-sources";
import { SCHEDULE_FILTERS, describeTiming, filterSchedules, lastRunText, scheduleCounts, type ScheduleFilter } from "../../lib/distill";
import { DISTILL_JOBS_KEY, DISTILL_SCHEDULES_KEY, nextRunText } from "./DistillForm";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

const EMPTY: Record<ScheduleFilter, string> = {
  active: "No active schedules.",
  inactive: "No inactive schedules. A schedule is inactive when you pause it, or after 3 failed runs in a row.",
  deleted: "No deleted schedules.",
  all: "No schedules yet. In the Distill tab, turn on Repeat on a schedule.",
};

const STATUS_BADGE: Record<api.DistillScheduleView["status"], { label: string; variant: "secondary" | "outline" | "destructive" }> = {
  active: { label: "Active", variant: "secondary" },
  inactive: { label: "Paused", variant: "outline" },
  deleted: { label: "Deleted", variant: "destructive" },
};

export function DistillSchedules({
  nestName,
  onOpenNest,
  onRun,
}: {
  nestName: (id: string) => string;
  /** Opens the nest in the app. */
  onOpenNest: (nestId: string) => void;
  onRun: (jobId: string) => void;
}) {
  const qc = useQueryClient();
  const [filter, setFilter] = useState<ScheduleFilter>("active");
  const schedules = useQuery({ queryKey: DISTILL_SCHEDULES_KEY, queryFn: () => api.listDistillSchedules() });
  const all = schedules.data?.schedules ?? [];
  const counts = scheduleCounts(all);
  const shown = filterSchedules(all, filter);

  const [acting, setActing] = useState<string | null>(null);
  /** One action on one schedule, then the lists again. */
  const act = async (id: string, fn: () => Promise<unknown>) => {
    setActing(id);
    try {
      await fn();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "That did not work. Try again.");
    } finally {
      setActing(null);
      void qc.invalidateQueries({ queryKey: DISTILL_SCHEDULES_KEY });
      void qc.invalidateQueries({ queryKey: DISTILL_JOBS_KEY });
    }
  };

  const runNow = (s: api.DistillScheduleView) =>
    act(s.id, async () => {
      const out = await api.runDistillSchedule(s.id);
      if (out.mode === "server") onRun(out.job.id);
    });
  const remove = (s: api.DistillScheduleView) =>
    act(s.id, async () => {
      await api.deleteDistillSchedule(s.id);
      toast.success(`"${s.name}" is in Deleted. You can restore it there.`);
    });
  const removeForGood = (s: api.DistillScheduleView) => {
    if (!window.confirm(`Delete "${s.name}" for good? You cannot undo this. Its drafts stay in the nest.`)) return;
    void act(s.id, () => api.deleteDistillSchedule(s.id));
  };
  const restore = (s: api.DistillScheduleView) =>
    act(s.id, async () => {
      await api.restoreDistillSchedule(s.id);
      toast.success(`"${s.name}" is back, paused. Resume it to run it on time again.`);
    });

  return (
    <div className="space-y-3" data-testid="distill-schedules-tab">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">To make a schedule, turn on Repeat on a schedule in the Distill tab.</p>
        <select
          aria-label="Show schedules"
          className="h-9 rounded-md border bg-background px-2 text-sm"
          value={filter}
          onChange={(e) => setFilter(e.target.value as ScheduleFilter)}
          data-testid="distill-schedules-filter"
        >
          {SCHEDULE_FILTERS.map((f) => (
            <option key={f.value} value={f.value}>
              {f.label} ({counts[f.value]})
            </option>
          ))}
        </select>
      </div>

      {schedules.isLoading ? (
        <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label="Loading" />
      ) : schedules.isError ? (
        <p className="text-sm text-destructive" role="alert">
          {(schedules.error as Error).message}
        </p>
      ) : !shown.length ? (
        <p className="rounded-md border px-3 py-6 text-center text-sm text-muted-foreground" data-testid="distill-schedules-empty">
          {EMPTY[filter]}
        </p>
      ) : (
        <ul className="divide-y rounded-md border" data-testid="distill-schedules">
          {shown.map((s) => {
            const Icon = sourceIcon(s.source.kind);
            const busy = acting === s.id;
            const badge = STATUS_BADGE[s.status];
            return (
              <li key={s.id} className="flex flex-wrap items-center gap-3 px-3 py-2" data-testid={`distill-schedule-${s.status}`}>
                <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 text-sm font-medium">
                    <span className="truncate">{s.name}</span>
                    <Badge variant={badge.variant}>{badge.label}</Badge>
                  </p>
                  <p className="truncate text-xs text-muted-foreground" title={s.locator}>
                    {s.locator}
                  </p>
                  <p className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
                    <Boxes className="h-3 w-3 shrink-0" aria-hidden />
                    <span className="shrink-0">Nest:</span>
                    <a
                      className="truncate font-medium text-foreground underline-offset-2 hover:underline"
                      href={`/nest/${encodeURIComponent(s.nest_id)}`}
                      data-testid="distill-schedule-nest"
                      onClick={(e) => {
                        if (e.metaKey || e.ctrlKey || e.shiftKey) return;
                        e.preventDefault();
                        onOpenNest(s.nest_id);
                      }}
                    >
                      {nestName(s.nest_id)}
                    </a>
                  </p>
                  <p className="truncate text-xs text-muted-foreground">
                    {describeTiming(s)} ·{" "}
                    {s.status === "active" ? `Next run ${nextRunText(s.next_due_at)}` : s.status === "deleted" ? `Deleted ${relTime(s.deleted_at)}` : "Paused"}
                  </p>
                  <p className={`truncate text-xs ${s.last_error ? "text-destructive" : "text-muted-foreground"}`} title={s.last_error ?? undefined}>
                    {lastRunText(s)}
                  </p>
                </div>
                <div className="flex shrink-0 gap-1">
                  {s.status === "deleted" ? (
                    <>
                      <Button variant="outline" size="sm" disabled={busy} onClick={() => void restore(s)}>
                        Restore
                      </Button>
                      <Button variant="ghost" size="sm" disabled={busy} aria-label={`Delete the schedule ${s.name} for good`} onClick={() => removeForGood(s)}>
                        Delete for good
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button variant="outline" size="sm" disabled={busy} onClick={() => void runNow(s)}>
                        Run now
                      </Button>
                      <Button variant="ghost" size="sm" disabled={busy} onClick={() => void act(s.id, () => api.updateDistillSchedule(s.id, { enabled: s.status !== "active" }))}>
                        {s.status === "active" ? "Pause" : "Resume"}
                      </Button>
                      <Button variant="ghost" size="sm" disabled={busy} aria-label={`Delete the schedule ${s.name}`} onClick={() => void remove(s)}>
                        Delete
                      </Button>
                    </>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
