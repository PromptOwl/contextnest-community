/**
 * One Forget rule (PRD Story 2a/3): what it looks at and how it runs, its
 * record, and three tabs: Runs, Kept (what it looks at again, and when) and
 * Retired (with Restore, or Ask to restore for someone who may not).
 * GET /nests/:id/memory/rules/:rule and its /runs, /kept and /retired lists.
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronLeft } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import * as api from "../../../lib/api";
import { keys } from "../../../lib/queries";
import { lastRunText, money, nextRunText, shortDay } from "./format";

type List = "runs" | "kept" | "retired";

export function RulePage({ nestId, ruleId, onBack, onChanged }: { nestId: string; ruleId: string; onBack: () => void; onChanged: () => void }) {
  const qc = useQueryClient();
  const key = [...keys.nest(nestId), "memory", "rule", ruleId] as const;
  const page = useQuery({ queryKey: key, queryFn: () => api.getMemoryRule(nestId, ruleId), retry: false });
  const [tab, setTab] = useState<List>("runs");
  const list = useQuery({ queryKey: [...key, tab], queryFn: () => api.getMemoryRuleList(nestId, ruleId, tab), retry: false });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: key });
    onChanged();
  };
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

  const rule = page.data?.rule as api.MemoryRuleRow | undefined;
  return (
    <div className="space-y-4" data-testid="memory-rule-page">
      <Button variant="ghost" size="sm" onClick={onBack} className="-ml-2">
        <ChevronLeft className="mr-1 h-4 w-4" aria-hidden />
        Memory
      </Button>
      {page.isError && (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm">
          <span>{(page.error as Error)?.message || "This rule couldn't load."}</span>
          <Button variant="outline" size="sm" onClick={() => void page.refetch()}>
            Retry
          </Button>
        </div>
      )}
      {page.isPending && <div className="h-24 animate-pulse rounded-lg bg-muted" aria-hidden />}
      {rule && (
        <>
          <div className="space-y-1">
            <h3 className="text-lg font-semibold">{rule.name}</h3>
            <p className="text-sm text-muted-foreground">{String(page.data.rule.owner_line ?? "")}</p>
            {(rule.state_lines ?? []).map((l) => (
              <p key={l} className="text-sm">
                {l}
              </p>
            ))}
          </div>
          <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
            <Fact label="Looks at" value={String(rule.looks_at ?? "–")} />
            <Fact label="Due when" value={String(rule.due_when ?? "–")} />
            <Fact label="Cadence" value={String(rule.cadence ?? "–")} />
            <Fact label="Next run" value={nextRunText(rule)} />
            <Fact label="Last run" value={lastRunText(rule)} />
            <Fact label="Cost this month" value={money(rule.cost_this_month_usd)} />
            <Fact label="Approved all time" value={rule.approved_display ?? "–"} />
            <Fact label="Backlog" value={rule.backlog_display ?? "–"} />
          </dl>
          {Array.isArray(page.data.autopilot_record?.lines) && page.data.autopilot_record.lines.length > 0 && (
            <div className="rounded-lg border p-3 text-sm">
              <p className="font-medium">Approve always</p>
              {page.data.autopilot_record.lines.map((l: string) => (
                <p key={l} className="text-muted-foreground">
                  {l}
                </p>
              ))}
              {rule.can_set_autopilot === true && (
                <Button size="sm" variant="outline" className="mt-2" onClick={() => void act("Saved", () => api.setMemoryAutopilot(nestId, ruleId, !(rule.autopilot as { on?: boolean } | undefined)?.on))}>
                  {(rule.autopilot as { on?: boolean } | undefined)?.on ? "Turn off Approve always" : "Turn on Approve always"}
                </Button>
              )}
            </div>
          )}
          <div className="flex flex-wrap gap-2">
            {rule.state === "paused" ? (
              <Button size="sm" variant="outline" disabled={rule.can_pause === false} title={typeof rule.pause_disabled_reason === "string" ? rule.pause_disabled_reason : undefined} onClick={() => void act("Resumed", () => api.memoryRuleAction(nestId, ruleId, "resume"))}>
                Resume
              </Button>
            ) : (
              <Button size="sm" variant="outline" disabled={rule.can_pause === false} title={typeof rule.pause_disabled_reason === "string" ? rule.pause_disabled_reason : undefined} onClick={() => void act("Paused", () => api.memoryRuleAction(nestId, ruleId, "pause"))}>
                Pause
              </Button>
            )}
            <Button size="sm" variant="outline" disabled={rule.can_run === false} title={typeof rule.run_disabled_reason === "string" ? rule.run_disabled_reason : undefined} onClick={() => void act("Run started", () => api.memoryRuleAction(nestId, ruleId, "run"))}>
              Run now
            </Button>
            {rule.can_edit === true && (
              <Button size="sm" variant="ghost" onClick={() => void act("Rule removed. Its notes stay as they are.", async () => { await api.memoryRuleAction(nestId, ruleId, "remove"); onBack(); })}>
                Remove rule
              </Button>
            )}
          </div>
        </>
      )}
      <Tabs value={tab} onValueChange={(v) => setTab(v as List)}>
        <TabsList>
          <TabsTrigger value="runs">Runs</TabsTrigger>
          <TabsTrigger value="kept">Kept</TabsTrigger>
          <TabsTrigger value="retired">Retired</TabsTrigger>
        </TabsList>
        {(["runs", "kept", "retired"] as List[]).map((t) => (
          <TabsContent key={t} value={t} className="mt-3 text-sm">
            {list.isPending ? (
              <div className="h-16 animate-pulse rounded bg-muted" aria-hidden />
            ) : list.isError ? (
              <p role="alert" className="text-destructive">
                Couldn't load this list.{" "}
                <button type="button" className="underline" onClick={() => void list.refetch()}>
                  Retry
                </button>
              </p>
            ) : (
              <ListRows tab={t} data={list.data} nestId={nestId} act={act} />
            )}
          </TabsContent>
        ))}
      </Tabs>
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-2">
      <dt className="text-muted-foreground">{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function ListRows({ tab, data, nestId, act }: { tab: List; data: any; nestId: string; act: (label: string, fn: () => Promise<unknown>) => Promise<void> }) {
  if (tab === "runs") {
    const runs: any[] = data?.runs ?? [];
    if (!runs.length) return <p className="text-muted-foreground">No runs yet.</p>;
    return (
      <ul className="space-y-1">
        {runs.map((r, i) => (
          <li key={`${r.at}-${i}`}>
            <span className="text-muted-foreground">{shortDay(r.at)}</span> · {r.text ?? r.line ?? r.status}
          </li>
        ))}
      </ul>
    );
  }
  if (tab === "kept") {
    const kept: any[] = data?.kept ?? [];
    if (!kept.length) return <p className="text-muted-foreground">Nothing kept yet. A kept note is looked at again later.</p>;
    return (
      <ul className="space-y-1">
        {kept.map((k) => (
          <li key={k.node_id}>
            “{k.title}” · <span className="text-muted-foreground">{k.next_look_text}</span>
            {k.reason ? <span className="text-muted-foreground"> · {k.reason}</span> : null}
          </li>
        ))}
      </ul>
    );
  }
  const retired: any[] = data?.retired ?? [];
  if (!retired.length) return <p className="text-muted-foreground">Nothing retired yet. A retired note is archived, never deleted, and can be restored.</p>;
  return (
    <ul className="space-y-2">
      {retired.map((r) => (
        <li key={`${r.node_id}-${r.retired_at}`} className="flex flex-wrap items-center justify-between gap-2 rounded-md border p-2">
          <span>
            “{r.title}” · <span className="text-muted-foreground">{r.status_line}</span>
          </span>
          {r.action === "Restore" && (
            <Button size="sm" variant="outline" onClick={() => void act("Restored", () => api.restoreRetiredNote(nestId, r.node_id))}>
              Restore
            </Button>
          )}
          {r.action === "Ask to restore" && (
            <Button size="sm" variant="outline" onClick={() => void act("Asked the owner and admins", () => api.askRestoreRetiredNote(nestId, r.node_id))}>
              Ask to restore
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}
