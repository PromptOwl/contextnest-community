/**
 * Setup › Memory (PRD Story 1): what keeps this nest current (Learn) and what
 * retires notes from it (Forget), with the strip above both tables.
 *
 * One read, GET /nests/:id/memory. Loading draws both tables' headers with
 * three skeleton rows each and no empty copy (EX-1.1). A failed refresh keeps
 * the last good rows, greyed and marked stale with their actions off, under
 * an error callout with Retry (EX-1.7). A failed first load shows only the
 * callout (EX-1.8). Never blank. The last good answer is kept for this tab
 * (sessionStorage), so a reload that fails still shows what was there.
 *
 * Every action calls the same routes MCP uses; the server decides who may do
 * what (`can_*` on each row).
 */
import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import * as api from "../../../lib/api";
import { keys } from "../../../lib/queries";
import { hootieOpenEvent } from "../../../lib/hootie-panel";
import { budgetCell, costCell, lastRunText, money, nextRunText, starterName, starterText } from "./format";
import { RulePage } from "./RulePage";
import { ForgetEditor } from "./ForgetEditor";
import { takeMemoryRuleLink } from "./link";

export const memoryKey = (nestId: string) => [...keys.nest(nestId), "memory"] as const;

const LEARN_COLUMNS = ["Rule", "Last run", "Next run", "Proposals this month", "Approved all time", "Cost this month"];
const FORGET_COLUMNS = [...LEARN_COLUMNS, "Backlog"];

const snapshotKey = (nestId: string) => `memory:last:${nestId}`;
function readSnapshot(nestId: string): api.MemoryScreenData | undefined {
  try {
    const raw = sessionStorage.getItem(snapshotKey(nestId));
    return raw ? (JSON.parse(raw) as api.MemoryScreenData) : undefined;
  } catch {
    return undefined;
  }
}
function writeSnapshot(nestId: string, data: api.MemoryScreenData) {
  try {
    sessionStorage.setItem(snapshotKey(nestId), JSON.stringify(data));
  } catch {
    /* storage full or off: the screen still works, only a failed reload shows less */
  }
}

export function MemoryScreen({ nestId, nestName, agentSettings }: { nestId: string; nestName: string; agentSettings?: ReactNode }) {
  const qc = useQueryClient();
  const [ruleId, setRuleId] = useState<string | null>(() => takeMemoryRuleLink(nestId));
  const [adding, setAdding] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const q = useQuery({
    queryKey: memoryKey(nestId),
    queryFn: async () => {
      const data = await api.getMemory(nestId);
      writeSnapshot(nestId, data);
      return data;
    },
    retry: false,
    refetchOnWindowFocus: true,
  });
  const [snapshot] = useState(() => readSnapshot(nestId));
  const data = q.data ?? (q.isError ? snapshot : undefined);
  const stale = q.isError && !!data;
  const loading = q.isPending && !data;
  const refresh = () => void qc.invalidateQueries({ queryKey: memoryKey(nestId) });

  // A superadmin who isn't a member (EX-1.26): who to ask, and where the rules' metadata is. Never a Retry that can't work.
  const denied = q.isError ? ((q.error as api.ApiError | null)?.body as Record<string, unknown> | undefined) : undefined;
  if (q.isError && (q.error as api.ApiError | null)?.status === 403 && denied?.error === "not_a_member") {
    return <NoAccess nestId={nestId} nestName={String(denied.nest_name ?? nestName)} ownerName={typeof denied.owner_name === "string" ? denied.owner_name : null} alreadyAsked={denied.asked === true} />;
  }

  if (ruleId) {
    return (
      <div data-testid="memory-page">
        <RulePage nestId={nestId} ruleId={ruleId} onBack={() => setRuleId(null)} onChanged={refresh} />
      </div>
    );
  }

  const settings = data?.settings;
  const manager = !!settings?.can_change_budget;
  const act = async (label: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
      toast.success(label);
    } catch (err) {
      toast.error((err as Error).message || "That didn't go through. Nothing was changed.");
    } finally {
      refresh();
    }
  };

  return (
    <div className="space-y-5" data-testid="memory-page">
      {q.isError && (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm" data-testid="memory-error">
          <span>{data ? "Memory couldn't refresh. These rows are from the last load." : "Memory couldn't load."}</span>
          <Button variant="outline" size="sm" onClick={() => void q.refetch()}>
            Retry
          </Button>
        </div>
      )}

      {settings && (
        <div className="grid gap-2 rounded-lg border p-3 text-sm sm:grid-cols-2" data-testid="memory-strip">
          <div data-testid="memory-strip-cost">{costCell(settings)}</div>
          <div data-testid="memory-strip-budget">{budgetCell(settings)}</div>
          {settings.callout && <p className="text-muted-foreground sm:col-span-2">{settings.callout}</p>}
        </div>
      )}

      {(loading || data) && (
        <section className="space-y-2" aria-label="Learn rules">
          <h3 className="text-sm font-semibold">Learn · what keeps this nest current</h3>
          {data && data.learn.length === 0 ? (
            <div className="rounded-lg border border-dashed p-4 text-sm" data-testid="memory-learn-empty">
              {manager ? (
                <>
                  <p className="font-medium">Nothing is learning into this nest yet</p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button size="sm" onClick={() => setSettingsOpen(true)}>
                      Add a Learn rule
                    </Button>
                    <Button size="sm" variant="outline" onClick={() => window.dispatchEvent(hootieOpenEvent(`Suggest a Learn rule that keeps ${nestName} current.`))}>
                      Ask Hootie to suggest one
                    </Button>
                  </div>
                </>
              ) : (
                <p>No Learn rules yet. {settings?.owner_name ?? "The owner"} owns this nest and can add one.</p>
              )}
            </div>
          ) : (
            <RuleTable testId="memory-learn-table" columns={LEARN_COLUMNS} rows={data?.learn} loading={loading} stale={stale} onOpen={() => setSettingsOpen(true)} onAct={(r, a) =>
              // A distill or a keep-current agent, paused in place (service.pauseLearn).
              act(a === "pause" ? "Paused" : "Resumed", () => api.memoryLearnAction(nestId, r.id, a === "pause" ? "pause" : "resume"))
            } />
          )}
        </section>
      )}

      {(loading || data) && (
        <section className="space-y-2" aria-label="Forget rules">
          <h3 className="text-sm font-semibold">Forget · what retires old notes</h3>
          {data && data.forget.length === 0 && !adding ? (
            <div className="rounded-lg border border-dashed p-4 text-sm" data-testid="memory-forget-empty">
              {manager || (data.starters?.length ?? 0) > 0 ? (
                <>
                  <p className="font-medium">Nothing is being forgotten, so agents can still quote old notes</p>
                  <ul className="mt-3 space-y-2">
                    {(data.starters ?? []).map((s) => (
                      <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-2">
                        <span>{starterText(s)}</span>
                        <Button size="sm" variant="outline" onClick={() => window.dispatchEvent(hootieOpenEvent(`Set up with Hootie: ${starterName(s)}`, s.id))}>
                          Set up with Hootie
                        </Button>
                      </li>
                    ))}
                  </ul>
                  <Button size="sm" className="mt-3" onClick={() => setAdding(true)}>
                    Add a Forget rule
                  </Button>
                </>
              ) : (
                <p>No Forget rules yet. Until there is one, old notes stay readable to agents. Ask the owner to add one.</p>
              )}
            </div>
          ) : (
            <>
              <RuleTable
                testId="memory-forget-table"
                columns={FORGET_COLUMNS}
                rows={data?.forget}
                loading={loading}
                stale={stale}
                forget
                onOpen={(r) => setRuleId(r.id)}
                onAct={(r, a) =>
                  act(a === "run" ? "Run started" : a === "pause" ? "Paused" : "Resumed", () => api.memoryRuleAction(nestId, r.id, a))
                }
              />
              {manager && !adding && data && (
                <Button size="sm" variant="outline" onClick={() => setAdding(true)}>
                  Add a Forget rule
                </Button>
              )}
            </>
          )}
          {adding && <ForgetEditor nestId={nestId} onCancel={() => setAdding(false)} onSaved={(id) => { setAdding(false); refresh(); setRuleId(id); }} />}
        </section>
      )}

      {agentSettings && (
        <details open={settingsOpen} onToggle={(e) => setSettingsOpen((e.target as HTMLDetailsElement).open)} className="rounded-lg border p-3 text-sm">
          <summary className="cursor-pointer font-medium">Agent and distill settings</summary>
          <div className="mt-3">{agentSettings}</div>
        </details>
      )}
    </div>
  );
}

function RuleTable({
  testId,
  columns,
  rows,
  loading,
  stale,
  forget,
  onOpen,
  onAct,
}: {
  testId: string;
  columns: string[];
  rows: api.MemoryRuleRow[] | undefined;
  loading: boolean;
  stale: boolean;
  forget?: boolean;
  onOpen: (r: api.MemoryRuleRow) => void;
  onAct: (r: api.MemoryRuleRow, action: "run" | "pause" | "resume") => void;
}) {
  return (
    <div className="overflow-x-auto rounded-lg border">
      <table className="w-full text-sm" data-testid={testId}>
        <thead className="bg-muted/40 text-left text-xs text-muted-foreground">
          <tr>
            {columns.map((c) => (
              <th key={c} scope="col" className="px-3 py-2 font-medium">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {loading
            ? [0, 1, 2].map((i) => (
                <tr key={i} data-testid="memory-skeleton-row" aria-hidden>
                  {columns.map((c) => (
                    <td key={c} className="px-3 py-3">
                      <div className="h-3 w-full max-w-[8rem] animate-pulse rounded bg-muted" />
                    </td>
                  ))}
                </tr>
              ))
            : (rows ?? []).map((r) => <RuleRow key={r.id} r={r} stale={stale} forget={forget} onOpen={onOpen} onAct={onAct} />)}
        </tbody>
      </table>
    </div>
  );
}

function RuleRow({ r, stale, forget, onOpen, onAct }: { r: api.MemoryRuleRow; stale: boolean; forget?: boolean; onOpen: (r: api.MemoryRuleRow) => void; onAct: (r: api.MemoryRuleRow, action: "run" | "pause" | "resume") => void }) {
  const paused = r.state === "paused";
  const canPause = r.can_pause !== false;
  const canRun = r.can_run !== false;
  return (
    <tr data-testid="memory-rule-row" data-stale={stale ? "true" : undefined} className={cn("border-t align-top", stale && "opacity-60")}>
      <td className="px-3 py-2">
        <button type="button" className="text-left font-medium text-primary underline-offset-2 hover:underline" onClick={() => onOpen(r)} disabled={stale}>
          {r.name}
        </button>
        {(r.state_lines ?? []).map((l) => (
          <p key={l} className="text-xs text-muted-foreground">
            {l}
          </p>
        ))}
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {paused ? (
            <Button size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={stale || !canPause} title={typeof r.pause_disabled_reason === "string" ? r.pause_disabled_reason : undefined} onClick={() => onAct(r, "resume")}>
              Resume
            </Button>
          ) : (
            <Button size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={stale || !canPause} title={typeof r.pause_disabled_reason === "string" ? r.pause_disabled_reason : undefined} onClick={() => onAct(r, "pause")}>
              Pause
            </Button>
          )}
          {forget && (
            <Button size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={stale || !canRun} title={typeof r.run_disabled_reason === "string" ? r.run_disabled_reason : undefined} onClick={() => onAct(r, "run")}>
              Run now
            </Button>
          )}
        </div>
      </td>
      <td className="px-3 py-2 text-muted-foreground">{lastRunText(r)}</td>
      <td className="px-3 py-2 text-muted-foreground">{nextRunText(r)}</td>
      <td className="px-3 py-2">{r.proposals_this_month ?? "–"}</td>
      <td className="px-3 py-2">{r.approved_display ?? "–"}</td>
      <td className="px-3 py-2">{money(r.cost_this_month_usd)}</td>
      {forget && <td className="px-3 py-2 text-muted-foreground">{r.backlog_display ?? "–"}</td>}
    </tr>
  );
}

/** Nests asked about in this page session: "Asked" holds even while a refetch is still on its way. */
const askedHere = new Set<string>();

/** Not a member of this nest (a superadmin): ask the owner, or see the metadata in Control room. */
function NoAccess({ nestId, nestName, ownerName, alreadyAsked }: { nestId: string; nestName: string; ownerName: string | null; alreadyAsked: boolean }) {
  const owner = ownerName ?? "the owner";
  // The server says whether an ask is open (`asked` on the 403), so "Asked" survives a refetch or a reload (EX-1.26).
  const [justAsked, setAsked] = useState<string | null>(null);
  const asked = justAsked ?? (alreadyAsked || askedHere.has(nestId) ? `Asked ${owner} for access.` : null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="mx-auto max-w-md space-y-3 py-10 text-center" data-testid="memory-page">
      <div data-testid="memory-no-access" className="space-y-3">
        <h3 className="text-lg font-semibold">You're not a member of {nestName}</h3>
        <p className="text-sm text-muted-foreground">Its rules and notes are for its members. Control room shows the rules' names and spend, without their content.</p>
        <div className="flex flex-wrap justify-center gap-2">
          <Button
            size="sm"
            disabled={busy || !!asked}
            onClick={async () => {
              setBusy(true);
              try {
                const r = await api.askMemoryAccess(nestId);
                askedHere.add(nestId);
                setAsked(r.text);
              } catch (err) {
                toast.error((err as Error).message || "That didn't go through. Nothing was changed.");
              } finally {
                setBusy(false);
              }
            }}
          >
            {asked ? "Asked" : `Ask ${owner} for access`}
          </Button>
          <Button size="sm" variant="outline" asChild>
            <a href="/control-room?section=memory">Open Control room › Memory</a>
          </Button>
        </div>
        {asked && <p className="text-sm text-muted-foreground">{asked}</p>}
      </div>
    </div>
  );
}
