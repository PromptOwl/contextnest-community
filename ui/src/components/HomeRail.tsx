/**
 * The Home rail (PO-1628, One nest shape story 4; mock frame 1), top to
 * bottom: My tasks, Needs your decision, Apps, Pinned nests. PO-1634 adds
 * Pinned (documents pinned to my Home, as list rows) between Apps and Pinned
 * nests, drawn only when there is one. PO-2033 ends the rail with a link to the
 * PromptOwl website, whatever the state of the sections above it.
 *
 * My tasks and Needs your decision are one read, `GET /me/work?sections=
 * assigned,decisions` (MCP: context_my_work with the same sections), so
 * every row is one the viewer may read and decide. Apps are the Home app pins
 * (HomeApps). Pinned nests are the viewer's nest pins from `GET /nests`, each
 * with its unread chat ("N new") and the decisions above that sit in it
 * ("N to decide"). An empty section says so in one line.
 *
 * HomeRailView draws; HomeRail reads and acts.
 */
import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ExternalLink, FileText, GitBranch, KeyRound, Trash2 } from "lucide-react";
import { cn } from "@/lib/utils";
import * as api from "../lib/api";
import { useAppNav } from "../lib/app-nav";
import { useAuth } from "../auth/AuthContext";
import { keys, reads } from "../lib/queries";
import { setTaskDone } from "../lib/task-done";
import { localToday } from "../lib/board-tasks";
import {
  decisionRows,
  dueLabel,
  pinnedNestRows,
  railTasks,
  RAIL_DECISIONS_SHOWN,
  RAIL_EMPTY,
  RAIL_TASKS_SHOWN,
  type DecisionRow,
  type PinnedNestRow,
} from "../lib/home-rail";
import { useChatSummary } from "./chat/ChatEntry";
import { HomeApps } from "./HomeApps";
import { Button } from "./ui/button";
import { PinnedDocList } from "./nest/DocPins";

export const DUE_TONE = {
  late: "bg-red-50 text-red-700",
  soon: "bg-amber-50 text-amber-700",
  later: "bg-muted text-muted-foreground",
} as const;

const KIND_ICON = { review: FileText, external_edit: GitBranch, deletion: Trash2, access: KeyRound } as const;

/** A nest's square in Pinned nests: its initial on one of a few calm colors. */
const NEST_SWATCHES = ["bg-teal-700", "bg-violet-600", "bg-orange-700", "bg-sky-700", "bg-rose-700", "bg-emerald-700"];
const swatchOf = (id: string) => NEST_SWATCHES[[...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % NEST_SWATCHES.length];

function Section({ title, count, countTestId, action, children, testId }: { title: string; count?: number; countTestId?: string; action?: { label: string; run: () => void }; children: ReactNode; testId: string }) {
  return (
    <section className="space-y-2" aria-label={title} data-testid={testId}>
      <div className="flex items-center gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {!!count && (
          <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-xs font-semibold text-primary-foreground" data-testid={countTestId}>{count}</span>
        )}
        {action && (
          <button type="button" onClick={action.run} className="ml-auto rounded-sm text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {action.label}
          </button>
        )}
      </div>
      {children}
    </section>
  );
}

const Empty = ({ text }: { text: string }) => <p className="text-sm text-muted-foreground">{text}</p>;

export interface HomeRailViewProps {
  today: string;
  loading: boolean;
  error: boolean;
  tasks: api.AssignedItem[];
  decisions: DecisionRow[];
  /** What waits on a decision, however many rows `decisions` holds: the
   *  section's count (each nest's Stream count, summed). */
  decisionTotal: number;
  pinned: PinnedNestRow[];
  /** The Apps section's body (HomeApps); null draws the empty line. */
  apps: ReactNode;
  /** Documents pinned to my Home (PO-1634): rows under Pinned. */
  pinnedDocs?: api.HomeDocument[];
  onOpenPinnedDoc?: (d: api.HomeDocument) => void;
  onUnpinDoc?: (d: api.HomeDocument) => void;
  markingDone: string | null;
  onOpenTask: (t: api.AssignedItem) => void;
  onMarkDone: (t: api.AssignedItem) => void;
  onOpenDecision: (d: DecisionRow) => void;
  onOpenNest: (n: PinnedNestRow) => void;
  onAllTasks: () => void;
  onAllNests: () => void;
  onRetry: () => void;
}

export function HomeRailView(p: HomeRailViewProps) {
  const failed = (
    <p className="text-sm text-muted-foreground">
      Couldn&apos;t load this.{" "}
      <button type="button" className="text-primary underline" onClick={p.onRetry}>
        Retry
      </button>
    </p>
  );
  const shownTasks = p.tasks.slice(0, RAIL_TASKS_SHOWN);
  const shownDecisions = p.decisions.slice(0, RAIL_DECISIONS_SHOWN);
  return (
    <div className="space-y-6 p-4" data-testid="home-rail">
      <Section title="My tasks" testId="home-rail-tasks" count={p.tasks.length} countTestId="home-rail-tasks-count" action={{ label: "All", run: p.onAllTasks }}>
        {p.error ? failed : p.loading ? <Empty text="Loading…" /> : p.tasks.length === 0 ? <Empty text={RAIL_EMPTY.tasks} /> : (
          <ul className="divide-y">
            {shownTasks.map((t) => {
              const due = dueLabel(t.due, p.today);
              const id = `${t.nest_id}:${t.node_id}`;
              return (
                <li key={id} className="flex items-start gap-2.5 py-2" data-testid="home-rail-task">
                  <input
                    type="checkbox"
                    className="mt-0.5 h-4 w-4 shrink-0 rounded border-input accent-primary"
                    aria-label={`Mark ${t.title} done`}
                    disabled={p.markingDone === id}
                    checked={false}
                    onChange={() => p.onMarkDone(t)}
                  />
                  <button type="button" onClick={() => p.onOpenTask(t)} className="min-w-0 flex-1 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" title={`Open ${t.title} on ${t.nest_name}'s board`}>
                    <span className="block truncate text-sm hover:underline">{t.title}</span>
                    <span className="block truncate text-xs text-muted-foreground">{t.nest_name} · Board</span>
                  </button>
                  {due && <span className={cn("shrink-0 rounded px-1.5 py-0.5 text-xs font-semibold", DUE_TONE[due.tone])}>{due.text}</span>}
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <Section title="Needs your decision" testId="home-rail-decisions" count={p.decisionTotal} countTestId="home-rail-decisions-count">
        {p.error ? failed : p.loading ? <Empty text="Loading…" /> : p.decisions.length === 0 ? <Empty text={RAIL_EMPTY.decisions} /> : (
          <ul className="space-y-2">
            {shownDecisions.map((d) => {
              const Icon = KIND_ICON[d.kind];
              return (
                <li key={d.key}>
                  <button type="button" onClick={() => p.onOpenDecision(d)} className="flex w-full items-start gap-2.5 rounded-lg border bg-background px-3 py-2.5 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" data-testid="home-rail-decision" title={`Open ${d.nest_name}'s Stream`}>
                    <Icon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm">{d.title}</span>
                      <span className="block truncate text-xs text-muted-foreground">{d.sub}</span>
                    </span>
                  </button>
                </li>
              );
            })}
            {p.decisionTotal > shownDecisions.length && (
              <li className="text-xs text-muted-foreground">{p.decisionTotal - shownDecisions.length} more in each nest&apos;s Stream</li>
            )}
          </ul>
        )}
      </Section>

      <Section title="Apps" testId="home-rail-apps">
        {p.apps ?? <Empty text={RAIL_EMPTY.apps} />}
      </Section>

      {!!p.pinnedDocs?.length && (
        <Section title="Pinned" testId="home-rail-pinned-docs">
          <PinnedDocList
            rows={p.pinnedDocs.map((d) => ({
              key: `${d.nest_id}:${d.node_id}`,
              testId: "home-rail-pinned-doc",
              title: d.title,
              sub: d.nest_name,
              hint: "Pinned to your Home",
              onOpen: () => p.onOpenPinnedDoc?.(d),
              onUnpin: p.onUnpinDoc ? () => p.onUnpinDoc!(d) : undefined,
              unpinLabel: `Unpin ${d.title} from my Home`,
            }))}
          />
        </Section>
      )}

      <Section title="Pinned nests" testId="home-rail-pinned" action={{ label: "All nests", run: p.onAllNests }}>
        {p.pinned.length === 0 ? <Empty text={RAIL_EMPTY.pinned} /> : (
          <ul className="space-y-0.5">
            {p.pinned.map((n) => (
              <li key={n.id}>
                <button type="button" onClick={() => p.onOpenNest(n)} className="flex h-10 w-full items-center gap-2.5 rounded-md px-1 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" data-testid="home-rail-nest" title={`Open ${n.name}`}>
                  <span className={cn("flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-xs font-semibold text-white", swatchOf(n.id))} aria-hidden>
                    {n.name.trim().charAt(0).toUpperCase() || "N"}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-sm">{n.name}</span>
                  {n.newCount > 0 && <span className="shrink-0 rounded bg-blue-50 px-1.5 py-0.5 text-xs font-semibold text-blue-700">{n.newCount} new</span>}
                  {n.decideCount > 0 && <span className="shrink-0 rounded bg-orange-50 px-1.5 py-0.5 text-xs font-semibold text-orange-700">{n.decideCount} to decide</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Button asChild variant="outline" className="w-full">
        <a href="https://promptowl.ai" target="_blank" rel="noopener noreferrer" aria-label="Visit PromptOwl (opens in a new tab)" data-testid="home-rail-visit-promptowl">
          Visit PromptOwl
          <ExternalLink className="ml-1.5 h-3.5 w-3.5" aria-hidden />
        </a>
      </Button>
    </div>
  );
}

/** The rail's one read of the viewer's work: their tasks and what waits on
 *  their decision. The rail and its count both draw from it. */
function useRailWork() {
  const work = useQuery(reads.homeRail());
  const tasks = railTasks(work.data?.assigned);
  const decisions = decisionRows(work.data?.decisions);
  // The count is the server's total, never the rows read (recording 07).
  const decisionTotal = work.data?.decisions_total ?? decisions.length;
  return { work, tasks, decisions, decisionTotal, decisionsByNest: work.data?.decisions_by_nest };
}

/** How much waits in the rail (tasks and decisions), for the button that
 *  opens it where the rail is a sheet. Nothing while there is nothing. */
export function HomeRailCount() {
  const { tasks, decisionTotal } = useRailWork();
  const n = tasks.length + decisionTotal;
  if (!n) return null;
  return (
    <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-xs font-semibold text-primary-foreground" data-testid="home-rail-count">
      {n}
    </span>
  );
}

/** Where a task or a decision opens — the rail's rows and Hootie's plate
 *  card (HootieCard.tsx) open the same places. */
export function useHomeOpeners() {
  const nav = useAppNav();
  return {
    openTask: (t: Pick<api.AssignedItem, "nest_id" | "nest_name" | "node_id">) =>
      nav.openTask ? nav.openTask(t.nest_id, t.nest_name, t.node_id) : nav.openReview(t.nest_id, t.nest_name, t.node_id),
    // Every decision is made in its nest's Stream, on every server.
    openDecision: (d: DecisionRow) => nav.openNestTab?.(d.nest_id, d.nest_name, "stream"),
  };
}

export function HomeRail() {
  const nav = useAppNav();
  const qc = useQueryClient();
  const { docPinsEnabled } = useAuth();
  const { work, tasks, decisions, decisionTotal, decisionsByNest } = useRailWork();
  const homePins = useQuery({ ...reads.homeApps(), enabled: docPinsEnabled });
  const open = useHomeOpeners();
  const nests = useQuery(reads.nestList());
  const chat = useChatSummary();
  const pinned = pinnedNestRows(nests.data?.nests ?? [], chat.data, decisionsByNest);
  const nestRow = (id: string) => (nests.data?.nests ?? []).find((n: any) => n.id === id) as any;
  const [markingDone, setMarkingDone] = useState<string | null>(null);

  const markDone = async (t: api.AssignedItem) => {
    const id = `${t.nest_id}:${t.node_id}`;
    setMarkingDone(id);
    try {
      await setTaskDone(qc, t.nest_id, t.node_id, true);
      toast.success(`Done: ${t.title}`);
    } catch (e: any) {
      toast.error(e?.message || "Could not mark the task done");
    } finally {
      setMarkingDone(null);
      void qc.invalidateQueries({ queryKey: keys.myWorkAll() });
    }
  };

  return (
    <HomeRailView
      today={localToday()}
      loading={work.isLoading}
      error={work.isError}
      tasks={tasks}
      decisions={decisions}
      decisionTotal={decisionTotal}
      pinned={pinned}
      apps={<HomeApps nests={nests.data?.nests ?? []} variant="rail" />}
      pinnedDocs={docPinsEnabled ? homePins.data?.documents : undefined}
      onOpenPinnedDoc={(d) => nav.openReview(d.nest_id, d.nest_name, d.node_id)}
      onUnpinDoc={(d) => {
        api.unpinDoc(d.nest_id, d.node_id, "user").catch((e: any) => toast.error(e?.message || "Couldn't unpin"));
      }}
      markingDone={markingDone}
      onOpenTask={open.openTask}
      onMarkDone={(t) => void markDone(t)}
      onOpenDecision={open.openDecision}
      onOpenNest={(n) => {
        const row = nestRow(n.id);
        nav.openNest(n.id, n.name, !!(row?.is_owner ?? row?.permission === "owner"), false);
      }}
      onAllTasks={() => nav.openPage?.("my-work", { section: "tasks" })}
      onAllNests={() => nav.openPage?.("nests")}
      onRetry={() => void work.refetch()}
    />
  );
}
