/**
 * The cards a Hootie answer carries (src/hootie/cards.ts) — one component for
 * every kind, picked by `card.kind`.
 *
 * The plate card (EX-32, mock frame 1 "Your tasks") is the Home rail's own
 * rows: the same server read, laid out with the rail's functions
 * (lib/home-rail.ts) and opened where the rail opens them (useHomeOpeners),
 * so Hootie and the rail never disagree about what is on someone's plate.
 */
import { cn } from "@/lib/utils";
import type { HootieCard as Card } from "@/lib/api";
import { decisionRows, dueLabel, railTasks, RAIL_EMPTY, RAIL_TASKS_SHOWN, RAIL_DECISIONS_SHOWN } from "@/lib/home-rail";
import { localToday } from "@/lib/board-tasks";
import { DUE_TONE, useHomeOpeners } from "./HomeRail";

export function HootieCard({ card }: { card: Card }) {
  const open = useHomeOpeners();
  if (card.kind === "plate") return <PlateCardView card={card} today={localToday()} onOpenTask={open.openTask} onOpenDecision={open.openDecision} />;
  return null;
}

type Openers = ReturnType<typeof useHomeOpeners>;

export function PlateCardView({
  card,
  today,
  onOpenTask,
  onOpenDecision,
}: {
  card: Extract<Card, { kind: "plate" }>;
  /** The viewer's calendar day, YYYY-MM-DD (due labels). */
  today: string;
  onOpenTask: Openers["openTask"];
  onOpenDecision: Openers["openDecision"];
}) {
  const open = { openTask: onOpenTask, openDecision: onOpenDecision };
  const tasks = railTasks(card.assigned as Parameters<typeof railTasks>[0]);
  const decisions = decisionRows(card.items as Parameters<typeof decisionRows>[0], card.external);
  const shownTasks = tasks.slice(0, RAIL_TASKS_SHOWN);
  const shownDecisions = decisions.slice(0, RAIL_DECISIONS_SHOWN);
  return (
    <div className="mt-2 space-y-2" data-testid="hootie-card-plate">
      <section className="rounded-xl border bg-background px-3.5 py-3 shadow-sm" aria-label="Your tasks">
        <h3 className="mb-1.5 text-sm font-semibold">Your tasks</h3>
        {tasks.length === 0 ? (
          <p className="text-xs text-muted-foreground">{RAIL_EMPTY.tasks}</p>
        ) : (
          <ul className="divide-y divide-dashed">
            {shownTasks.map((t) => {
              const due = dueLabel(t.due, today);
              return (
                <li key={`${t.nest_id}:${t.node_id}`}>
                  <button
                    type="button"
                    onClick={() => open.openTask(t)}
                    className="flex w-full items-center gap-2 py-1.5 text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    data-testid="hootie-card-task"
                    title={`Open ${t.title} on ${t.nest_name}'s board`}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm text-muted-foreground">{t.title}</span>
                      <span className="block truncate text-[11px] text-muted-foreground/80">{t.nest_name}</span>
                    </span>
                    {due && <span className={cn("shrink-0 rounded px-1.5 py-0.5 text-xs font-semibold", DUE_TONE[due.tone])}>{due.text}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {tasks.length > shownTasks.length && <p className="mt-1 text-xs text-muted-foreground">{tasks.length - shownTasks.length} more in My tasks</p>}
      </section>
      {decisions.length > 0 && (
        <section className="rounded-xl border border-primary/15 bg-primary/[0.03] px-3.5 py-3" aria-label="Needs your decision">
          <h3 className="mb-1.5 text-sm font-semibold">Needs your decision · {decisions.length}</h3>
          <ul className="divide-y divide-dashed">
            {shownDecisions.map((d) => (
              <li key={d.key}>
                <button
                  type="button"
                  onClick={() => open.openDecision(d)}
                  className="flex w-full items-center gap-3 py-1.5 text-left text-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  data-testid="hootie-card-decision"
                  title={`Open ${d.nest_name}'s Stream`}
                >
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">{d.sub}</span>
                  <span className="max-w-[55%] shrink-0 truncate">{d.title}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
