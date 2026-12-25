/**
 * An agent's work on a message, quiet by default (Agents room, PO-1655):
 *
 *   AgentSteps    "3 steps" under an agent's answer; one click lists each tool
 *                 it called, as the server's own status line.
 *   PausedNote    the back-and-forth limit held an agent back: said, not silent.
 *   WorkingLine   agents working in this thread now: who, how far, Stop.
 *                 Redirect is Stop, then a reply that tags the agent.
 *   ProposalLine  a change an agent proposed: Approve or Reject in place,
 *                 through the review path Stream uses (the server decides who may).
 */
import { useState } from "react";
import { ChevronRight, Loader2, PauseCircle, Square } from "lucide-react";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import * as api from "../../lib/api";
import type { AgentStep, AgentWork } from "../../lib/api";

export function stepsLabel(n: number): string {
  return `${n} step${n === 1 ? "" : "s"}`;
}

function StepList({ steps }: { steps: AgentStep[] }) {
  return (
    <ol className="mt-1 space-y-0.5 border-l pl-3" data-testid="agent-steps-list">
      {steps.map((s, i) => (
        <li key={`${s.at}-${i}`} className="text-xs text-muted-foreground">
          <span className="text-foreground">{s.text || s.tool}</span>
        </li>
      ))}
    </ol>
  );
}

export function AgentSteps({ steps }: { steps: AgentStep[] | undefined }) {
  const [open, setOpen] = useState(false);
  if (!steps?.length) return null;
  return (
    <div className="mt-1" data-testid="agent-steps">
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
        <ChevronRight className={cn("h-3 w-3 transition-transform", open && "rotate-90")} aria-hidden />
        {stepsLabel(steps.length)}
      </button>
      {open && <StepList steps={steps} />}
    </div>
  );
}

export function PausedNote({ handles }: { handles: string[] | undefined }) {
  if (!handles?.length) return null;
  return (
    <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground" data-testid="agent-paused">
      <PauseCircle className="h-3.5 w-3.5" aria-hidden />
      Paused: back-and-forth limit ({handles.map((h) => `@${h}`).join(", ")})
    </p>
  );
}

export function WorkingLine({ work, canStop, onStop }: { work: AgentWork[]; canStop: boolean; onStop: () => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const live = work.filter((w) => w.status === "running");
  if (live.length === 0) return null;
  const steps = live.flatMap((w) => w.steps);
  const who = live.map((w) => w.agent_name).join(" and ");
  return (
    <div className="mt-1.5 rounded-md border bg-muted/30 px-2.5 py-1.5" data-testid="agent-working">
      <div className="flex items-center gap-2 text-xs">
        <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" aria-hidden />
        <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="min-w-0 flex-1 truncate text-left text-muted-foreground hover:text-foreground">
          <span className="font-medium text-foreground">{who}</span> working · {stepsLabel(steps.length)}
          {steps.length > 0 && !open && <span> · {steps[steps.length - 1].text}</span>}
        </button>
        {canStop && (
          <button
            type="button"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await onStop();
                toast.success("Stopped. Reply with @ and the agent's name to redirect it.");
              } catch (e) {
                toast.error((e as Error | undefined)?.message || "Could not stop it");
              } finally {
                setBusy(false);
              }
            }}
            className="flex items-center gap-1 rounded px-1.5 py-0.5 font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
            data-testid="agent-stop"
          >
            <Square className="h-3 w-3" aria-hidden /> Stop
          </button>
        )}
      </div>
      {open && steps.length > 0 && <StepList steps={steps} />}
    </div>
  );
}

export function ProposalLine({ nestId, proposal, onDecided }: { nestId: string; proposal: api.AgentProposal | undefined; onDecided?: () => void }) {
  const [status, setStatus] = useState(proposal?.status ?? "pending");
  const [busy, setBusy] = useState(false);
  if (!proposal?.node_id || !proposal.review_id) return null;
  const decide = async (approve: boolean) => {
    setBusy(true);
    try {
      if (approve) await api.approveNode(nestId, proposal.node_id!, undefined, proposal.version ?? undefined);
      else await api.rejectNode(nestId, proposal.node_id!, "Rejected in chat", "reject");
      setStatus(approve ? "approved" : "rejected");
      onDecided?.();
    } catch (e) {
      toast.error((e as Error | undefined)?.message || "Could not decide it");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground" data-testid="agent-proposal">
      <span className="min-w-0 truncate">Proposed: {proposal.title || "a change"}</span>
      {status === "pending" ? (
        <>
          <button type="button" disabled={busy} onClick={() => void decide(true)} className="rounded px-1.5 py-0.5 font-medium text-foreground hover:bg-muted">
            Approve
          </button>
          <button type="button" disabled={busy} onClick={() => void decide(false)} className="rounded px-1.5 py-0.5 font-medium hover:bg-muted">
            Reject
          </button>
        </>
      ) : (
        <span className="capitalize">{status}</span>
      )}
    </div>
  );
}
