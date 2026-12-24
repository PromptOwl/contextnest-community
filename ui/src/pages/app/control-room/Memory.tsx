/**
 * Control room › Memory (PRD Story 4): every nest's Learn and Forget rules
 * in one table, for superadmins, with the strip summed over the rows shown.
 * Read only: deciding happens in the nest, by its reviewers (EX-4.7).
 * GET /control-room/memory?filter=all|learn|forget|attention.
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import * as api from "../../../lib/api";
import { lastRunText, money, nextRunText, ownerName } from "../../nest/memory/format";

const FILTERS = [
  { id: "all", label: "All" },
  { id: "learn", label: "Learn" },
  { id: "forget", label: "Forget" },
  { id: "attention", label: "Needs attention" },
] as const;
const COLUMNS = ["Nest", "Rule", "Owner", "Last run", "Next run", "Proposals this month", "Approved all time", "Cost this month", "Backlog"];

const HIDDEN_COPY = "Reasons and note titles are hidden: you're not a member of this private nest.";
const VISIBILITY: Record<string, string> = { private: "Private", org: "Organization", public: "Public" };
const firstName = (name: unknown) => (typeof name === "string" && name ? name.split(" ")[0] : "the owner");

/** Rows in order, with a nest you're not a member of gathered under one header (EX-4.2). */
function groups(rows: api.MemoryRuleRow[]): Array<{ head: api.MemoryRuleRow | null; rows: api.MemoryRuleRow[] }> {
  const out: Array<{ head: api.MemoryRuleRow | null; rows: api.MemoryRuleRow[] }> = [];
  for (const r of rows) {
    const last = out[out.length - 1];
    if (r.metadata_only === true) {
      if (last?.head && last.head.nest_id === r.nest_id) last.rows.push(r);
      else out.push({ head: r, rows: [r] });
    } else if (last && !last.head) last.rows.push(r);
    else out.push({ head: null, rows: [r] });
  }
  return out;
}

/** "<Nest> · Private · metadata only", with one "Ask <owner> for access" for the group. */
function GroupHead({ row, span }: { row: api.MemoryRuleRow; span: number }) {
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <tr className="border-t bg-muted/20" data-testid="control-room-memory-group">
      <td colSpan={span} className="px-3 py-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-medium">
            {String(row.nest)} · {VISIBILITY[String(row.nest_visibility ?? "private")] ?? "Private"} · metadata only
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={busy || asked}
            onClick={async () => {
              setBusy(true);
              try {
                const r = await api.askMemoryAccess(String(row.nest_id));
                setAsked(true);
                toast.success(r.text);
              } catch (err) {
                toast.error((err as Error).message || "That didn't go through. Nothing was changed.");
              } finally {
                setBusy(false);
              }
            }}
          >
            {asked ? "Asked" : `Ask ${firstName(row.nest_owner)} for access`}
          </Button>
        </div>
      </td>
    </tr>
  );
}

export function MemoryTab() {
  const [filter, setFilter] = useState<(typeof FILTERS)[number]["id"]>("all");
  const q = useQuery({ queryKey: ["control-room", "memory", filter], queryFn: () => api.getControlRoomMemory(filter === "all" ? undefined : filter), retry: false });
  const [open, setOpen] = useState<string | null>(null);
  const rows = q.data?.rows ?? [];
  const strip = (q.data?.strip ?? {}) as Record<string, unknown>;
  return (
    <div className="space-y-4" data-testid="control-room-memory">
      <div className="flex flex-wrap gap-1" role="group" aria-label="Filter rules">
        {FILTERS.map((f) => (
          <Button key={f.id} size="sm" variant={filter === f.id ? "secondary" : "ghost"} onClick={() => setFilter(f.id)} aria-pressed={filter === f.id}>
            {f.label}
            {filter === f.id && q.data ? ` · ${q.data.total}` : ""}
          </Button>
        ))}
      </div>
      {q.data && (
        <div className="grid gap-2 rounded-lg border p-3 text-sm sm:grid-cols-2" data-testid="control-room-memory-strip">
          <div>Memory AI cost this month {money(Number(strip.cost_this_month_usd ?? strip.costThisMonth ?? 0))}</div>
          <div>Approved this month, all nests · {String(strip.approved_text ?? strip.approved_display ?? "–")}</div>
        </div>
      )}
      {q.isError && (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-lg border border-destructive/40 bg-destructive/5 p-3 text-sm" data-testid="control-room-memory-error">
          <span>Memory couldn't load.</span>
          <Button variant="outline" size="sm" onClick={() => void q.refetch()}>
            Retry
          </Button>
        </div>
      )}
      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full text-sm" data-testid="control-room-memory-table">
          <thead className="bg-muted/40 text-left text-xs text-muted-foreground">
            <tr>
              {COLUMNS.map((c) => (
                <th key={c} scope="col" className="px-3 py-2 font-medium">
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {q.isPending &&
              [0, 1, 2].map((i) => (
                <tr key={i} data-testid="memory-skeleton-row" aria-hidden>
                  {COLUMNS.map((c) => (
                    <td key={c} className="px-3 py-3">
                      <div className="h-3 w-full max-w-[7rem] animate-pulse rounded bg-muted" />
                    </td>
                  ))}
                </tr>
              ))}
            {groups(rows).map(({ head, rows: groupRows }) => [
              head && <GroupHead key={`head:${head.nest_id}`} row={head} span={COLUMNS.length} />,
              ...groupRows.map((r) => {
              const key = `${r.nest_id}:${r.rule_id ?? r.id}`;
              return (
                <tr key={key} data-testid="control-room-memory-row" className={cn("border-t align-top", open === key && "bg-muted/30")}>
                  <td className="px-3 py-2">{String(r.nest ?? "–")}</td>
                  <td className="px-3 py-2">
                    <button type="button" className="text-left font-medium underline-offset-2 hover:underline" onClick={() => setOpen(open === key ? null : key)} aria-expanded={open === key}>
                      {String(r.rule ?? r.name)}
                    </button>
                    {(r.state_lines ?? []).map((l) => (
                      <p key={l} className="text-xs text-muted-foreground">
                        {l}
                      </p>
                    ))}
                    {open === key && (
                      <div className="mt-1 space-y-1 text-xs">
                        {r.metadata_only === true && <p className="text-muted-foreground">{HIDDEN_COPY}</p>}
                        {typeof r.reason === "string" && <p className="text-muted-foreground">{r.reason}</p>}
                        {typeof r.open_url === "string" && (
                          <a href={r.open_url} className="text-primary underline-offset-2 hover:underline">
                            Open
                          </a>
                        )}
                      </div>
                    )}
                  </td>
                  <td className="px-3 py-2">{ownerName(r)}</td>
                  <td className="px-3 py-2 text-muted-foreground">{lastRunText(r)}</td>
                  <td className="px-3 py-2 text-muted-foreground">{nextRunText(r)}</td>
                  <td className="px-3 py-2">{r.proposals_this_month ?? "–"}</td>
                  <td className="px-3 py-2">{r.approved_display ?? "–"}</td>
                  <td className="px-3 py-2">{money(r.cost_this_month_usd)}</td>
                  <td className="px-3 py-2 text-muted-foreground">{r.backlog_display ?? "–"}</td>
                </tr>
              );
            }),
            ])}
          </tbody>
        </table>
      </div>
      {q.data && rows.length === 0 && <p className="text-sm text-muted-foreground">No Learn or Forget rules in any nest yet.</p>}
    </div>
  );
}
