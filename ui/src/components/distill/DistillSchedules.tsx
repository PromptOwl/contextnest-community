/**
 * The Schedules tab of the Distill page: the saved distills of the person, by
 * status. Active ones run on time. Inactive ones are paused, by the person or
 * after 3 failed runs in a row. Deleted ones wait to be restored or deleted
 * for good. A schedule is made in the Distill tab, with "Repeat on a schedule".
 *
 * A click on a card opens its run history. Edit changes its name and timing.
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Boxes, CalendarClock, CheckCircle2, ChevronDown, Clock, Loader2, Pause, Pencil, Play, RotateCcw, Trash2, XCircle } from "lucide-react";
import * as api from "../../lib/api";
import { relTime } from "../../lib/dates";
import { sourceIcon } from "../../lib/distill-sources";
import {
  SCHEDULE_FILTERS,
  describeTiming,
  filterSchedules,
  lastRunText,
  repeatFormOf,
  repeatTiming,
  runResultText,
  scheduleCounts,
  type RepeatForm,
  type ScheduleFilter,
} from "../../lib/distill";
import { DISTILL_JOBS_KEY, DISTILL_SCHEDULES_KEY, nextRunText } from "./DistillForm";
import { ScheduleFields } from "./ScheduleFields";
import { Badge } from "@/components/ui/badge";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

const EMPTY: Record<ScheduleFilter, string> = {
  active: "No active schedules.",
  inactive: "No inactive schedules. A schedule is inactive when you pause it, or after 3 failed runs in a row.",
  deleted: "No deleted schedules.",
  all: "No schedules yet.",
};

const STATUS_BADGE: Record<api.DistillScheduleView["status"], { label: string; className: string }> = {
  active: { label: "Active", className: "border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-300" },
  inactive: { label: "Paused", className: "border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-300" },
  deleted: { label: "Deleted", className: "border-red-200 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950 dark:text-red-300" },
};

export function DistillSchedules({
  nestName,
  onOpenNest,
  onRun,
  onNew,
}: {
  nestName: (id: string) => string;
  /** Opens the nest in the app. */
  onOpenNest: (nestId: string) => void;
  /** Shows a job in the Distill tab. */
  onRun: (jobId: string) => void;
  /** Opens the Distill tab with Repeat on, to make a schedule. */
  onNew: () => void;
}) {
  const qc = useQueryClient();
  const [filter, setFilter] = useState<ScheduleFilter>("active");
  const [open, setOpen] = useState<string | null>(null);
  const [editing, setEditing] = useState<api.DistillScheduleView | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<api.DistillScheduleView | null>(null);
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

  const actions = {
    run: (s: api.DistillScheduleView) =>
      act(s.id, async () => {
        const out = await api.runDistillSchedule(s.id, s.source.kind);
        if (out.mode === "server") onRun(out.job.id);
      }),
    toggle: (s: api.DistillScheduleView) => act(s.id, () => api.updateDistillSchedule(s.id, { enabled: s.status !== "active" })),
    remove: (s: api.DistillScheduleView) =>
      act(s.id, async () => {
        await api.deleteDistillSchedule(s.id);
        toast.success(`"${s.name}" is in Deleted. You can restore it there.`);
      }),
    removeForGood: (s: api.DistillScheduleView) => {
      setDeleteTarget(s);
    },
    restore: (s: api.DistillScheduleView) =>
      act(s.id, async () => {
        await api.restoreDistillSchedule(s.id);
        toast.success(`"${s.name}" is back, paused. Resume it to run it on time again.`);
      }),
  };

  return (
    <div className="space-y-4" data-testid="distill-schedules-tab">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Show schedules" data-testid="distill-schedules-filter">
          {SCHEDULE_FILTERS.map((f) => (
            <button
              key={f.value}
              type="button"
              role="radio"
              aria-checked={filter === f.value}
              onClick={() => setFilter(f.value)}
              data-testid={`distill-schedules-filter-${f.value}`}
              className={cn(
                "rounded-full border px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                filter === f.value ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted",
              )}
            >
              {f.label} <span className="opacity-70 dark:opacity-100">{counts[f.value]}</span>
            </button>
          ))}
        </div>
        <Button size="sm" onClick={onNew} data-testid="distill-schedules-new">
          <CalendarClock className="mr-1.5 h-4 w-4" aria-hidden /> New schedule
        </Button>
      </div>

      {schedules.isLoading ? (
        <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label="Loading" />
      ) : schedules.isError ? (
        <p className="text-sm text-destructive" role="alert">
          {(schedules.error as Error).message}
        </p>
      ) : !shown.length ? (
        <div className="rounded-lg border border-dashed px-4 py-10 text-center" data-testid="distill-schedules-empty">
          <CalendarClock className="mx-auto mb-2 h-6 w-6 text-muted-foreground" aria-hidden />
          <p className="text-sm text-muted-foreground">{EMPTY[filter]}</p>
          {(filter === "active" || filter === "all") && (
            <Button variant="link" size="sm" onClick={onNew}>
              Make a schedule
            </Button>
          )}
        </div>
      ) : (
        <ul className="space-y-3" data-testid="distill-schedules">
          {shown.map((s) => (
            <ScheduleCard
              key={s.id}
              s={s}
              nestName={nestName(s.nest_id)}
              busy={acting === s.id}
              open={open === s.id}
              onToggleOpen={() => setOpen((id) => (id === s.id ? null : s.id))}
              onOpenNest={() => onOpenNest(s.nest_id)}
              onEdit={() => setEditing(s)}
              onShowRun={onRun}
              actions={actions}
            />
          ))}
        </ul>
      )}

      {editing && <EditScheduleDialog s={editing} onClose={() => setEditing(null)} onSaved={() => void qc.invalidateQueries({ queryKey: DISTILL_SCHEDULES_KEY })} />}

      {/* Confirm permanent deletion using the app dialog instead of window.confirm (po-2083). */}
      <AlertDialog
        open={!!deleteTarget}
        onOpenChange={(o) => {
          if (!o && !acting) setDeleteTarget(null);
        }}
      >
        <AlertDialogContent data-testid="distill-schedule-delete-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete &ldquo;{deleteTarget?.name}&rdquo; for good?</AlertDialogTitle>
            <AlertDialogDescription>
              You cannot undo this. Its drafts stay in the nest.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={!!acting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={!!acting}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              data-testid="distill-schedule-delete-confirm"
              onClick={(e) => {
                e.preventDefault();
                if (!deleteTarget) return;
                const target = deleteTarget;
                void act(target.id, async () => {
                  await api.deleteDistillSchedule(target.id);
                  setDeleteTarget(null);
                });
              }}
            >
              {acting === deleteTarget?.id && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
              Delete for good
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function ScheduleCard({
  s,
  nestName,
  busy,
  open,
  onToggleOpen,
  onOpenNest,
  onEdit,
  onShowRun,
  actions,
}: {
  s: api.DistillScheduleView;
  nestName: string;
  busy: boolean;
  open: boolean;
  onToggleOpen: () => void;
  onOpenNest: () => void;
  onEdit: () => void;
  onShowRun: (jobId: string) => void;
  actions: Record<"run" | "toggle" | "remove" | "restore", (s: api.DistillScheduleView) => void> & { removeForGood: (s: api.DistillScheduleView) => void };
}) {
  const Icon = sourceIcon(s.source.kind);
  const badge = STATUS_BADGE[s.status];
  const when = s.status === "active" ? `Next run ${nextRunText(s.next_due_at)}` : s.status === "deleted" ? `Deleted ${relTime(s.deleted_at)}` : "Paused";
  return (
    <li className={cn("rounded-lg border bg-card shadow-sm transition-shadow", open && "shadow-md")} data-testid={`distill-schedule-${s.status}`}>
      <div className="flex flex-wrap items-start gap-3 p-4">
        <button
          type="button"
          onClick={onToggleOpen}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-start gap-3 rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          data-testid="distill-schedule-toggle"
        >
          <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-md bg-muted">
            <Icon className="h-4 w-4 text-muted-foreground" aria-hidden />
          </span>
          <span className="min-w-0 flex-1 space-y-1">
            <span className="flex flex-wrap items-center gap-2">
              <span className="truncate font-medium">{s.name}</span>
              <Badge variant="outline" className={badge.className}>
                {badge.label}
              </Badge>
            </span>
            <span className="flex flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
              <Clock className="h-3 w-3" aria-hidden />
              {describeTiming(s)} · {when}
            </span>
          </span>
          <ChevronDown className={cn("mt-2 h-4 w-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-180")} aria-hidden />
        </button>
        <div className="flex shrink-0 flex-wrap gap-1">
          {s.status === "deleted" ? (
            <>
              <Button variant="outline" size="sm" disabled={busy} onClick={() => actions.restore(s)}>
                <RotateCcw className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Restore
              </Button>
              <Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" disabled={busy} aria-label={`Delete the schedule ${s.name} for good`} onClick={() => actions.removeForGood(s)}>
                Delete for good
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" size="sm" disabled={busy} onClick={() => actions.run(s)}>
                {busy ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" aria-hidden /> : <Play className="mr-1.5 h-3.5 w-3.5" aria-hidden />} Run now
              </Button>
              <Button variant="ghost" size="sm" disabled={busy} onClick={onEdit} aria-label={`Edit the schedule ${s.name}`} data-testid="distill-schedule-edit">
                <Pencil className="h-3.5 w-3.5" aria-hidden />
              </Button>
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => actions.toggle(s)} aria-label={s.status === "active" ? `Pause the schedule ${s.name}` : `Resume the schedule ${s.name}`}>
                {s.status === "active" ? <Pause className="h-3.5 w-3.5" aria-hidden /> : <Play className="h-3.5 w-3.5" aria-hidden />}
                <span className="ml-1.5">{s.status === "active" ? "Pause" : "Resume"}</span>
              </Button>
              <Button variant="ghost" size="sm" disabled={busy} aria-label={`Delete the schedule ${s.name}`} onClick={() => actions.remove(s)}>
                <Trash2 className="h-3.5 w-3.5" aria-hidden />
              </Button>
            </>
          )}
        </div>
      </div>

      <dl className="grid gap-x-6 gap-y-2 border-t px-4 py-3 text-xs sm:grid-cols-3">
        <div className="min-w-0">
          <dt className="text-muted-foreground">Source</dt>
          <dd className="truncate" title={s.locator}>
            {s.locator}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-muted-foreground">Nest</dt>
          <dd className="flex min-w-0 items-center gap-1">
            <Boxes className="h-3 w-3 shrink-0 text-muted-foreground" aria-hidden />
            <a
              className="truncate font-medium underline-offset-2 hover:underline"
              href={`/nest/${encodeURIComponent(s.nest_id)}`}
              data-testid="distill-schedule-nest"
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey || e.shiftKey) return;
                e.preventDefault();
                onOpenNest();
              }}
            >
              {nestName}
            </a>
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-muted-foreground">Last run</dt>
          <dd className={cn("truncate", s.last_error && "text-destructive")} title={s.last_error ?? undefined}>
            {s.last_run_at ? `${relTime(s.last_run_at)} · ` : ""}
            {lastRunText(s)}
          </dd>
        </div>
      </dl>

      {open && <RunHistory scheduleId={s.id} onShowRun={onShowRun} />}
    </li>
  );
}

function RunHistory({ scheduleId, onShowRun }: { scheduleId: string; onShowRun: (jobId: string) => void }) {
  const runs = useQuery({
    queryKey: [...DISTILL_SCHEDULES_KEY, scheduleId, "runs"],
    queryFn: () => api.listDistillScheduleRuns(scheduleId),
    refetchInterval: (q) => (q.state.data?.jobs.some((j) => j.status === "running") ? 3_000 : false),
  });
  const jobs = runs.data?.jobs ?? [];
  return (
    <div className="border-t bg-muted/30 px-4 py-3" data-testid="distill-schedule-runs">
      <p className="mb-2 text-xs font-semibold text-muted-foreground">Run history</p>
      {runs.isLoading ? (
        <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label="Loading" />
      ) : runs.isError ? (
        <p className="text-xs text-destructive">{(runs.error as Error).message}</p>
      ) : !jobs.length ? (
        <p className="text-xs text-muted-foreground">No runs yet. Runs that this schedule starts show here.</p>
      ) : (
        <ul className="divide-y rounded-md border bg-background">
          {jobs.map((j) => (
            <li key={j.id} className="flex items-center gap-3 px-3 py-2 text-sm" data-testid="distill-schedule-run">
              {j.status === "running" ? (
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" aria-label="Running" />
              ) : j.status === "failed" ? (
                <XCircle className="h-4 w-4 shrink-0 text-destructive" aria-label="Failed" />
              ) : (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" aria-label="Done" />
              )}
              <span className="w-40 shrink-0 text-xs text-muted-foreground" title={j.created_at}>
                {nextRunText(j.created_at)}
              </span>
              <span className={cn("min-w-0 flex-1 truncate text-xs", j.status === "failed" && "text-destructive")} title={j.error ?? undefined}>
                {runResultText(j)}
              </span>
              <Button variant="ghost" size="sm" className="h-7" onClick={() => onShowRun(j.id)}>
                Open
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function EditScheduleDialog({ s, onClose, onSaved }: { s: api.DistillScheduleView; onClose: () => void; onSaved: () => void }) {
  const timeZone = s.time_zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [name, setName] = useState(s.name);
  const [timing, setTiming] = useState<RepeatForm>(() => repeatFormOf(s));
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const save = async () => {
    if (!name.trim()) return setProblem("Give the schedule a name.");
    setSaving(true);
    setProblem(null);
    try {
      await api.updateDistillSchedule(s.id, { name: name.trim(), ...repeatTiming(timing, timeZone) });
      toast.success(`"${name.trim()}" is saved.`);
      onSaved();
      onClose();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "The schedule was not saved.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg" data-testid="distill-schedule-edit-dialog">
        <DialogHeader>
          <DialogTitle>Edit the schedule</DialogTitle>
          <DialogDescription>
            The source and the nest stay the same. A new time takes effect from the next run.
          </DialogDescription>
        </DialogHeader>
        <ScheduleFields idPrefix="distill-edit" name={name} onName={setName} timing={timing} onTiming={setTiming} timeZone={timeZone} disabled={saving} />
        {problem && (
          <p className="text-sm text-destructive" role="alert">
            {problem}
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void save()} disabled={saving} data-testid="distill-schedule-edit-save">
            {saving && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden />} Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
