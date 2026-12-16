/**
 * My Work › Forget digests (PRD Story 3): the digests a Forget rule filed to
 * you, one row each ("Forget digest · <rule> · N lines"), and the pane that
 * decides one. Every line starts ticked; Approve archives the ticked notes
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

const digestsKey = [...keys.me, "forget-digests"] as const;
const VERDICT: Record<string, string> = { retire: "Retire", refresh: "Refresh", merge: "Merge" };
const NOT_APPROVED = "Couldn't approve. Nothing was changed. Try again.";

const titleOf = (d: api.MemoryDigest) => `Forget digest · ${d.rule_name} · ${d.lines.length} ${d.lines.length === 1 ? "line" : "lines"}`;
const tickable = (l: api.MemoryDigestLine) => l.can_tick !== false && !l.withdrawn && !l.outcome;

/** The Forget digests section of My Work. Renders nothing when there are none. */
export function ForgetDigests() {
  const q = useQuery({ queryKey: digestsKey, queryFn: api.getMyForgetDigests, retry: false });
  const [open, setOpen] = useState<string | null>(null);
  const list = q.data?.requests ?? [];
  if (q.isPending) {
    return (
      <section className="space-y-2" aria-label="Forget digests">
        <h2 className="text-sm font-semibold">Forget digests</h2>
        <PaneSkeleton />
      </section>
    );
  }
  if (q.isError) {
    return (
      <p role="alert" className="text-sm text-muted-foreground">
        Forget digests couldn't load.{" "}
        <button type="button" className="underline" onClick={() => void q.refetch()}>
          Retry
        </button>
      </p>
    );
  }
  if (!list.length) return null;
  const current = list.find((d) => d.id === open) ?? null;
  return (
    <section className="space-y-2" aria-label="Forget digests">
      <h2 className="text-sm font-semibold">Forget digests</h2>
      <ul className="divide-y rounded-lg border">
        {list.map((d) => (
          <li key={d.id}>
            <button type="button" onClick={() => setOpen(d.id === open ? null : d.id)} aria-expanded={d.id === open} className={cn("w-full px-3 py-2 text-left text-sm hover:bg-muted/40", d.id === open && "bg-muted/40")}>
              <span className="font-medium">{titleOf(d)}</span>
              {d.nest_name ? <span className="text-muted-foreground"> · {d.nest_name}</span> : null}
            </button>
          </li>
        ))}
      </ul>
      {current && <DigestPane key={current.id} summary={current} onDone={() => setOpen(null)} />}
    </section>
  );
}

function PaneSkeleton() {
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
export function DigestPane({ summary, onDone }: { summary: api.MemoryDigest; onDone?: () => void }) {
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

  if (!d) return detail.isError ? <p role="alert" className="text-sm text-destructive">This digest couldn't load.</p> : <PaneSkeleton />;

  const n = live.filter((l) => ticked.has(l.id)).length;
  const label = n > 0 ? `Approve ${n}` : `Keep all ${live.length}`;
  const decidable = d.can_decide !== false && d.status !== "done" && live.length > 0;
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
      await api.decideForgetDigest(nestId, d.id, live.filter((l) => ticked.has(l.id)).map((l) => l.id));
      toast.success(n > 0 ? `Approved ${n}. Restore brings any of them back.` : "Kept them all.");
      await qc.invalidateQueries({ queryKey: digestsKey });
      void qc.invalidateQueries({ queryKey: keys.me });
      onDone?.();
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
      {decidable && (
        <div className="flex flex-wrap gap-2">
          <Button size="sm" onClick={() => void decide()} disabled={sending} data-testid="memory-digest-approve">
            {label}
          </Button>
          <Button size="sm" variant="outline" onClick={() => setTicked(new Set())} disabled={sending}>
            Untick all
          </Button>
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
