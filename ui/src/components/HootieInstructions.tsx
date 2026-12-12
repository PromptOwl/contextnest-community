/**
 * One editor for one of Hootie's instruction layers (PO-1656): the
 * organization's (Settings → Hootie, admins) or the person's own (Account).
 * Each layer is a governed document in Hootie's system nest: the editor
 * saves a version, History shows every version and its diff, and Try it
 * asks Hootie the same question with the published text and with the text in the
 * editor, side by side — the model is called only when Try it is pressed.
 *
 * The organization's document has two parts, written as two headings in the
 * one editor: `## Required` (no nest, person or skill can override it) and
 * `## Defaults` (they can).
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { History, Play } from "lucide-react";
import * as api from "@/lib/api";
import { relTime } from "@/lib/dates";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { nestPath } from "@/lib/nest-url";
import { DiffViewer } from "./governance/DiffViewer";
import { unifiedDiff } from "./governance/diff-util";
import { HootieAnswerMarkdown } from "./HootieAnswer";
import { PUBLISH, statusWord } from "@/lib/lifecycle-status";

const ORG_TEMPLATE = "## Required\n\n\n\n## Defaults\n\n";

// One name per layer, the same as its document's title in Hootie's system
// nest (src/hootie/instructions.ts ORG_TITLE / PERSON_TITLE; W-3).
const COPY = {
  organization: {
    title: "Organization instructions for Hootie",
    hint: "How Hootie works for everyone. Rules under Required can't be changed by a nest or a person. Saved as a draft, on its own (not with Save changes); publish it to make it the published version.",
    placeholder: "",
  },
  me: {
    title: "Personal instructions for Hootie",
    hint: "Only your answers change. Server admins can read it. Every save is a version you can go back to.",
    placeholder: "For example: Call me Priya. Keep answers short.",
  },
} as const;

export function HootieInstructions({ layer }: { layer: api.InstructionLayerName }) {
  const qc = useQueryClient();
  const key = ["hootie-instructions"];
  const { data } = useQuery({ queryKey: key, queryFn: api.getHootieInstructions });
  const state = data ? (layer === "me" ? data.person : data.organization) : null;
  const saved = state?.draft?.text ?? state?.live?.text ?? (layer === "organization" ? ORG_TEMPLATE : "");
  const [text, setText] = useState<string | null>(null);
  const value = text ?? saved;
  const [busy, setBusy] = useState(false);
  const [panel, setPanel] = useState<"none" | "try" | "history">("none");
  const copy = COPY[layer];
  const limit = data ? (layer === "me" ? data.limits.person : data.limits.organization + data.limits.required) : undefined;

  const run = async (fn: () => Promise<unknown>, done: string) => {
    setBusy(true);
    try {
      await fn();
      setText(null);
      // Try it compared the text before this save: its answers are stale (W-10).
      setPanel((p) => (p === "try" ? "none" : p));
      await qc.invalidateQueries({ queryKey: key });
      toast.success(done);
    } catch (e: any) {
      toast.error(e?.message || "Couldn't save.");
    } finally {
      setBusy(false);
    }
  };

  if (!state) return null;
  const dirty = value.trim() !== saved.trim();
  return (
    <section className="space-y-3" data-testid={`hootie-instructions-${layer}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-medium">{copy.title}</h3>
          <p className="text-xs text-muted-foreground">{copy.hint}</p>
        </div>
        <LayerStatus state={state} />
      </div>
      <Textarea
        value={value}
        onChange={(e) => setText(e.target.value)}
        placeholder={copy.placeholder}
        rows={layer === "me" ? 4 : 8}
        maxLength={limit}
        aria-label={copy.title}
        className="font-mono text-xs"
        data-testid={`hootie-instructions-${layer}-text`}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          size="sm"
          disabled={busy || !dirty}
          onClick={() => run(() => api.saveHootieInstructions(layer, value), layer === "me" ? "Saved. Your answers use it now." : "Draft saved. Publish it to make it live.")}
          // Account's name row has a "Save" too: the name says which one this is.
          aria-label={layer === "me" ? "Save instructions" : undefined}
          data-testid={`hootie-instructions-${layer}-save`}
        >
          {layer === "me" ? "Save" : "Save draft"}
        </Button>
        {layer === "organization" && state.draft && !dirty && (
          <Button size="sm" variant="outline" disabled={busy} onClick={() => run(() => api.publishHootieInstructions(state.draft!.version, state.draft!.text), `Published v${state.draft!.version}. Hootie uses it now.`)} data-testid="hootie-instructions-organization-publish">
            {PUBLISH} v{state.draft.version}
          </Button>
        )}
        <span className="flex-1" />
        {layer === "organization" && state.system_nest && (
          <a href={nestPath(state.system_nest)} className="text-xs text-muted-foreground underline hover:text-foreground" data-testid="hootie-system-nest-link">
            Hootie's prompts and tools
          </a>
        )}
        <Button size="sm" variant="ghost" onClick={() => setPanel(panel === "try" ? "none" : "try")} aria-pressed={panel === "try"} data-testid={`hootie-instructions-${layer}-try`}>
          <Play className="mr-1 h-3.5 w-3.5" aria-hidden />
          Try it
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setPanel(panel === "history" ? "none" : "history")} aria-pressed={panel === "history"} data-testid={`hootie-instructions-${layer}-history`}>
          <History className="mr-1 h-3.5 w-3.5" aria-hidden />
          History
        </Button>
      </div>
      {panel === "try" && <TryIt layer={layer} draft={value} />}
      {panel === "history" && <LayerHistory layer={layer} />}
    </section>
  );
}

function LayerStatus({ state }: { state: api.InstructionLayerState }) {
  if (!state.live && !state.draft) return <span className="text-xs text-muted-foreground">Not set</span>;
  return (
    <span className="text-xs text-muted-foreground" data-testid="hootie-instructions-status">
      {state.live ? `${statusWord("published")} v${state.live.version} · ${relTime(state.live.approved_at)}` : "Not published yet"}
      {state.draft ? ` · ${statusWord("draft")} v${state.draft.version} waiting` : ""}
    </span>
  );
}

type Answer = { text: string; cited: api.HootieNode[] | undefined; error?: string; pending: boolean };

/** The same question, answered with the live layer and with the editor's text. */
function TryIt({ layer, draft }: { layer: api.InstructionLayerName; draft: string }) {
  const [question, setQuestion] = useState("");
  const [live, setLive] = useState<Answer | null>(null);
  const [next, setNext] = useState<Answer | null>(null);
  const ask = (preview: boolean, set: (a: Answer) => void) => {
    let text = "";
    set({ text, cited: undefined, pending: true });
    return api
      .chatWithHootie(null, { message: question, ...(preview ? { preview: { layer: layer === "me" ? "person" : "organization", text: draft } } : {}) }, {
        delta: (t) => set({ text: (text += t), cited: undefined, pending: true }),
        status: () => set({ text: (text = ""), cited: undefined, pending: true }),
        done: (d) => set({ text: d.answer, cited: d.cited, pending: false }),
        error: (m) => set({ text, cited: undefined, pending: false, error: m }),
      })
      .catch((e) => set({ text, cited: undefined, pending: false, error: e?.message || "Couldn't answer." }));
  };
  const go = () => {
    if (!question.trim()) return;
    void Promise.all([ask(false, setLive), ask(true, setNext)]);
  };
  return (
    <div className="space-y-3 rounded-md border bg-muted/30 p-3" data-testid="hootie-try-it">
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          go();
        }}
      >
        <Input value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="A question to try, e.g. What is our refund policy?" aria-label="A question to try" data-testid="hootie-try-it-question" />
        <Button type="submit" size="sm" disabled={!question.trim()} data-testid="hootie-try-it-run">
          Ask both
        </Button>
      </form>
      {(live || next) && (
        <div className="grid gap-3 md:grid-cols-2">
          <TryColumn label={statusWord("published")} answer={live} />
          <TryColumn label="With your changes" answer={next} accent />
        </div>
      )}
    </div>
  );
}

function TryColumn({ label, answer, accent }: { label: string; answer: Answer | null; accent?: boolean }) {
  return (
    <div className={cn("min-w-0 rounded-md border bg-background p-3", accent && "border-primary/40")} data-testid={`hootie-try-it-${accent ? "draft" : "live"}`}>
      <p className="mb-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      {answer?.error ? (
        <p className="text-sm text-destructive">{answer.error}</p>
      ) : answer?.text ? (
        <div className="prose prose-sm dark:prose-invert max-w-none [&>*:first-child]:mt-0 [&>*:last-child]:mb-0">
          <HootieAnswerMarkdown content={answer.text} cited={answer.cited} nestId="" onOpenNode={() => {}} />
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{answer?.pending ? "Answering…" : ""}</p>
      )}
    </div>
  );
}

function LayerHistory({ layer }: { layer: api.InstructionLayerName }) {
  const { data, isLoading } = useQuery({ queryKey: ["hootie-instructions", "history", layer], queryFn: () => api.hootieInstructionsHistory(layer) });
  const [open, setOpen] = useState<number | null>(null);
  if (isLoading) return <p className="text-xs text-muted-foreground">Loading…</p>;
  const versions = data?.versions ?? [];
  if (!versions.length) return <p className="text-xs text-muted-foreground">No versions yet.</p>;
  return (
    <ol className="divide-y rounded-md border" data-testid="hootie-instructions-versions">
      {versions.map((v, i) => (
        <li key={v.version}>
          <button type="button" className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs hover:bg-muted/50" onClick={() => setOpen(open === v.version ? null : v.version)} aria-expanded={open === v.version}>
            <span className="font-medium">v{v.version}</span>
            {v.state !== "earlier" && (
              <span className={cn("rounded px-1.5 py-0.5 text-[10px]", v.state === "live" ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground")}>
                {statusWord(v.state === "live" ? "published" : "draft")}
              </span>
            )}
            <span className="min-w-0 flex-1 truncate text-muted-foreground">{v.author_name}</span>
            <span className="shrink-0 text-muted-foreground">{relTime(v.at)}</span>
          </button>
          {open === v.version && <DiffViewer className="mx-3 mb-3" patch={unifiedDiff(versions[i + 1]?.text ?? "", v.text)} />}
        </li>
      ))}
    </ol>
  );
}
