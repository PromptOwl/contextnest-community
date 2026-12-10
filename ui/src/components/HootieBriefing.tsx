/**
 * Hootie speaks first on Home (PO-1654; One nest shape EX-21, EX-22; mock
 * frame 1): the paragraph, then one card of what waits on you and what
 * changed since your last visit. Every line opens its source, says why it is
 * yours, and carries its action: Decide (a decision), Reassign (a task: asks
 * Hootie about the task by its id, so the change lands on the one confirm
 * card), Later (snooze until tomorrow).
 *
 * The lines come from POST /hootie/briefing (src/hootie/briefing.ts), built
 * from the person's own reads; the wording of each line is a document in the
 * Hootie system nest. Nothing here decides what the person may see.
 *
 * New rows that reach the rail's existing read while Home is open become a
 * short card at the end of the chat (HomeNudges): no polling of its own.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Clock, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { openBriefing, type Briefing, type BriefLine, type HootieNode, type NodeRef } from "@/lib/api";
import { stepAsk } from "../../../src/hootie/briefing-types";
import { reads } from "@/lib/queries";
import { decisionRows, railTasks } from "@/lib/home-rail";
import type { DecisionRow } from "@/lib/home-rail";
import { HootieAnswerMarkdown } from "./HootieAnswer";
import { useHomeOpeners } from "./HomeRail";

type Colleague = { email: string; name: string | null; nests: Array<{ id: string; name: string }> };

/** The lines as citations, so `[[title]]` in the paragraph opens its source. */
export const briefingCitations = (b: Pick<Briefing, "waiting" | "changed">): HootieNode[] =>
  [...b.waiting, ...b.changed].map((l) => ({ id: l.node_id, title: l.title, nest_id: l.nest_id, nest_name: l.nest_name, type: l.kind === "task" ? "task" : "document", tags: [] }));

/** A decision line as the rail's row, so it opens where the rail opens it. */
export const decisionRowOf = (l: BriefLine): DecisionRow => ({
  key: l.id,
  kind: (l.ref?.decision ?? "review") as DecisionRow["kind"],
  nest_id: l.nest_id,
  nest_name: l.nest_name,
  node_id: l.node_id,
  title: l.title,
  sub: l.why,
  at: l.at ?? "",
});

/** The document a step is about: its id goes to Hootie, its title only to
 *  the person's own screen (PO-1706). */
export type StepAbout = { ref: NodeRef; title: string };

/** Reassign as the person's message: fixed words and the task's id. The
 *  title is someone else's text, so it is never part of what is sent. */
export const reassignAsk = (l: BriefLine, to: Colleague): { text: string; about: StepAbout } => ({
  text: stepAsk("reassign", to.email),
  about: { ref: { action: "reassign", nest_id: l.nest_id, node_id: l.node_id }, title: l.title },
});

export interface BriefingViewProps {
  name: string;
  logo: string;
  briefing: Briefing;
  colleagues: Colleague[];
  onOpen: (l: BriefLine) => void;
  onDecide: (l: BriefLine) => void;
  onReassign: (l: BriefLine, to: Colleague) => void;
  onSnooze: (l: BriefLine) => void;
  onTurnOff: () => void;
  onOpenNode: (nestId: string, nodeId: string) => void;
}

function Line({ l, colleagues, p }: { l: BriefLine; colleagues: Colleague[]; p: BriefingViewProps }) {
  const inNest = colleagues.filter((c) => c.nests.some((n) => n.id === l.nest_id));
  return (
    <li className="group flex items-center gap-2 py-1.5" data-testid="hootie-brief-line">
      <button
        type="button"
        onClick={() => p.onOpen(l)}
        title={`Open ${l.title} · ${l.nest_name}`}
        className="min-w-0 flex-1 text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="block truncate text-sm">
          {l.new && <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full bg-primary align-middle" aria-label="new" />}
          {l.title}
        </span>
        <span className="block truncate text-[11px] text-muted-foreground" data-testid="hootie-brief-why">
          {l.why} · {l.nest_name}
        </span>
      </button>
      {l.actions.includes("decide") && (
        <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={() => p.onDecide(l)} data-testid="hootie-brief-decide">
          Decide
        </Button>
      )}
      {l.actions.includes("reassign") && inNest.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="sm" variant="outline" className="h-7 px-2 text-xs" data-testid="hootie-brief-reassign">
              Reassign
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {inNest.map((c) => (
              <DropdownMenuItem key={c.email} onSelect={() => p.onReassign(l, c)}>
                {c.name ?? c.email}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {l.actions.includes("snooze") && (
        <button
          type="button"
          onClick={() => p.onSnooze(l)}
          aria-label={`Later: hide ${l.title} until tomorrow`}
          title="Later (until tomorrow)"
          className="rounded p-1 text-muted-foreground opacity-60 hover:bg-muted hover:opacity-100 focus-visible:opacity-100"
          data-testid="hootie-brief-snooze"
        >
          <Clock className="h-3.5 w-3.5" />
        </button>
      )}
    </li>
  );
}

/** Hootie's first message on Home: pure, for tests. */
export function BriefingView(p: BriefingViewProps) {
  const b = p.briefing;
  const waiting = b.waiting;
  const more = b.changed_total - b.changed.length;
  return (
    <div className="flex items-start gap-2" data-testid="hootie-briefing">
      <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full border bg-background shadow-sm">
        <img src={p.logo} alt="" referrerPolicy="no-referrer" className="h-[18px] w-[18px] object-contain" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="rounded-2xl rounded-tl-md border bg-background px-3.5 py-2.5 text-sm shadow-sm" data-testid="hootie-brief-summary">
          {b.summary ? (
            <div className="prose prose-sm dark:prose-invert max-w-none [&>*:first-child]:mt-0 [&>*:last-child]:mb-0">
              <HootieAnswerMarkdown content={b.summary} cited={briefingCitations(b)} nestId="" onOpenNode={p.onOpenNode} />
            </div>
          ) : (
            <span className="text-muted-foreground">Here is what changed and what waits on you.</span>
          )}
        </div>
        {(waiting.length > 0 || b.changed.length > 0) && (
          <section className="mt-2 rounded-xl border border-primary/15 bg-primary/[0.03] px-3.5 py-3" aria-label="Your briefing" data-testid="hootie-brief-card">
            {waiting.length > 0 && (
              <>
                <h3 className="text-sm font-semibold">Waiting on you · {waiting.length}</h3>
                <ul className="divide-y divide-dashed">{waiting.map((l) => <Line key={l.id} l={l} colleagues={p.colleagues} p={p} />)}</ul>
              </>
            )}
            {b.changed.length > 0 && (
              <>
                <h3 className={cn("text-sm font-semibold", waiting.length > 0 && "mt-3")}>Changed since your last visit · {b.changed_total}</h3>
                <ul className="divide-y divide-dashed">{b.changed.map((l) => <Line key={l.id} l={l} colleagues={p.colleagues} p={p} />)}</ul>
                {more > 0 && <p className="mt-1 text-xs text-muted-foreground">{more} more in Stream</p>}
              </>
            )}
          </section>
        )}
        <button type="button" onClick={p.onTurnOff} className="mt-1 text-[11px] text-muted-foreground hover:text-foreground hover:underline" data-testid="hootie-brief-off">
          Don&apos;t brief me on Home
        </button>
      </div>
    </div>
  );
}

/**
 * Asks once per Home open (the event: the person opened Home), then keeps
 * the answer. `onState` tells the panel whether Hootie spoke first and which
 * rows it already named (for the nudges).
 */
export function HomeBriefing({
  name,
  logo,
  onAsk,
  onOpenNode,
  onState,
}: {
  name: string;
  logo: string;
  onAsk: (text: string, about?: StepAbout) => void;
  onOpenNode: (nestId: string, nodeId: string) => void;
  onState: (s: { on: boolean | null; known: Set<string> }) => void;
}) {
  const open = useHomeOpeners();
  const [b, setB] = useState<Briefing | null>(null);
  // Off for this person (their choice, or the admin's default): Home keeps a
  // quiet way back on, so the one switch works both ways (FIX-1654).
  const [off, setOff] = useState(false);
  const asked = useRef(false);
  const { data: people } = useQuery({ ...reads.homePeople(), retry: false });
  const apply = (r: Briefing | { proactive: false }) => {
    if (!("waiting" in r)) {
      setB(null);
      setOff(true);
      onState({ on: false, known: new Set() });
      return;
    }
    setOff(false);
    setB(r);
    onState({ on: true, known: new Set([...r.waiting, ...r.changed].map((l) => `${l.nest_id}:${l.node_id}`)) });
  };
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    openBriefing()
      .then(apply)
      .catch(() => onState({ on: false, known: new Set() }));
    // Once per mount: opening Home is the event.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!b) return off ? <BriefingOff onTurnOn={() => void openBriefing({ proactive: true }).then(apply).catch(() => undefined)} /> : null;
  return (
    <BriefingView
      name={name}
      logo={logo}
      briefing={b}
      colleagues={people?.people ?? []}
      onOpenNode={onOpenNode}
      onOpen={(l) => (l.kind === "decision" || l.kind === "external" ? open.openDecision(decisionRowOf(l)) : l.kind === "task" ? open.openTask(l) : onOpenNode(l.nest_id, l.node_id))}
      onDecide={(l) => open.openDecision(decisionRowOf(l))}
      onReassign={(l, c) => {
        const r = reassignAsk(l, c);
        onAsk(r.text, r.about);
      }}
      onSnooze={(l) => void openBriefing({ snooze: { nest_id: l.nest_id, line_id: l.id } }).then(apply).catch(() => undefined)}
      onTurnOff={() => void openBriefing({ proactive: false }).then(apply).catch(() => undefined)}
    />
  );
}

/** Briefing off: one quiet line on Home to turn it back on (FIX-1654). */
export function BriefingOff({ onTurnOn }: { onTurnOn: () => void }) {
  return (
    <button type="button" onClick={onTurnOn} className="text-[11px] text-muted-foreground hover:text-foreground hover:underline" data-testid="hootie-brief-on">
      Brief me on Home
    </button>
  );
}

/**
 * Event cards (PO-1654): a decision or a task that reached the rail's own
 * read after Hootie spoke, as one short card at the end of the chat. The
 * rail re-reads on its existing schedule; nothing here asks the server.
 */
export function HomeNudges({ known, onOpenNode: _onOpenNode }: { known: Set<string>; onOpenNode: (nestId: string, nodeId: string) => void }) {
  const open = useHomeOpeners();
  const { data } = useQuery(reads.homeRail());
  const [dismissed, setDismissed] = useState<Set<string>>(() => new Set());
  const rows = useMemo(() => {
    const decisions = decisionRows(data?.items, data?.external).map((d) => ({ key: `${d.nest_id}:${d.node_id}`, title: d.title, sub: d.sub, nest: d.nest_name, open: () => open.openDecision(d), label: "Decide" }));
    const tasks = railTasks(data?.assigned).map((t) => ({ key: `${t.nest_id}:${t.node_id}`, title: t.title, sub: "Assigned to you", nest: t.nest_name, open: () => open.openTask(t), label: "Open" }));
    return [...decisions, ...tasks].filter((r) => !known.has(r.key) && !dismissed.has(r.key));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data, known, dismissed]);
  if (rows.length === 0) return null;
  return (
    <section className="ml-9 mt-4 rounded-xl border bg-background px-3.5 py-2.5 shadow-sm" aria-label="New since Hootie spoke" data-testid="hootie-nudges">
      <ul className="divide-y divide-dashed">
        {rows.map((r) => (
          <li key={r.key} className="flex items-center gap-2 py-1.5" data-testid="hootie-nudge">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm">{r.title}</span>
              <span className="block truncate text-[11px] text-muted-foreground">
                New · {r.sub} · {r.nest}
              </span>
            </span>
            <Button size="sm" variant="outline" className="h-7 px-2 text-xs" onClick={r.open}>
              {r.label}
            </Button>
            <button type="button" aria-label={`Dismiss ${r.title}`} className="rounded p-1 text-muted-foreground hover:bg-muted" onClick={() => setDismissed((s) => new Set(s).add(r.key))}>
              <X className="h-3.5 w-3.5" />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
