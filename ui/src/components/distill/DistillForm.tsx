/**
 * The distill form: the source tabs, the start, the progress and the agent
 * prompt. The Distill page and the welcome screen both show it, so a distill
 * works the same in both places.
 */
import { useEffect, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Plug } from "lucide-react";
import * as api from "../../lib/api";
import { distillSources, type DistillSourceInput } from "../../lib/distill-sources";
import { WEEKDAYS, repeatTiming, type RepeatForm } from "../../lib/distill";
import { DistillAgentPrompt, DistillProgress, useDistillJob } from "./DistillProgress";
import { ConnectModal } from "../ConnectModal";
import { CopyButton } from "@/components/ui/copy-button";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export const DISTILL_JOBS_KEY = ["distill", "jobs"] as const;
export const DISTILL_SCHEDULES_KEY = ["distill", "schedules"] as const;

const SELECT = "h-9 w-full rounded-md border bg-background px-2 text-sm";

/** When the next run is, in the time zone of the browser. */
export const nextRunText = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—";

export function DistillForm({
  nestId,
  nestName,
  target,
  initial,
  jobId,
  onJobId,
  onManageKeys,
  onScheduled,
  drafts,
}: {
  /** The value of the nest picker (it can be NEW_NEST). null: no nest to distill into. */
  nestId: string | null;
  /** The name of the chosen nest, or null (a new nest). */
  nestName: string | null;
  /** The nest to write into. It makes the nest when it does not exist yet. */
  target: (source: DistillSourceInput) => Promise<{ id: string; name: string }>;
  /** The form values that came back from a provider. */
  initial: { source: string | null; repo: string; ref: string };
  /** The job on show. The Distill page also opens one from its recent runs. */
  jobId: string | null;
  onJobId: (id: string | null) => void;
  onManageKeys: () => void;
  /** After a schedule is saved. */
  onScheduled?: () => void;
  /** What shows under a job that is done. */
  drafts: (job: api.DistillJobView) => ReactNode;
}) {
  const qc = useQueryClient();
  const [tab, setTab] = useState(distillSources.find((s) => s.kind === initial.source)?.kind ?? distillSources[0]!.kind);
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState<{ message: string; code: string | null } | null>(null);
  // The nest of the prompt: the agent must be connected to it (the MCP URL and the Connect dialog).
  const [agentPrompt, setAgentPrompt] = useState<{ reason: string; prompt: string; nestId: string; nestName: string } | null>(null);
  const [connectOpen, setConnectOpen] = useState(false);
  // Repeat: save the source as a schedule instead of one run now.
  const [repeat, setRepeat] = useState(false);
  const [name, setName] = useState("");
  const [timing, setTiming] = useState<RepeatForm>({ kind: "day", hours: 24, time: "09:00", weekday: 1 });
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

  const jobQuery = useDistillJob(jobId);
  const job = jobQuery.data?.job;
  const busy = starting || (job ? job.status === "running" : !!jobId && !jobQuery.isError);

  // A job opened from the recent runs replaces the last refusal or prompt.
  useEffect(() => {
    if (!jobId) return;
    setProblem(null);
    setAgentPrompt(null);
  }, [jobId]);

  useEffect(() => {
    if (!job || job.status === "running") return;
    void qc.invalidateQueries({ queryKey: DISTILL_JOBS_KEY });
    // The drafts are new documents: a nest list read before them is out of date.
    if (job.status === "done") void qc.invalidateQueries({ queryKey: ["nests"] });
  }, [job?.id, job?.status, qc]);

  const start = async (source: DistillSourceInput) => {
    if (!nestId) return;
    if (repeat && !name.trim()) {
      setProblem({ message: "Give the schedule a name. It also names the folder of the drafts.", code: null });
      return;
    }
    setStarting(true);
    setProblem(null);
    setAgentPrompt(null);
    onJobId(null);
    try {
      const into = await target(source);
      if (repeat) {
        const { schedule } = await api.createDistillSchedule({ name: name.trim(), nest_id: into.id, source, ...repeatTiming(timing, timeZone) });
        toast.success(`Schedule "${schedule.name}" is saved. Next run: ${nextRunText(schedule.next_due_at)}.`);
        void qc.invalidateQueries({ queryKey: DISTILL_SCHEDULES_KEY });
        setName("");
        onScheduled?.();
        return;
      }
      const out = await api.startDistillSource(into.id, source);
      if (out.mode === "server") {
        onJobId(out.job.id);
        void qc.invalidateQueries({ queryKey: DISTILL_JOBS_KEY });
      } else setAgentPrompt({ reason: out.reason, prompt: out.prompt, nestId: into.id, nestName: into.name });
    } catch (err) {
      const e = err as api.ApiError;
      setProblem({ message: e.message || "The distill could not start.", code: typeof e.body?.code === "string" ? e.body.code : null });
      if (e.status === 429) toast.error(e.message);
    } finally {
      setStarting(false);
    }
  };

  const failed = problem ?? (job?.status === "failed" ? { message: job.error ?? "The distill failed.", code: job.error_code } : null);
  const mcpUrl = agentPrompt ? `${window.location.origin}/nests/${agentPrompt.nestId}/mcp` : "";

  return (
    <div className="space-y-4" data-testid="distill-form">
      {!distillSources.find((s) => s.kind === tab)?.noForm && (
        <div className="space-y-3 rounded-md border p-3" data-testid="distill-repeat">
          <div className="flex items-center gap-2">
            <Switch id="distill-repeat" checked={repeat} onCheckedChange={setRepeat} disabled={busy} />
            <Label htmlFor="distill-repeat">Repeat on a schedule</Label>
          </div>
          {repeat && (
            <>
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="space-y-1.5 sm:col-span-3">
                  <Label htmlFor="distill-repeat-name">Name</Label>
                  <Input id="distill-repeat-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Meet notes" disabled={busy} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="distill-repeat-kind">How often</Label>
                  <select id="distill-repeat-kind" className={SELECT} value={timing.kind} disabled={busy} onChange={(e) => setTiming({ ...timing, kind: e.target.value as RepeatForm["kind"] })}>
                    <option value="hours">Every few hours</option>
                    <option value="day">Every day</option>
                    <option value="week">Every week</option>
                  </select>
                </div>
                {timing.kind === "hours" ? (
                  <div className="space-y-1.5">
                    <Label htmlFor="distill-repeat-hours">Hours between runs</Label>
                    <Input id="distill-repeat-hours" type="number" min={1} max={168} value={timing.hours} disabled={busy} onChange={(e) => setTiming({ ...timing, hours: Number(e.target.value) })} />
                  </div>
                ) : (
                  <div className="space-y-1.5">
                    <Label htmlFor="distill-repeat-time">Time</Label>
                    <Input id="distill-repeat-time" type="time" value={timing.time} disabled={busy} onChange={(e) => setTiming({ ...timing, time: e.target.value })} />
                  </div>
                )}
                {timing.kind === "week" && (
                  <div className="space-y-1.5">
                    <Label htmlFor="distill-repeat-day">Day</Label>
                    <select id="distill-repeat-day" className={SELECT} value={timing.weekday} disabled={busy} onChange={(e) => setTiming({ ...timing, weekday: Number(e.target.value) })}>
                      {WEEKDAYS.map((d, i) => (
                        <option key={d} value={i}>
                          {d}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                {timing.kind === "hours" ? "The first run starts within a minute. " : `Times are in your time zone, ${timeZone}. `}
                Each run reads only content that is new since the last run, and puts its drafts into a folder with the name and the date of the run. The server runs it, so it needs the model key of the server.
              </p>
            </>
          )}
        </div>
      )}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList aria-label="Source" className="h-auto flex-wrap">
          {distillSources.map(({ kind, label, icon: Icon }) => (
            <TabsTrigger key={kind} value={kind} data-testid={`distill-tab-${kind}`}>
              <Icon className="mr-1.5 h-4 w-4" aria-hidden /> {label}
            </TabsTrigger>
          ))}
        </TabsList>
        {distillSources.map(({ kind, Panel }) => (
          <TabsContent key={kind} value={kind} className="pt-2">
            <Panel nestId={nestId} nestName={nestName} initial={initial} busy={busy} problem={failed} onStart={(s) => void start(s)} submitLabel={repeat ? "Save schedule" : undefined} />
          </TabsContent>
        ))}
      </Tabs>

      {problem && (
        <p className="text-sm text-destructive" role="alert" data-testid="distill-error">
          {problem.message}
        </p>
      )}
      {agentPrompt && (
        <div className="space-y-3">
          <DistillAgentPrompt reason={agentPrompt.reason} prompt={agentPrompt.prompt} />
          <div className="space-y-2 rounded-md border p-3" data-testid="distill-agent-connect">
            <p className="text-xs text-muted-foreground">
              Connect your agent to the nest "{agentPrompt.nestName}" before you give it the prompt. The first step of the prompt reads the nest, and the agent stops when it cannot.
            </p>
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 text-xs" title="This nest's MCP URL">
                {mcpUrl}
              </code>
              <CopyButton text={mcpUrl} variant="outline" className="h-7 px-2" label="Copy MCP URL" />
              <Button variant="outline" size="sm" className="h-7" onClick={() => setConnectOpen(true)}>
                <Plug className="mr-1.5 h-3.5 w-3.5" aria-hidden /> Connect an agent
              </Button>
            </div>
          </div>
        </div>
      )}
      {agentPrompt && connectOpen && (
        <ConnectModal
          isOpen
          onClose={() => setConnectOpen(false)}
          nestId={agentPrompt.nestId}
          nestName={agentPrompt.nestName}
          onManageKeys={() => {
            setConnectOpen(false);
            onManageKeys();
          }}
        />
      )}
      {jobId && !problem && !agentPrompt && (
        <div className="space-y-3 rounded-md border p-4" data-testid="distill-job">
          <p className="truncate text-sm font-medium">{job?.url ?? "Distill"}</p>
          <DistillProgress job={job}>{job && drafts(job)}</DistillProgress>
        </div>
      )}
    </div>
  );
}
