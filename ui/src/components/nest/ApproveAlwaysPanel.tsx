/**
 * ApproveAlwaysPanel — every Approve always in the nest, with Off (cold start
 * story 4, PO-1552, EX-14). The owner or an admin sees them all; anyone else
 * sees only their own (the server decides: GET /nests/:id/approve-always).
 * Off is the same call as the channel's panel; the holder is told.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import * as api from "../../lib/api";

const day = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString([], { month: "short", day: "numeric" });
};

export function ApproveAlwaysPanel({ nestId }: { nestId: string }) {
  const qc = useQueryClient();
  const key = ["nest", nestId, "approve-always"] as const;
  const q = useQuery({ queryKey: key, queryFn: () => api.listApproveAlways(nestId), retry: false });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (q.isError) return null;
  const rows = q.data?.approve_always ?? [];
  const off = async (channel: string) => {
    setBusy(channel);
    setError(null);
    try {
      await api.setApproveAlways(nestId, channel, false);
      await qc.invalidateQueries({ queryKey: key });
    } catch (err) {
      setError((err as Error)?.message || "That did not work. Try again.");
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="space-y-2" aria-labelledby="settings-approve-always" data-testid="approve-always-panel">
      <div>
        <h2 id="settings-approve-always" className="text-base font-semibold">Approve always</h2>
        <p className="text-xs text-muted-foreground">
          People who let the nest agent save its new documents in one channel under their name. Never edits or governed documents. Turning one off makes the agent ask again.
        </p>
      </div>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground" data-testid="approve-always-empty">
          {q.isLoading ? "Loading…" : "Nobody has Approve always on."}
        </p>
      ) : (
        <ul className="divide-y rounded border">
          {rows.map((r) => (
            <li key={`${r.channel}:${r.user_email}`} className="flex flex-wrap items-center gap-2 px-3 py-2 text-sm" data-testid="approve-always-entry">
              <span className="min-w-0 flex-1">
                <span className="font-medium">{r.user_name}</span> in #{r.channel}
                <span className="text-xs text-muted-foreground">
                  {" "}
                  · since {day(r.since)}, ends {day(r.expires_at)}
                </span>
              </span>
              <Button size="sm" variant="outline" disabled={busy === r.channel} onClick={() => void off(r.channel)} aria-label={`Turn off Approve always for ${r.user_name} in #${r.channel}`}>
                Off
              </Button>
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
