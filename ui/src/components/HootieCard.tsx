/**
 * The cards a Hootie answer carries (src/hootie/cards.ts) — one component for
 * every kind, picked by `card.kind`.
 *
 * The plate card (EX-32, mock frame 1 "Your tasks") is the Home rail's own
 * rows: the same server read, laid out with the rail's functions
 * (lib/home-rail.ts) and opened where the rail opens them (useHomeOpeners),
 * so Hootie and the rail never disagree about what is on someone's plate.
 */
import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Check, ExternalLink, Pencil, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { confirmHootie, viewPageUrl, type ConfirmCard, type ConfirmResult, type HootieCard as Card, type ViewCard } from "@/lib/api";
import { useAppNav } from "@/lib/app-nav";
import { decisionRows, dueLabel, railTasks, RAIL_EMPTY, RAIL_TASKS_SHOWN, RAIL_DECISIONS_SHOWN } from "@/lib/home-rail";
import { localToday } from "@/lib/board-tasks";
import { DUE_TONE, useHomeOpeners } from "./HomeRail";
import { ArtifactPreviewFrame } from "./ArtifactPreviewFrame";
import type { ReactNode } from "react";

export function HootieCard({ card }: { card: Card }) {
  const open = useHomeOpeners();
  const qc = useQueryClient();
  if (card.kind === "plate") return <PlateCardView card={card} today={localToday()} onOpenTask={open.openTask} onOpenDecision={open.openDecision} />;
  // What was confirmed changed the nests: every list re-reads.
  if (card.kind === "confirm")
    return <ConfirmCardView card={card} send={confirmHootie} onChanged={() => void qc.invalidateQueries()} renderAfter={(c) => <ViewCardOpen card={c} />} />;
  if (card.kind === "view") return <ViewCardOpen card={card} />;
  return null;
}

function ViewCardOpen({ card }: { card: ViewCard }) {
  const nav = useAppNav();
  return <ViewCardView card={card} onOpen={() => nav.openReview(card.nest_id, card.nest_name, card.node_id)} />;
}

/**
 * A nest's view inline (src/hootie/view-provider.ts): the server's hosted
 * view page — the renderer a view node opens with — framed on the person's
 * own session, so it shows exactly what opening the view would.
 */
export function ViewCardView({ card, onOpen }: { card: ViewCard; onOpen: () => void }) {
  return (
    <section className="mt-2 overflow-hidden rounded-xl border bg-background shadow-sm" aria-label={card.title} data-testid="hootie-card-view">
      <div className="flex items-center gap-2 border-b px-3.5 py-2">
        <p className="min-w-0 flex-1 truncate text-sm font-medium">
          {card.title}
          <span className="font-normal text-muted-foreground"> · {card.nest_name}</span>
        </p>
        <Button size="sm" variant="ghost" onClick={onOpen} data-testid="hootie-card-view-open">
          <ExternalLink className="mr-1 h-3.5 w-3.5" aria-hidden />
          Open
        </Button>
      </div>
      {/* Same frame rules as ViewNodePage: no sandbox, the page runs no script (server CSP). */}
      <iframe
        src={viewPageUrl(card.nest_id, card.node_id, null, card.app ? "app" : undefined)}
        title={card.title}
        className="block h-[360px] w-full border-0 bg-white"
        data-testid="hootie-card-view-frame"
      />
    </section>
  );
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

type Send = typeof confirmHootie;
type Phase = { at: "ready" } | { at: "arming" } | { at: "sending" } | { at: "done"; results: ConfirmResult[] } | { at: "cancelled" } | { at: "failed"; message: string };

/**
 * A change Hootie proposed (src/hootie/confirm.ts): what will run, where, for
 * whom, with the exact text — and one Confirm. Edit opens the text fields;
 * Cancel drops the card. Several proposed together are confirmed together,
 * each with its own tick. A removal asks a second time.
 */
export function ConfirmCardView({
  card,
  send,
  onChanged,
  renderAfter,
}: {
  card: ConfirmCard;
  send: Send;
  onChanged?: () => void;
  /** What a confirmed action hands back to show (an app just built). */
  renderAfter?: (card: ViewCard) => ReactNode;
}) {
  const [phase, setPhase] = useState<Phase>({ at: "ready" });
  const [editing, setEditing] = useState(false);
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(card.actions.map((a) => a.id)));
  const [edits, setEdits] = useState<Record<string, Record<string, string>>>({});
  const many = card.actions.length > 1;
  // Asked twice (confirm.ts asksTwice): a removal, or a change to who can
  // see something — the second step says which.
  const twice = card.actions.filter((a) => (a.effect === "remove" || a.effect === "access") && chosen.has(a.id));
  const removing = twice.length > 0;
  const accessOnly = removing && twice.every((a) => a.effect === "access");
  const results = phase.at === "done" ? new Map(phase.results.map((r) => [r.id, r])) : null;
  const settled = phase.at === "done" || phase.at === "cancelled";

  const go = async (strong: boolean) => {
    setPhase({ at: "sending" });
    try {
      const approve = card.actions.filter((a) => chosen.has(a.id)).map((a) => ({ id: a.id, ...(edits[a.id] ? { edits: edits[a.id] } : {}) }));
      const r = await send({ batch: card.batch, approve, strong });
      setPhase(r.status === "cancelled" ? { at: "cancelled" } : { at: "done", results: r.results });
      if (r.results.some((x) => x.ok)) onChanged?.();
    } catch (err) {
      setPhase({ at: "failed", message: (err as Error).message });
    }
  };
  const cancel = async () => {
    setPhase({ at: "cancelled" });
    await send({ batch: card.batch, approve: [] }).catch(() => undefined);
  };

  return (
    <section
      className={cn("mt-2 rounded-xl border bg-background px-3.5 py-3 shadow-sm", card.strong && "border-destructive/40")}
      aria-label="Confirm changes"
      data-testid="hootie-card-confirm"
    >
      <h3 className="mb-2 text-sm font-semibold">{many ? `${card.actions.length} changes to confirm` : "Confirm this change"}</h3>
      <ul className="space-y-3">
        {card.actions.map((a) => {
          const r = results?.get(a.id);
          return (
            <li key={a.id} className="space-y-1.5" data-testid="hootie-confirm-action">
              <div className="flex items-start gap-2">
                {many && !settled && (
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={chosen.has(a.id)}
                    aria-label={`Include ${a.title}`}
                    onChange={(e) =>
                      setChosen((s) => {
                        const n = new Set(s);
                        if (e.target.checked) n.add(a.id);
                        else n.delete(a.id);
                        return n;
                      })
                    }
                  />
                )}
                <div className="min-w-0 flex-1">
                  <p className={cn("text-sm font-medium", (a.effect === "remove" || a.effect === "access") && "text-destructive")}>
                    {a.title}
                    {a.nest_name && <span className="font-normal text-muted-foreground"> · {a.nest_name}</span>}
                  </p>
                  {a.caution && (
                    <p className="mt-0.5 text-xs font-medium text-destructive" data-testid="hootie-confirm-caution">
                      {a.caution}
                    </p>
                  )}
                  {a.recipients?.map((who) => (
                    <p key={who} className="text-xs text-muted-foreground">
                      {who.startsWith("Mentions:") ? who : `To ${who}`}
                    </p>
                  ))}
                </div>
                {r && (
                  <span className={cn("shrink-0 text-xs font-semibold", r.ok ? "text-emerald-700" : "text-destructive")}>
                    {r.ok ? "Done" : "Not done"}
                  </span>
                )}
              </div>
              <dl className="space-y-1 text-sm">
                {a.fields.map((f) => {
                  const value = edits[a.id]?.[f.key] ?? f.value;
                  if (editing && f.editable && !settled) {
                    const set = (v: string) => setEdits((e) => ({ ...e, [a.id]: { ...e[a.id], [f.key]: v } }));
                    return (
                      <div key={f.key}>
                        <dt className="text-xs text-muted-foreground">{f.label}</dt>
                        <dd>
                          {f.long ? (
                            <Textarea value={value} onChange={(e) => set(e.target.value)} rows={4} aria-label={f.label} />
                          ) : (
                            <Input value={value} onChange={(e) => set(e.target.value)} aria-label={f.label} />
                          )}
                        </dd>
                      </div>
                    );
                  }
                  if (a.diff && f.key === "content") return null;
                  return (
                    <div key={f.key} className={cn(f.long ? "" : "flex gap-2")}>
                      <dt className="shrink-0 text-xs text-muted-foreground">{f.label}</dt>
                      <dd className={cn("min-w-0", f.long ? "mt-0.5 max-h-40 overflow-auto whitespace-pre-wrap rounded-md bg-muted/50 px-2 py-1.5" : "truncate text-xs leading-5")}>
                        {value}
                      </dd>
                    </div>
                  );
                })}
              </dl>
              {a.diff && !(editing && !settled) && (
                <div className="grid gap-1.5 text-xs sm:grid-cols-2" data-testid="hootie-confirm-diff">
                  <div>
                    <p className="text-muted-foreground">Now</p>
                    <p className="max-h-40 overflow-auto whitespace-pre-wrap rounded-md bg-muted/50 px-2 py-1.5 text-muted-foreground">{a.diff.before}</p>
                  </div>
                  <div>
                    <p className="text-muted-foreground">After</p>
                    <p className="max-h-40 overflow-auto whitespace-pre-wrap rounded-md border border-primary/20 bg-primary/[0.03] px-2 py-1.5">{edits[a.id]?.content ?? a.diff.after}</p>
                  </div>
                </div>
              )}
              {a.preview && !r && (
                <ArtifactPreviewFrame
                  html={a.preview.html}
                  title={`Preview: ${a.title}`}
                  className="block h-[280px] w-full rounded-md border bg-white"
                  testId="hootie-confirm-preview"
                />
              )}
              {r && !r.ok && <p className="text-xs text-destructive">{r.text}</p>}
              {r?.ok && r.card && renderAfter?.(r.card)}
            </li>
          );
        })}
      </ul>
      {phase.at === "cancelled" && <p className="mt-2 text-xs text-muted-foreground">Cancelled. Nothing changed.</p>}
      {phase.at === "failed" && <p className="mt-2 text-xs text-destructive">{phase.message}</p>}
      {phase.at === "arming" && (
        <p className="mt-3 text-xs text-destructive" data-testid="hootie-confirm-arming">
          {accessOnly
            ? "Press once more to change who can see it. It takes effect at once."
            : "This removes something. It can't be undone from here."}
        </p>
      )}
      {!settled && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {phase.at === "arming" ? (
            <Button size="sm" variant="destructive" onClick={() => void go(true)} data-testid="hootie-confirm-strong">
              {accessOnly ? "Yes, change who can see it" : "Yes, remove"}
            </Button>
          ) : (
            <Button
              size="sm"
              variant={removing ? "destructive" : "default"}
              disabled={phase.at === "sending" || chosen.size === 0}
              onClick={() => (removing ? setPhase({ at: "arming" }) : void go(false))}
              data-testid="hootie-confirm"
            >
              <Check className="mr-1 h-3.5 w-3.5" aria-hidden />
              {many ? `Confirm ${chosen.size}` : "Confirm"}
            </Button>
          )}
          {card.actions.some((a) => a.fields.some((f) => f.editable)) && (
            <Button size="sm" variant="outline" onClick={() => setEditing((e) => !e)} disabled={phase.at === "sending"} data-testid="hootie-confirm-edit">
              <Pencil className="mr-1 h-3.5 w-3.5" aria-hidden />
              {editing ? "Done editing" : "Edit"}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => void cancel()} disabled={phase.at === "sending"} data-testid="hootie-confirm-cancel">
            <X className="mr-1 h-3.5 w-3.5" aria-hidden />
            Cancel
          </Button>
        </div>
      )}
    </section>
  );
}
