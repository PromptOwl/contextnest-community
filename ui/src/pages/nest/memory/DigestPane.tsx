/**
 * A Forget digest's pane (PRD Story 3). Its row ("Forget digest · <rule> · N
 * lines") is a deletion-request row in My Work's Reviews inbox, counted in
 * Needs your decision (EX-3.1); this is the pane that row opens. Every line starts ticked; Approve archives the ticked notes
 * (Restore brings them back) and keeps the rest. Nothing here removes a note
 * for good.
 *
 * Reads GET /deletion-requests/digests (yours, across nests) and the digest
 * itself; decides with POST /nests/:id/deletion-requests/:id/decide.
 */
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import * as api from "../../../lib/api";
import { keys } from "../../../lib/queries";
import { docHref } from "./link";

export const digestsKey = [...keys.me, "forget-digests"] as const;
const VERDICT: Record<string, string> = { retire: "Retire", refresh: "Refresh", merge: "Merge" };
const NOT_APPROVED = "Couldn't approve. Nothing was changed. Try again.";

export const digestTitle = (d: api.MemoryDigest) => `Forget digest · ${d.rule_name} · ${d.lines.length} ${d.lines.length === 1 ? "line" : "lines"}`;
const tickable = (l: api.MemoryDigestLine) => l.can_tick !== false && !l.withdrawn && !l.outcome;

export function PaneSkeleton() {
  return (
    <div className="space-y-3 rounded-lg border p-4" data-testid="memory-digest-pane">
      <div data-testid="memory-digest-skeleton" className="space-y-3" aria-hidden>
        <div data-testid="memory-digest-skeleton-headline" className="h-4 w-2/3 animate-pulse rounded bg-muted" />
        {[0, 1, 2].map((i) => (
          <div key={i} data-testid="memory-digest-skeleton-line" className="h-10 animate-pulse rounded bg-muted" />
        ))}
      </div>
      <Button size="sm" disabled data-testid="memory-digest-approve">
        Approve
      </Button>
    </div>
  );
}

/** One digest: its lines, ticks and the one decision. */
type Outcome = { line_id: string; node_id: string; outcome: string; text?: string };

/** One merge line: both notes, one excerpt each, which goes and which stays (EX-3.6). */
function MergeNotes({ merge }: { merge: { archived: { title: string; excerpt: string; label: string }; stays: { title: string | null; excerpt: string; label: string; hidden?: boolean } } }) {
  return (
    <div className="grid gap-2 sm:grid-cols-2" data-testid="memory-digest-merge">
      {[merge.archived, merge.stays].map((m) => (
        <div key={m.label} className="rounded border bg-muted/30 p-2 text-xs">
          <p className="font-medium">{m.label}</p>
          {"hidden" in m && m.hidden ? <p className="text-muted-foreground">{m.title}</p> : <p>“{m.title}”</p>}
          {m.excerpt && <p className="text-muted-foreground">{m.excerpt}</p>}
        </div>
      ))}
    </div>
  );
}

/** After the decision: what was archived, each with Restore, and what was filed (EX-3.4). */
function Decided({ nestId, d, outcomes }: { nestId: string; d: api.MemoryDigest; outcomes: Outcome[] }) {
  const qc = useQueryClient();
  const [restored, setRestored] = useState<Set<string>>(new Set());
  const line = (o: Outcome) => d.lines.find((l) => l.id === o.line_id);
  const archived = outcomes.filter((o) => o.outcome === "approved" && ["retire", "merge"].includes(String(line(o)?.verdict)));
  const filed = outcomes.filter((o) => o.outcome === "approved" && line(o)?.verdict === "refresh");
  const notApplied = outcomes.filter((o) => o.outcome === "not_applied");
  const kept = outcomes.filter((o) => o.outcome === "unticked").length;
  return (
    <div className="space-y-3" data-testid="memory-digest-done">
      <p className="font-medium">
        Done. {archived.length} archived{filed.length ? `, ${filed.length} refresh${filed.length === 1 ? "" : "es"} filed` : ""}
        {kept ? `, ${kept} kept` : ""}
        {notApplied.length ? `, ${notApplied.length} not applied` : ""}.
      </p>
      {archived.length > 0 && (
        <ul className="space-y-1">
          {archived.map((o) => (
            <li key={o.line_id} className="flex items-center justify-between gap-2" data-testid="memory-digest-archived">
              <span>“{line(o)?.title ?? o.node_id}”</span>
              <Button
                size="sm"
                variant="outline"
                disabled={restored.has(o.node_id)}
                onClick={async () => {
                  try {
                    await api.restoreRetiredNote(nestId, o.node_id);
                    setRestored((cur) => new Set(cur).add(o.node_id));
                    toast.success("Restored");
                    void qc.invalidateQueries({ queryKey: keys.me });
                  } catch (err) {
                    toast.error((err as Error).message || "That didn't go through. Nothing was changed.");
                  }
                }}
              >
                {restored.has(o.node_id) ? "Restored" : "Restore"}
              </Button>
            </li>
          ))}
        </ul>
      )}
      {notApplied.map((o) => (
        <p key={o.line_id} className="text-muted-foreground">
          “{line(o)?.title ?? o.node_id}”: {o.text ?? "Not applied"}
        </p>
      ))}
      {filed.map((o) => (
        <p key={o.line_id} className="text-muted-foreground">
          “{line(o)?.title}”: {o.text ?? "Filed as a draft for review"}
        </p>
      ))}
    </div>
  );
}

export function DigestPane({ summary, onDone }: { summary: api.MemoryDigest; onDone?: (id: string) => void }) {
  const qc = useQueryClient();
  const nestId = summary.nest_id ?? "";
  const detail = useQuery({
    queryKey: [...digestsKey, summary.id],
    queryFn: async () => (await api.getForgetDigest(nestId, summary.id)).request,
    retry: false,
  });
  const d = detail.data ?? null;
  const live = useMemo(() => (d ? d.lines.filter(tickable) : []), [d]);
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [seeded, setSeeded] = useState(false);
  useEffect(() => {
    if (d && !seeded) {
      setTicked(new Set(d.lines.filter((l) => tickable(l) && l.ticked !== false).map((l) => l.id)));
      setSeeded(true);
    }
  }, [d, seeded]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcomes, setOutcomes] = useState<Outcome[] | null>(null);

  if (!d) return detail.isError ? <p role="alert" className="text-sm text-destructive">This digest couldn't load.</p> : <PaneSkeleton />;

  const n = live.filter((l) => ticked.has(l.id)).length;
  // Every note changed after the verdict: nothing to tick, but closing it lets the rule judge them again.
  const label = !live.length ? "Close digest" : n > 0 ? `Approve ${n}` : `Keep all ${live.length}`;
  const decidable = d.can_decide !== false && d.status !== "done";
  const toggle = (id: string, on: boolean) =>
    setTicked((cur) => {
      const next = new Set(cur);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const decide = async () => {
    setSending(true);
    setError(null);
    try {
      const res = await api.decideForgetDigest(nestId, d.id, live.filter((l) => ticked.has(l.id)).map((l) => l.id));
      // The pane stays, as the success pane; the row reads "Done" (EX-3.4).
      setOutcomes(Array.isArray(res?.outcomes) ? (res.outcomes as Outcome[]) : live.map((l) => ({ line_id: l.id, node_id: l.node_id, outcome: ticked.has(l.id) ? "approved" : "unticked" })));
      onDone?.(d.id);
      void qc.invalidateQueries({ queryKey: keys.me });
    } catch {
      setError(NOT_APPROVED);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="space-y-3 rounded-lg border p-4 text-sm" data-testid="memory-digest-pane">
      <div data-testid="memory-digest-headline">
        <p className="font-medium">{d.headline}</p>
        {(d.came_to_you ?? d.routed_as) && <p className="text-muted-foreground">{d.came_to_you ?? d.routed_as}</p>}
      </div>
      <ul className="space-y-2">
        {d.lines.map((l) => (
          <li key={l.id} data-testid="memory-digest-line" className={cn("flex gap-3 rounded-md border p-2", !tickable(l) && "opacity-70")}>
            {tickable(l) && (
              <input
                type="checkbox"
                className="mt-1"
                checked={ticked.has(l.id)}
                disabled={!decidable || sending}
                onChange={(e) => toggle(l.id, e.target.checked)}
                aria-label={`${VERDICT[l.verdict] ?? l.verdict} ${l.title}`}
              />
            )}
            <div className="min-w-0 space-y-0.5">
              <p>
                <span className="font-medium">{VERDICT[l.verdict] ?? l.verdict}</span> “{l.title}”
                {l.path ? <span className="text-muted-foreground"> · {l.path}</span> : null}
              </p>
              <p className="text-muted-foreground">{l.withdrawn_text ?? l.reason}</p>
              {l.verdict === "retire" && (typeof l.newer_node_id === "string" || l.newer_hidden === true) && (
                // The newer note, when the viewer can open it; otherwise no title (EX-3.2, R2-S2).
                <p className="text-xs" data-testid="memory-digest-newer">
                  Newer:{" "}
                  {typeof l.newer_node_id === "string" ? (
                    <a className="text-primary underline-offset-2 hover:underline" href={docHref(nestId, l.newer_node_id)} target="_blank" rel="noreferrer">
                      {String(l.newer_title ?? l.newer_node_id)}
                    </a>
                  ) : (
                    <span className="text-muted-foreground">{String(l.hidden_note_text ?? "a note you can't open")}</span>
                  )}
                </p>
              )}
              {l.merge ? <MergeNotes merge={l.merge as Parameters<typeof MergeNotes>[0]["merge"]} /> : null}
              {l.verdict === "refresh" && typeof l.proposed_content === "string" && (
                // The judge's new text in full, before anyone approves it (S3). Approving files it as a draft for the nest's review.
                <div className="space-y-1" data-testid="memory-digest-refresh">
                  <p className="text-xs font-medium">Proposed text · approving files it as a draft for review</p>
                  <pre className="max-h-60 overflow-auto whitespace-pre-wrap rounded border bg-muted/30 p-2 text-xs">{l.proposed_content}</pre>
                </div>
              )}
              {typeof l.outcome_text === "string" && <p className="text-muted-foreground">{l.outcome_text}</p>}
            </div>
          </li>
        ))}
      </ul>
      {error && (
        <p role="alert" className="text-destructive" data-testid="memory-digest-error">
          {error}
        </p>
      )}
      {outcomes && <Decided nestId={nestId} d={d} outcomes={outcomes} />}
      {decidable && !outcomes && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => void decide()} disabled={sending} data-testid="memory-digest-approve">
            {label}
          </Button>
          {live.length > 0 && (
            <Button size="sm" variant="outline" onClick={() => setTicked(new Set())} disabled={sending}>
              Untick all
            </Button>
          )}
        </div>
      )}
      <p className="text-xs text-muted-foreground">Approving archives a note. Restore brings it back.</p>
    </div>
  );
}

/** Memory's notices in My Work (a rule paused itself, a restore was asked, you own a rule now). */
export function MemoryNotices({ items }: { items: Array<Record<string, any>> }) {
  const qc = useQueryClient();
  if (!items.length) return null;
  return (
    <section className="space-y-2" aria-label="Memory notices">
      <h2 className="text-sm font-semibold">Memory</h2>
      <ul className="divide-y rounded-lg border text-sm">
        {items.map((i) => (
          <li key={String(i.request_id)} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
            <span>
              <span className="font-medium">{i.title}</span>
              {i.text ? <span className="text-muted-foreground"> · {i.text}</span> : null}
            </span>
            <span className="flex gap-2">
              {i.kind === "ask_restore" && i.node_id && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={async () => {
                    try {
                      await api.restoreRetiredNote(i.nest_id, i.node_id);
                      toast.success("Restored");
                      void qc.invalidateQueries({ queryKey: keys.me });
                    } catch (err) {
                      toast.error((err as Error).message || "That didn't go through. Nothing was changed.");
                    }
                  }}
                >
                  Restore
                </Button>
              )}
              {i.informational && i.notification_id && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={async () => {
                    try {
                      // Read closes an informational notice (it was its inbox row all along).
                      await api.markNotificationsRead([String(i.notification_id)]);
                      void qc.invalidateQueries({ queryKey: keys.me });
                    } catch (err) {
                      toast.error((err as Error).message || "That didn't go through. Nothing was changed.");
                    }
                  }}
                >
                  Mark read
                </Button>
              )}
              <a href={String(i.link)} className="text-primary underline-offset-2 hover:underline">
                Open in Memory
              </a>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
