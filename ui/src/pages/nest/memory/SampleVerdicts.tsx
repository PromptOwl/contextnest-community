/**
 * "Show 3 sample verdicts" for a Forget rule draft (EX-2a.6, EX-2a.7, EX-2b.10):
 * POST /nests/:id/memory/preview judges up to three due notes and writes
 * nothing. Shows the preview's line ("64 match · 17 due today · 16 left this
 * week · the other 1 waits · about $X a run"), then each sample: verdict, note,
 * path, reason and, for a retire or a merge, a link to the newer note.
 * Used by the Forget editor and by Hootie's rule card.
 */
import { useState } from "react";
import { Button } from "@/components/ui/button";
import * as api from "../../../lib/api";

export interface PreviewSample {
  node_id: string;
  title: string;
  path: string;
  verdict: string;
  reason: string;
  newer_node_id?: string;
  newer_title?: string;
}

export interface PreviewResult {
  matched: number;
  due: number;
  text: string;
  samples: PreviewSample[];
  estimated_run_cost_usd?: number;
}

const VERDICT: Record<string, string> = { retire: "Retire", keep: "Keep", refresh: "Refresh", merge: "Merge" };
const docHref = (nestId: string, nodeId: string) => `/nest/${encodeURIComponent(nestId)}?doc=${encodeURIComponent(nodeId)}`;

export function PreviewView({ nestId, result }: { nestId: string; result: PreviewResult }) {
  return (
    <div className="space-y-1.5 rounded-md bg-muted/40 p-2 text-sm" data-testid="memory-forget-samples">
      <p className="font-medium" data-testid="memory-preview-line">
        {result.text}
      </p>
      {result.samples.length > 0 && (
        <ul className="space-y-1">
          {result.samples.map((s) => (
            <li key={s.node_id} data-testid="memory-preview-sample">
              <span className="font-medium">{VERDICT[s.verdict] ?? s.verdict}</span> “{s.title}”
              <span className="text-muted-foreground"> · {s.path} · {s.reason}</span>
              {s.newer_node_id && (s.verdict === "retire" || s.verdict === "merge") && (
                <>
                  {" · "}
                  <a className="text-primary underline-offset-2 hover:underline" href={docHref(nestId, s.newer_node_id)} target="_blank" rel="noreferrer">
                    {s.verdict === "merge" ? "Stays: " : "Newer: "}
                    {s.newer_title ?? s.newer_node_id}
                  </a>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The button and, once asked, the result. `config` is the draft as it stands. */
export function SampleVerdicts({ nestId, config, size = "sm" }: { nestId: string; config: () => unknown; size?: "sm" | "default" }) {
  const [result, setResult] = useState<PreviewResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="space-y-2">
      <Button
        type="button"
        size={size}
        variant="outline"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            setResult((await api.previewMemoryRule(nestId, config())) as PreviewResult);
          } catch (err) {
            setError((err as Error).message || "Couldn't judge samples. Nothing was changed.");
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "Judging…" : result ? "Show 3 more sample verdicts" : "Show 3 sample verdicts"}
      </Button>
      {error && (
        <p className="text-sm text-destructive" role="alert">
          {error}
        </p>
      )}
      {result && <PreviewView nestId={nestId} result={result} />}
    </div>
  );
}
