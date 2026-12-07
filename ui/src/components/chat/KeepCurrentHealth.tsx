/**
 * The Control room, live in the Agents room (PO-1666): one quiet line per nest
 * the person owns or administers (running, paused, failing, next run, spend,
 * waiting for review); one click lists its keep-current agents as members of
 * the room, and one more shows an agent's last runs and their steps. Read
 * only: to act, ask Hootie ("pause the curator", "run it now", "make it
 * weekly"), which proposes on a confirm card, or open the Control room.
 */
import { useState } from "react";
import { AlertTriangle, ChevronRight, Loader2, PauseCircle, Timer } from "lucide-react";
import { cn } from "@/lib/utils";
import type { KeepCurrentAgent, NestHealth } from "../../lib/api";
import { relTime } from "../../lib/dates";

const STATE = {
  running: { icon: Loader2, label: "running", spin: true },
  paused: { icon: PauseCircle, label: "paused", spin: false },
  failing: { icon: AlertTriangle, label: "failing", spin: false },
  idle: { icon: Timer, label: "idle", spin: false },
} as const;

/** "every day", "every week", "every 30 min". */
export function cadence(min: number | null): string {
  if (!min) return "runs when started";
  if (min === 1440) return "every day";
  if (min === 10080) return "every week";
  if (min % 60 === 0) return `every ${min / 60} h`;
  return `every ${min} min`;
}

function when(at: string): string {
  const d = new Date(at);
  return Number.isNaN(d.getTime()) ? at : d.toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });
}

/** The header line: counts that are zero are left out. */
export function healthLine(h: NestHealth): string {
  return [
    h.running && `${h.running} running`,
    h.paused && `${h.paused} paused`,
    h.failing && `${h.failing} failing`,
    h.next_run_at ? `next run ${when(h.next_run_at)}` : "nothing scheduled",
    `$${h.cost_usd_7d.toFixed(2)} this week`,
    h.waiting && `${h.waiting} waiting for review`,
  ]
    .filter(Boolean)
    .join(" · ");
}

function AgentRow({ a }: { a: KeepCurrentAgent }) {
  const [open, setOpen] = useState(false);
  const st = STATE[a.state];
  return (
    <li className="py-1.5" data-testid="keep-current-agent">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-center gap-2 text-left text-xs">
        <st.icon className={cn("h-3.5 w-3.5 shrink-0 text-muted-foreground", st.spin && "animate-spin", a.state === "failing" && "text-destructive")} aria-label={st.label} />
        <span className="font-medium text-foreground">{a.name}</span>
        <span className="min-w-0 truncate text-muted-foreground">
          {a.state === "idle" && a.next_run_at ? `next run ${when(a.next_run_at)}` : st.label} · {cadence(a.every_minutes)}
          {a.last_run_at ? ` · last ran ${relTime(a.last_run_at)}` : ""}
          {a.waiting ? ` · ${a.waiting} waiting` : ""}
        </span>
      </button>
      {open && (
        <div className="ml-5 mt-1 space-y-1.5 border-l pl-3 text-xs text-muted-foreground">
          {a.last_error && <p className="text-destructive">Last error: {a.last_error}</p>}
          {a.runs.length === 0 && <p>No runs this week.</p>}
          {a.runs.map((r) => (
            <div key={r.id}>
              <p className="text-foreground">
                {r.outcome} · {relTime(r.started_at)}
                {r.proposals ? ` · ${r.proposals} proposed` : ""}
              </p>
              {r.steps.length > 0 && (
                <ol>
                  {r.steps.map((s, i) => (
                    <li key={i}>{s}</li>
                  ))}
                </ol>
              )}
            </div>
          ))}
        </div>
      )}
    </li>
  );
}

export function KeepCurrentHealth({ health, showNest }: { health: NestHealth; showNest: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rounded-lg border px-4 py-2.5" data-testid="keep-current-health">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex w-full items-start gap-1.5 text-left text-sm">
        <ChevronRight className={cn("mt-1 h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} aria-hidden />
        <span>
          <span className="font-medium">Keep-current agents{showNest ? `, ${health.nest_name}` : ""}</span>
          <span className="text-muted-foreground"> · {healthLine(health)}</span>
        </span>
      </button>
      {open && (
        <>
          <ul className="mt-1 divide-y">
            {health.agents.map((a) => (
              <AgentRow key={a.node_id} a={a} />
            ))}
          </ul>
          <p className="mt-1.5 text-xs text-muted-foreground">
            Ask Hootie to pause one, run it now or change how often it runs; it asks you to confirm. Up to {health.starts_per_hour} manual starts per agent an hour.
          </p>
        </>
      )}
    </div>
  );
}
