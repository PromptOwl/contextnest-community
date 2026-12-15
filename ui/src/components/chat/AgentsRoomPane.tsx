/**
 * Chat > Agents (Agents room, PO-1655): agent threads across the nests the
 * person can read, quiet by default. Each row says who asked and which agents
 * took it, in order ("Dana → Hootie → Deal desk"), where, and how it stands;
 * the steps are one click away; Open goes to the thread, where the person
 * follows it, replies, or stops an agent. Each nest's room is its
 * #agents-room channel.
 */
import { useState } from "react";
import { EmptyState } from "../EmptyState";
import { Bot, CheckCircle2, ChevronRight, Loader2, PauseCircle, Square } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { AgentThread, AgentWork, AgentsRoom } from "../../lib/api";
import { relTime } from "../../lib/dates";
import { channelLabel } from "../../lib/channels";
import { stepsLabel } from "./AgentWork";
import { KeepCurrentHealth } from "./KeepCurrentHealth";

const STATUS = {
  working: { icon: Loader2, label: "Working", spin: true },
  done: { icon: CheckCircle2, label: "Done", spin: false },
  paused: { icon: PauseCircle, label: "Paused: back-and-forth limit", spin: false },
  stopped: { icon: Square, label: "Stopped", spin: false },
} as const;

/** "Dana → Hootie → Deal desk": who asked, then each agent in the order it took the work. */
export function chain(t: Pick<AgentThread, "asked_by" | "agents">): string {
  return [t.asked_by.split(",")[0], ...t.agents.map((a) => a.name)].filter(Boolean).join(" → ");
}

function Steps({ runs }: { runs: AgentWork[] }) {
  const withSteps = runs.filter((r) => r.steps.length || r.status === "stopped");
  if (withSteps.length === 0) return <p className="mt-1 text-xs text-muted-foreground">The steps are on each answer in the thread.</p>;
  return (
    <div className="mt-1.5 space-y-1.5" data-testid="agents-room-steps">
      {withSteps.map((r) => (
        <div key={r.id}>
          <p className="text-xs font-medium">
            {r.agent_name}
            {r.stopped_by && <span className="font-normal text-muted-foreground"> · stopped by {r.stopped_by}</span>}
          </p>
          <ol className="border-l pl-3">
            {r.steps.map((s, i) => (
              <li key={i} className="text-xs text-muted-foreground">
                {s.text || s.tool}
              </li>
            ))}
          </ol>
        </div>
      ))}
    </div>
  );
}

function ThreadRow({ t, showNest, onOpen }: { t: AgentThread; showNest: boolean; onOpen: () => void }) {
  const [open, setOpen] = useState(false);
  const st = STATUS[t.status];
  const steps = t.runs.reduce((n, r) => n + r.steps.length, 0) || t.steps;
  return (
    <li className="flex items-start gap-3 px-4 py-3" data-testid="agents-room-thread">
      <st.icon className={cn("mt-1 h-4 w-4 shrink-0 text-muted-foreground", st.spin && "animate-spin")} aria-label={st.label} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{chain(t)}</p>
        <p className="truncate text-sm text-muted-foreground">{t.task}</p>
        <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
          <ChevronRight className={cn("h-3 w-3 transition-transform", open && "rotate-90")} aria-hidden />
          {st.label} · {stepsLabel(steps)}
          {t.handoffs.length > 0 && ` · ${t.handoffs.length} handoff${t.handoffs.length === 1 ? "" : "s"}`}
          {" · "}
          {showNest ? `${t.nest_name}, ` : ""}
          {t.channel ? channelLabel({ name: t.channel, private: t.channel_private }) : t.kind === "conversation" ? "direct message" : "document comment"} · {relTime(t.last_at)}
        </button>
        {open && (
          <>
            {t.handoffs.map((h, i) => (
              <p key={i} className="mt-1 text-xs text-muted-foreground">
                {h.from} → @{h.to}
                {h.note ? `: ${h.note}` : ""}
              </p>
            ))}
            {t.paused.length > 0 && <p className="mt-1 text-xs text-muted-foreground">Held back: {t.paused.map((h) => `@${h}`).join(", ")}</p>}
            <Steps runs={t.runs} />
          </>
        )}
      </div>
      <Button size="sm" variant={t.status === "working" ? "default" : "outline"} onClick={onOpen} data-testid="agents-room-open">
        Open
      </Button>
    </li>
  );
}

export function AgentsRoomPane({
  room,
  loading,
  error,
  onRetry,
  scope,
  onOpenThread,
  onOpenRoom,
}: {
  room: AgentsRoom | null;
  loading: boolean;
  error: boolean;
  onRetry: () => void;
  /** "all" or one nest id. */
  scope: string;
  onOpenThread: (t: AgentThread) => void;
  onOpenRoom: (nestId: string, nestName: string, make: boolean) => void;
}) {
  if (error)
    return (
      <p className="text-sm text-muted-foreground">
        Couldn&rsquo;t load the agents.{" "}
        <button type="button" className="text-primary underline" onClick={onRetry}>
          Retry
        </button>
      </p>
    );
  if (!room) return <p className="text-sm text-muted-foreground">{loading ? "Loading…" : "Agents are not on here."}</p>;
  const inScope = <T extends { nest_id: string | null }>(x: T) => scope === "all" || !x.nest_id || x.nest_id === scope;
  const rooms = room.rooms.filter(inScope).filter((r) => r.exists || r.can_create);
  const threads = room.threads.filter(inScope);
  const mine = room.runs.filter(inScope);
  const many = new Set(room.threads.map((t) => t.nest_id)).size > 1 && scope === "all";
  const health = (room.health ?? []).filter(inScope);
  return (
    <div className="max-w-3xl space-y-5" data-testid="agents-room">
      {health.map((h) => (
        <KeepCurrentHealth key={h.nest_id} health={h} showNest={health.length > 1 || many} />
      ))}
      {rooms.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          {rooms.map((r) => (
            <Button key={r.nest_id} size="sm" variant="outline" onClick={() => onOpenRoom(r.nest_id, r.nest_name, !r.exists)} data-testid="agents-room-room">
              <Bot className="mr-1.5 h-3.5 w-3.5" aria-hidden />
              {r.exists ? "" : "Start "}
              {rooms.length > 1 ? `${r.nest_name} room` : "Agents room"}
            </Button>
          ))}
        </div>
      )}
      {threads.length === 0 && mine.length === 0 ? (
        <EmptyState
          compact
          title="This is where agents' work in your nests shows up."
          hint="No agent has worked here yet. In a room, tag two agents in one message, for example @hootie and a nest agent, and watch them hand off."
          testId="empty-agents-room"
        />
      ) : (
        <ul className="divide-y rounded-lg border">
          {threads.map((t) => (
            <ThreadRow key={t.thread_id} t={t} showNest={many} onOpen={() => onOpenThread(t)} />
          ))}
          {mine.map((r) => (
            <li key={r.id} className="flex items-start gap-3 px-4 py-3" data-testid="agents-room-helper">
              <Bot className="mt-1 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">Hootie → {r.agent_name}</p>
                <p className="text-xs text-muted-foreground">
                  A helper for your question · {r.status === "running" ? "working" : r.status} · {stepsLabel(r.steps.length)}
                </p>
                <Steps runs={[r]} />
                {r.result && <p className="mt-1 line-clamp-3 text-xs text-muted-foreground">{r.result}</p>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
