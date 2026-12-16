/**
 * Add a Forget rule (PRD Story 2a): what it looks at, when a note is due, the
 * prompt and the cadence, with "Show 3 sample verdicts" before saving. Saving
 * is POST /nests/:id/memory/rules, the route Hootie and MCP use too; the rule's
 * agent document then goes through review.
 */
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import * as api from "../../../lib/api";

type Unit = "day" | "week" | "quarter";

export function ForgetEditor({ nestId, onCancel, onSaved }: { nestId: string; onCancel: () => void; onSaved: (ruleId: string) => void }) {
  const [name, setName] = useState("");
  const [folders, setFolders] = useState("");
  const [days, setDays] = useState("180");
  const [reviewBy, setReviewBy] = useState(true);
  const [prompt, setPrompt] = useState("Retire a note when a newer note replaces it. Keep the rest.");
  const [unit, setUnit] = useState<Unit>("week");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [samples, setSamples] = useState<Array<{ title: string; verdict: string; reason: string }> | null>(null);

  const config = () => ({
    scope: { folders: folders.split(",").map((f) => f.trim()).filter(Boolean).map((f) => (f.startsWith("/") ? f : `/${f}`)), tags: [] },
    due_when: { ...(Number(days) > 0 ? { untouched_days: Number(days) } : {}), ...(reviewBy ? { review_by_passed: true } : {}) },
    prompt,
    cadence: { unit, every: 1, ...(unit === "day" ? {} : { weekday: "mon" }), at: "06:00" },
  });

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError((err as Error).message || "Couldn't save. Nothing was changed. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3 rounded-lg border p-4 text-sm" data-testid="memory-forget-editor">
      <h4 className="font-semibold">Add a Forget rule</h4>
      <label className="block space-y-1">
        <span className="text-xs text-muted-foreground">Name</span>
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Superseded pricing notes" />
      </label>
      <label className="block space-y-1">
        <span className="text-xs text-muted-foreground">Looks at (folders, comma-separated; empty is the whole nest)</span>
        <Input value={folders} onChange={(e) => setFolders(e.target.value)} placeholder="/pricing" />
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">Due when untouched for</span>
          <Input className="w-20" inputMode="numeric" value={days} onChange={(e) => setDays(e.target.value.replace(/\D/g, ""))} />
          <span className="text-xs text-muted-foreground">days</span>
        </label>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={reviewBy} onChange={(e) => setReviewBy(e.target.checked)} />
          <span>or its review_by date has passed</span>
        </label>
      </div>
      <label className="block space-y-1">
        <span className="text-xs text-muted-foreground">Prompt</span>
        <textarea className="min-h-20 w-full rounded-md border bg-background p-2" value={prompt} onChange={(e) => setPrompt(e.target.value)} />
      </label>
      <label className="flex items-center gap-2">
        <span className="text-xs text-muted-foreground">Runs</span>
        <select className="rounded-md border bg-background px-2 py-1" value={unit} onChange={(e) => setUnit(e.target.value as Unit)}>
          <option value="day">Daily 06:00 UTC</option>
          <option value="week">Mondays 06:00 UTC</option>
          <option value="quarter">Every quarter, first Monday, 06:00 UTC</option>
        </select>
      </label>
      {samples && (
        <ul className="space-y-1 rounded-md bg-muted/40 p-2" data-testid="memory-forget-samples">
          {samples.length === 0 && <li className="text-muted-foreground">Nothing is due today, so nothing was judged.</li>}
          {samples.map((s) => (
            <li key={s.title}>
              <span className="font-medium capitalize">{s.verdict}</span> “{s.title}” · <span className="text-muted-foreground">{s.reason}</span>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="text-destructive" role="alert">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={busy || !name.trim()} onClick={() => void run(async () => onSaved((await api.createMemoryRule(nestId, { kind: "forget", name: name.trim(), config: config() })).rule_id))}>
          Save for review
        </Button>
        <Button size="sm" variant="outline" disabled={busy} onClick={() => void run(async () => setSamples((await api.previewMemoryRule(nestId, config())).samples ?? []))}>
          Show 3 sample verdicts
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
