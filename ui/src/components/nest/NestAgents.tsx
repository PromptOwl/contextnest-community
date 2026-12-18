/**
 * The nest's agents, on the Collaborators tab (PO-1557): state, who runs it,
 * last contact, and Let go. Writers see it; the hire service decides who may
 * let which agent go, and the button shows only where it would be allowed.
 */
import { useState } from "react";
import { EmptyState } from "../EmptyState";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { letAgentGo, listHired, type HiredAgent } from "../../lib/api";
import { relTime } from "../../lib/dates";
import { contactState } from "../../lib/register-agent";
import { AddAgentDialog } from "../AddAgentDialog";

function stateLine(a: HiredAgent): string {
  if (a.kind !== "key") return a.status === "active" ? "Active" : (a.detail ?? a.status);
  const c = contactState(a.last_used_at, a.hired_at, Date.now());
  return c.kind === "connected" ? `Connected, last contact ${relTime(c.at.toISOString())}` : c.kind === "waiting" ? "Waiting for first contact" : "No contact yet";
}

/** What an agent is here and what it may do (po-1803), beside the Collaborators and Stewards notes. */
export function AgentsNote() {
  return (
    <p className="mt-0.5 space-y-1 text-sm text-muted-foreground" data-testid="nest-agents-note">
      <span className="block">
        <strong className="font-medium text-foreground">Software that works in this nest</strong> — it reads documents,
        answers when someone @mentions it in a channel and drafts changes.
      </span>
      <span className="block">
        An agent added with a key is an editor of this nest only. Its edits go through the same review as a person&rsquo;s,
        and it cannot approve or change who has access. Let go removes its key and its access; what it wrote stays.
      </span>
    </p>
  );
}

export function NestAgents({ nestId, nestName, me, admin }: { nestId: string; nestName: string; me: string; admin: boolean }) {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ["hire", nestId], queryFn: () => listHired(nestId) });
  const [adding, setAdding] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const letGo = async (a: HiredAgent) => {
    try {
      await letAgentGo(nestId, a.kind, a.handle);
      toast.success(`@${a.handle} was let go. Its key no longer works.`);
      void qc.invalidateQueries({ queryKey: ["hire", nestId] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't let the agent go.");
    } finally {
      setConfirming(null);
    }
  };
  const hired = list.data?.hired ?? [];
  return (
    <section aria-label="Agents" className="space-y-3" data-testid="nest-agents-section">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-base font-semibold">Agents</h3>
          <AgentsNote />
        </div>
        <Button size="sm" variant="outline" onClick={() => setAdding(true)} data-testid="nest-agents-add">
          <Plus className="mr-1.5 h-4 w-4" aria-hidden />
          Add an agent
        </Button>
      </div>
      {list.isError ? (
        <p className="text-sm text-muted-foreground">Couldn&rsquo;t load this nest&rsquo;s agents.</p>
      ) : hired.length === 0 ? (
        list.isLoading ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : (
          <EmptyState compact title="Agents read, answer and draft in this nest for you." hint="None yet. Add an agent to give it a name and a key here." testId="empty-nest-agents" />
        )
      ) : (
        <ul className="divide-y rounded-md border">
          {hired.map((a) => {
            const key = `${a.kind}:${a.handle}`;
            // Mirrors the hire service: its hirer, or an owner or admin.
            const mayLetGo = admin || (a.kind === "key" && !!a.hired_by && a.hired_by.toLowerCase() === me.toLowerCase());
            return (
              <li key={key} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm" data-testid="nest-agent-row">
                <div className="min-w-0">
                  <p className="font-medium">@{a.handle}</p>
                  <p className="text-muted-foreground">
                    {stateLine(a)}
                    {a.hired_by ? ` · added by ${a.hired_by}` : ""}
                  </p>
                </div>
                {mayLetGo &&
                  (confirming === key ? (
                    <div className="flex gap-2">
                      <Button size="sm" variant="outline" onClick={() => setConfirming(null)}>
                        Cancel
                      </Button>
                      <Button size="sm" variant="destructive" onClick={() => void letGo(a)}>
                        Let go now
                      </Button>
                    </div>
                  ) : (
                    <Button size="sm" variant="outline" onClick={() => setConfirming(key)}>
                      Let go
                    </Button>
                  ))}
              </li>
            );
          })}
        </ul>
      )}
      <AddAgentDialog open={adding} onOpenChange={(o) => { setAdding(o); if (!o) void qc.invalidateQueries({ queryKey: ["hire", nestId] }); }} nests={[{ id: nestId, name: nestName }]} defaultNest={nestId} />
    </section>
  );
}
