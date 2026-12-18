import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import * as api from "../lib/api";
import { formatServerDate } from "../lib/dates";
import { agentChoices, agentOfChange } from "../lib/my-agent-changes";

const PAGE = 25;

/** My Work → My agents (PO-1699): documents agents changed in my name, in
 *  every nest I still read. Opening a row opens the document. */
export function MyAgentChanges({
  nest,
  onOpen,
}: {
  nest?: string;
  onOpen: (nestId: string, nestName: string, nodeId: string) => void;
}) {
  const [agent, setAgent] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const all = useQuery({
    queryKey: ["me", "agent-changes", nest ?? null, null, 100],
    queryFn: () => api.getMyAgentChanges({ nest, limit: 100 }),
  });
  const page = useQuery({
    queryKey: ["me", "agent-changes", nest ?? null, agent || null, limit],
    queryFn: () => api.getMyAgentChanges({ nest, agent: agent || undefined, limit }),
  });
  const choices = agentChoices(all.data?.items ?? []);
  const items = page.data?.items ?? [];

  if (page.isLoading) return <p className="px-4 py-6 text-sm text-muted-foreground">Loading…</p>;
  if (page.isError) return <p className="px-4 py-6 text-sm text-destructive">Could not load your agents' changes.</p>;
  return (
    <div className="rounded-lg border" data-testid="my-agent-changes">
      <div className="flex items-center gap-2 px-4 py-2 text-sm font-medium">
        Changes your agents made
        <div className="flex-1" />
        {choices.length > 1 && (
          <select
            aria-label="Agent"
            className="rounded border bg-background px-2 py-1 text-xs"
            value={agent}
            onChange={(e) => {
              setAgent(e.target.value);
              setLimit(PAGE);
            }}
          >
            <option value="">All agents</option>
            {choices.map((a) => (
              <option key={a.param} value={a.param}>
                {a.label}
              </option>
            ))}
          </select>
        )}
      </div>
      {items.length === 0 ? (
        <p className="border-t px-4 py-6 text-sm text-muted-foreground">
          No agent has changed a document in your name yet. Connect an agent with your API key, or hire one in a nest.
        </p>
      ) : (
        <div className="divide-y border-t">
          {items.map((i) => (
            <button
              key={i.id}
              type="button"
              onClick={() => onOpen(i.nestId, i.nestName, i.nodeId)}
              className="flex w-full flex-col items-start gap-0.5 px-4 py-2 text-left text-sm hover:bg-muted sm:flex-row sm:items-center sm:gap-3"
            >
              <span className="min-w-0 flex-1 truncate font-medium">{i.title}</span>
              <span className="text-xs text-muted-foreground">
                {agentOfChange(i)?.label} · {i.nestName} · v{i.version} {i.status}
              </span>
              <span className="shrink-0 text-xs text-muted-foreground">{formatServerDate(i.at)}</span>
            </button>
          ))}
        </div>
      )}
      {page.data?.has_more && (
        <div className="border-t px-4 py-1.5 text-center">
          <button type="button" className="text-xs text-primary hover:underline" onClick={() => setLimit((n) => n + PAGE)}>
            Show more
          </button>
        </div>
      )}
    </div>
  );
}
