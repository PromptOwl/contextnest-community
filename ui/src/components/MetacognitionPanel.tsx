/**
 * Setup → Agents that keep it current (was Workflows → Agents until PO-1635): metacognition agents (CU-wdqcq041jm).
 *
 * An agent document the SERVER runs as a persona, on the nest's model key. It
 * reads inside the folders you give it, and every change it wants is filed as
 * a proposal for a reviewer — it never publishes. Owners and admins only:
 * configure one, run it now, and see what each run cost and did. Scheduling is the ordinary
 * Activity → Schedules row; the full step-by-step trace is the Run tab.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { Loader2, Play, Pencil, Trash2, Plus, Brain, ChevronDown, ChevronRight, Settings2 } from "lucide-react";
import {
  listMetacognitionAgents,
  saveMetacognitionAgent,
  deleteMetacognitionAgent,
  runMetacognitionAgent,
  listNodesMeta,
  listRuns,
  type MetacognitionAgent,
  type MetacognitionTrace,
  unusableVerdict,
  type RunSummary,
} from "../lib/api";
import { formatServerDate } from "../lib/dates";
import { AgentActivity } from "./AgentActivity";
import { emptyForm, formFromConfig, summarize, type FormState } from "../lib/metacognition-form";
import { MetacognitionForm } from "./MetacognitionForm";
import { KeepCurrentSetup } from "./KeepCurrentSetup";
import { Button } from "./ui/button";
import { Badge } from "./ui/badge";
import { useAuth } from "../auth/AuthContext";

/** A glyph, never an image: a remote image URL would be fetched by every
 *  reviewer's browser that shows the persona. */
function Avatar({ avatar, name }: { avatar: string | null; name: string }) {
  const glyph = avatar && !avatar.includes("://") ? avatar : null;
  return (
    <span className="h-7 w-7 rounded-full bg-violet-100 dark:bg-violet-950 text-violet-700 dark:text-violet-300 flex items-center justify-center text-sm shrink-0">
      {glyph || name.slice(0, 1).toUpperCase()}
    </span>
  );
}

/**
 * The agent document a row runs, by title — never its node path (a row read
 * "runs agents/nest-agent" beside one that read "runs Pricing watch"). A
 * document the list does not carry reads as its last path segment in words.
 * Null when it is named like the agent, so the row says the name once.
 */
export function agentDocLabel(nodeId: string, personaName: string, docs: Array<{ id: string; title: string }>): string | null {
  const slug = nodeId.split("/").pop() ?? nodeId;
  const words = slug.replace(/\.md$/i, "").replace(/[-_]+/g, " ").trim();
  const title = docs.find((d) => d.id === nodeId)?.title?.trim() || (words ? words.charAt(0).toUpperCase() + words.slice(1) : nodeId);
  return title.toLowerCase() === personaName.trim().toLowerCase() ? null : title;
}

const tokens = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

/** One line of what a run did and cost. */
export function RunCost({ trace }: { trace: MetacognitionTrace | null | undefined }) {
  if (!trace) return null;
  if (trace.skipped) return <span className="text-muted-foreground">Skipped: {trace.skipped}</span>;
  const u = trace.usage;
  const total = u ? u.input_tokens + u.output_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens : 0;
  return (
    <span className="text-muted-foreground" data-testid="metacognition-run-cost">
      {trace.proposals ?? 0} proposal{trace.proposals === 1 ? "" : "s"} ·{" "}
      {trace.notifications ? `${trace.notifications} notification${trace.notifications === 1 ? "" : "s"} · ` : ""}
      {tokens(total)} tokens
      {typeof trace.est_cost_usd === "number" ? ` · ~$${trace.est_cost_usd.toFixed(3)}` : ""} ·{" "}
      {trace.billing === "own_key" ? "your key (not billed by PromptOwl)" : "PromptOwl credits"}
      {trace.stopped_by && trace.stopped_by !== "end_turn" ? ` · stopped: ${trace.stopped_by.replace(/_/g, " ")}` : ""}
    </span>
  );
}

/** What a Slack listener row says instead of the generic settings, which don't apply to it. */
export function ManagedBySlack({ managed, canOpenSetup }: { managed: NonNullable<MetacognitionAgent["managed_by"]>; canOpenSetup: boolean }) {
  return (
    <div className="pl-9 text-xs text-muted-foreground" data-testid="metacognition-managed">
      {managed.status === "active" ? "Listens" : "Paused"} in {managed.channel ? `#${managed.channel}` : "a Slack conversation"}.{" "}
      {managed.folders.length
        ? `Proposes into ${managed.folders.map((f) => (f === "/" ? "the top level" : f)).join(", ")}.`
        : "It has no folders yet, so it proposes nothing: add starter folders in Slack setup."}{" "}
      {canOpenSetup ? (
        <>
          <a href="/control-room?section=agents" className="text-primary underline underline-offset-2">
            Update its settings
          </a>{" "}
          ·{" "}
          <a href="/control-room?section=setup" className="text-primary underline underline-offset-2">
            Change it in Control room → Setup
          </a>
        </>
      ) : (
        "A server admin can change it in Control room → Setup."
      )}
    </div>
  );
}

/** Shown to nest owners and admins only (WorkflowsView gates the tab). */
export function MetacognitionPanel({
  nestId,
  onOpenRun,
  embedded,
}: {
  nestId: string;
  /** Open a run's trace (Workflows → Run). */
  onOpenRun?: (runId: string) => void;
  /** Inside Setup (PO-1635), whose section already says what agents do: no long intro. */
  embedded?: boolean;
}) {
  const { isAdmin, authMode } = useAuth();
  const [agents, setAgents] = useState<MetacognitionAgent[]>([]);
  const [agentDocs, setAgentDocs] = useState<Array<{ id: string; title: string }>>([]);
  // Every document's title, so a row names the document it runs whatever its type.
  const [docTitles, setDocTitles] = useState<Array<{ id: string; title: string }>>([]);
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  // The setup form, when open: a new setup (prefilled from the document) or
  // an existing agent's saved config.
  const [draft, setDraft] = useState<{ form: FormState; isNew: boolean } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // The one-screen setup (PO-1558): a new agent (agentId null) or an existing one.
  const [setup, setSetup] = useState<{ agentId: string | null } | null>(null);
  // Which agents have their activity history open.
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (id: string) =>
    setOpen((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const load = useCallback(async () => {
    try {
      const [a, n, r] = await Promise.all([
        listMetacognitionAgents(nestId),
        listNodesMeta(nestId).then((x) => x.nodes).catch(() => []),
        listRuns(nestId, undefined, 100).catch(() => [] as RunSummary[]),
      ]);
      setAgents(a);
      setAgentDocs(n.filter((d: any) => d.type === "agent").map((d: any) => ({ id: d.id, title: d.title })));
      setDocTitles(n.map((d: any) => ({ id: d.id, title: d.title })));
      setRuns(r);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load agents");
    } finally {
      setLoading(false);
    }
  }, [nestId]);

  useEffect(() => {
    void load();
  }, [load]);

  // A run in flight finishes on its own; poll while any is.
  const anyRunning = runs.some((r) => r.status === "running" && agents.some((a) => a.node_id === r.agent_node));
  useEffect(() => {
    if (!anyRunning) return;
    const t = setInterval(() => void load(), 2500);
    return () => clearInterval(t);
  }, [anyRunning, load]);

  const unconfigured = useMemo(
    () => agentDocs.filter((d) => !agents.some((a) => a.node_id === d.id)),
    [agentDocs, agents],
  );

  return (
    <div className="space-y-4" data-testid="metacognition-panel">
      {!embedded && <p className="text-sm text-muted-foreground">
        A metacognition agent is an agent document this server runs for you, under its own name. It reads
        the folders you give it, checks its feeds and MCP tools, looks back at how its earlier proposals were
        judged, and <b>proposes</b> fixes — every change goes to a reviewer, nothing is published by the
        agent. Runs use PromptOwl credits, or your own key if you've added one. Set one up, with how often it
        runs, on one screen.
      </p>}

      {error && (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">
          {error}
        </div>
      )}

      {!setup && !draft && (
        <Button size="sm" onClick={() => setSetup({ agentId: null })} data-testid="keep-current-open">
          <Plus className="h-3.5 w-3.5 mr-1" /> Set up an agent that keeps this nest current
        </Button>
      )}

      {setup && (
        <KeepCurrentSetup
          key={setup.agentId ?? "new"}
          nestId={nestId}
          agentId={setup.agentId}
          onSaved={() => void load()}
          onClose={() => {
            setSetup(null);
            void load();
          }}
          onMoreSettings={async (nodeId) => {
            const all = await listMetacognitionAgents(nestId).catch(() => agents);
            const a = all.find((x) => x.node_id === nodeId);
            setSetup(null);
            // No settings saved yet (a set-up that stopped halfway): the full form finishes it.
            if (a) setDraft({ form: formFromConfig(a.node_id, a.enabled, a), isNew: false });
            else setDraft({ form: emptyForm(nodeId, agentDocs.find((d) => d.id === nodeId)?.title ?? nodeId), isNew: true });
            void load();
          }}
        />
      )}

      {setup ? null : loading ? (
        <div className="py-8 text-center text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin inline" />
        </div>
      ) : agents.length === 0 && !draft ? (
        <div className="rounded-lg border border-dashed p-6 text-center">
          <Brain className="h-6 w-6 text-muted-foreground/50 mx-auto mb-2" />
          <p className="text-sm font-medium mb-1">No metacognition agents yet</p>
          <p className="text-xs text-muted-foreground">
            {agentDocs.length
              ? "Set one up above, or turn one of this nest's agent documents into one below."
              : "Set one up above: say what to keep current and how often, on one screen."}
          </p>
        </div>
      ) : (
        <div className="rounded-lg border divide-y">
          {agents.map((a) => {
            const found = runs.find((r) => r.agent_node === a.node_id);
            const last = found && unusableVerdict(found) ? { ...found, status: "failed" as const } : found;
            return (
              <div key={a.node_id} className="px-3 py-2.5 space-y-1" data-testid="metacognition-agent-row">
                {/* Name and what it does on the left, wrapping inside its own
                    column; the actions stay together on the right (mock frame
                    5), and only a phone puts them, as one group, below. */}
                <div className="flex flex-wrap items-start gap-2 text-sm sm:flex-nowrap">
                  <Avatar avatar={a.persona.avatar} name={a.persona.name} />
                  <div className="min-w-[10rem] flex-1">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="min-w-0 font-medium [overflow-wrap:anywhere]" data-testid="metacognition-agent-name">{a.persona.name}</span>
                      {a.managed_by ? (
                        <Badge variant="secondary" className="text-[10px] shrink-0">
                          Managed by Slack
                        </Badge>
                      ) : (
                        !a.enabled && (
                          <Badge variant="outline" className="text-[10px]">
                            off
                          </Badge>
                        )
                      )}
                    </div>
                    {!a.managed_by && (
                      <div className="text-xs text-muted-foreground [overflow-wrap:anywhere]" title={summarize(a)}>
                        {(() => {
                          const doc = agentDocLabel(a.node_id, a.persona.name, docTitles);
                          return doc ? <span title={a.node_id}>Runs {doc} · </span> : null;
                        })()}
                        reads {a.scope.read.length ? a.scope.read.join(", ") : "everything"} · proposes in{" "}
                        {a.scope.propose[0] === "*" ? "what it reads" : a.scope.propose.length ? a.scope.propose.join(", ") : "nothing (proposals off)"}
                      </div>
                    )}
                  </div>
                  {/* max-w-full + flex-wrap: on a phone the five actions are
                      wider than the row, so they wrap instead of running off
                      the screen. */}
                  <div className="ml-auto flex max-w-full shrink-0 flex-wrap items-center gap-1" data-testid="metacognition-agent-actions">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-7 text-xs shrink-0"
                      onClick={() => toggle(a.node_id)}
                      aria-expanded={open.has(a.node_id)}
                      data-testid="metacognition-activity-toggle"
                    >
                      {open.has(a.node_id) ? (
                        <ChevronDown className="h-3.5 w-3.5 mr-1" />
                      ) : (
                        <ChevronRight className="h-3.5 w-3.5 mr-1" />
                      )}
                      Activity
                    </Button>
                    {!a.managed_by && (
                      <>
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-7 text-xs shrink-0"
                          disabled={!a.enabled || busy === a.node_id || last?.status === "running"}
                          onClick={async () => {
                            setBusy(a.node_id);
                            try {
                              await runMetacognitionAgent(nestId, a.node_id);
                              await load();
                            } catch (err) {
                              setError(err instanceof Error ? err.message : "Could not start the run");
                            } finally {
                              setBusy(null);
                            }
                          }}
                          data-testid="metacognition-run-now"
                        >
                          {busy === a.node_id || last?.status === "running" ? (
                            <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />
                          ) : (
                            <Play className="h-3.5 w-3.5 mr-1" />
                          )}
                          {last?.status === "running" ? "Running" : "Run now"}
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-7 text-xs shrink-0"
                          onClick={() => {
                            setDraft(null);
                            setSetup({ agentId: a.node_id });
                          }}
                          data-testid="keep-current-row-open"
                        >
                          <Settings2 className="h-3.5 w-3.5 mr-1" /> Instructions and schedule
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 shrink-0"
                          title="Edit"
                          onClick={() => setDraft({ form: formFromConfig(a.node_id, a.enabled, a), isNew: false })}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 text-muted-foreground hover:text-destructive shrink-0"
                          title="Stop it being a metacognition agent (the document stays)"
                          onClick={async () => {
                            await deleteMetacognitionAgent(nestId, a.node_id);
                            await load();
                          }}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </>
                    )}
                  </div>
                </div>
                {a.managed_by && <ManagedBySlack managed={a.managed_by} canOpenSetup={isAdmin && authMode !== "open"} />}
                {last && (
                  <div className="pl-9 text-xs space-y-0.5">
                    <div>
                      <Badge
                        variant={last.status === "succeeded" ? "default" : last.status === "running" ? "secondary" : "destructive"}
                        className="text-[10px] mr-1.5"
                      >
                        {last.status === "cancelled" && (last.trace as MetacognitionTrace | null)?.skipped ? "skipped" : last.status}
                      </Badge>
                      <span className="text-muted-foreground mr-1.5">{formatServerDate(last.started_at)}</span>
                      <RunCost trace={last.trace as MetacognitionTrace | null} />
                    </div>
                    {last.trace?.error && (
                      <div className="text-destructive" data-testid="metacognition-run-error">
                        {last.trace.error}
                      </div>
                    )}
                    {(last.trace as MetacognitionTrace | null)?.summary && (
                      <div className="text-muted-foreground line-clamp-2" data-testid="metacognition-run-summary">
                        {(last.trace as MetacognitionTrace).summary}
                      </div>
                    )}
                  </div>
                )}
                {open.has(a.node_id) && (
                  <div className="pl-9 pt-2 pb-1">
                    <AgentActivity
                      nestId={nestId}
                      nodeId={a.node_id}
                      onOpenRun={onOpenRun}
                      refreshKey={`${last?.id ?? ""}:${last?.status ?? ""}`}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {!draft && !setup && unconfigured.length > 0 && (
        <Button
          variant="outline"
          size="sm"
          onClick={() => setDraft({ form: emptyForm(unconfigured[0].id, unconfigured[0].title), isNew: true })}
          data-testid="metacognition-add"
        >
          <Plus className="h-3.5 w-3.5 mr-1" /> Make an agent document a metacognition agent
        </Button>
      )}

      {draft && (
        <MetacognitionForm
          nestId={nestId}
          initial={draft.form}
          isNew={draft.isNew}
          agentDocs={draft.isNew ? unconfigured : agentDocs}
          onSaved={() => {
            setDraft(null);
            void load();
          }}
          onCancel={() => setDraft(null)}
        />
      )}
    </div>
  );
}
