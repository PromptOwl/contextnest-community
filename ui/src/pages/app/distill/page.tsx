/**
 * DistillPage — Distill (/distill): turn a repository or a site into draft
 * documents in a nest. The sources come from lib/distill-sources; this file
 * holds the nest picker, the run and the recent runs.
 */
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Sparkles } from "lucide-react";
import * as api from "../../../lib/api";
import { useAppNav } from "../../../lib/app-nav";
import { useNests } from "../../../lib/queries";
import { relTime } from "../../../lib/dates";
import { distillSources, type DistillSourceInput } from "../../../lib/distill-sources";
import { connectErrorText, pickNest, readDistillReturn, writableNests } from "../../../lib/distill";
import { DistillAgentPrompt, DistillProgress, useDistillJob } from "../../../components/distill/DistillProgress";
import { SearchableSelect } from "@/components/SearchableSelect";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { PageTitle } from "@/components/ui/page-title";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

const JOBS_KEY = ["distill", "jobs"] as const;

export default function DistillPage() {
  const { openReview } = useAppNav();
  const qc = useQueryClient();
  // Read once: the effect below removes these from the address.
  const [back] = useState(() => readDistillReturn(window.location.search));
  useEffect(() => {
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${back.clean}${window.location.hash}`);
    // One id for each message: React can run this effect two times.
    if (back.connected) toast.success("GitHub is connected. Start the distill when you are ready.", { id: "connect" });
    if (back.connectError) toast.error(connectErrorText(back.connectError), { id: "connect" });
  }, [back]);

  const nestList = useNests();
  const nests = writableNests(nestList.data?.nests);
  const [chosen, setChosen] = useState<string | null>(back.into);
  const nestId = pickNest(chosen, nests);
  const nestName = (id: string) => nestList.data?.nests.find((n: any) => n.id === id)?.name ?? "A nest you cannot open now";

  const [tab, setTab] = useState(distillSources.find((s) => s.kind === back.source)?.kind ?? distillSources[0]!.kind);
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState<{ message: string; code: string | null } | null>(null);
  const [agentPrompt, setAgentPrompt] = useState<{ reason: string; prompt: string } | null>(null);

  const jobs = useQuery({ queryKey: JOBS_KEY, queryFn: () => api.listDistillJobs() });
  const [opened, setOpened] = useState<string | null>(null);
  // A job in progress shows again after a reload, and stays open when it ends.
  const runningId = jobs.data?.jobs.find((j) => j.status === "running")?.id ?? null;
  useEffect(() => {
    if (runningId) setOpened((id) => id ?? runningId);
  }, [runningId]);
  const jobQuery = useDistillJob(opened);
  const job = jobQuery.data?.job;
  const busy = starting || (job ? job.status === "running" : !!opened && !jobQuery.isError);

  useEffect(() => {
    if (!job || job.status === "running") return;
    void qc.invalidateQueries({ queryKey: JOBS_KEY });
    // The drafts are new documents: a nest list read before them is out of date.
    if (job.status === "done") void qc.invalidateQueries({ queryKey: ["nests"] });
  }, [job?.id, job?.status, qc]);

  const start = async (source: DistillSourceInput) => {
    if (!nestId) return;
    setStarting(true);
    setProblem(null);
    setAgentPrompt(null);
    setOpened(null);
    try {
      const out = await api.startDistillSource(nestId, source);
      if (out.mode === "server") {
        setOpened(out.job.id);
        void qc.invalidateQueries({ queryKey: JOBS_KEY });
      } else setAgentPrompt({ reason: out.reason, prompt: out.prompt });
    } catch (err) {
      const e = err as api.ApiError;
      setProblem({ message: e.message || "The distill could not start.", code: typeof e.body?.code === "string" ? e.body.code : null });
      if (e.status === 429) toast.error(e.message);
    } finally {
      setStarting(false);
    }
  };

  const failed = problem ?? (job?.status === "failed" ? { message: job.error ?? "The distill failed.", code: job.error_code } : null);

  return (
    <div className="mx-auto max-w-3xl space-y-6" data-testid="distill-page">
      <PageTitle icon={Sparkles} title="Distill" description="Turn a repository or a site into a first set of linked documents. Each document is a draft until a person approves it." />

      <div className="space-y-1.5">
        <Label>Nest</Label>
        <SearchableSelect
          ariaLabel="Nest"
          value={nestId ?? ""}
          onChange={setChosen}
          options={nests.map((n) => ({ value: n.id, label: n.name }))}
          searchValues={false}
          placeholder={nestList.isLoading ? "Loading nests…" : "Choose a nest"}
          searchPlaceholder="Search nests…"
          emptyText="No nests match."
          disabled={busy || nests.length === 0}
          testId="distill-nest-select"
        />
        {!nestList.isLoading && nests.length === 0 && <p className="text-xs text-muted-foreground">You have no nest with edit access. Create a nest, or ask an owner for edit access.</p>}
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList aria-label="Source">
          {distillSources.map(({ kind, label, icon: Icon }) => (
            <TabsTrigger key={kind} value={kind} data-testid={`distill-tab-${kind}`}>
              <Icon className="mr-1.5 h-4 w-4" aria-hidden /> {label}
            </TabsTrigger>
          ))}
        </TabsList>
        {distillSources.map(({ kind, Panel }) => (
          <TabsContent key={kind} value={kind} className="pt-2">
            <Panel nestId={nestId} initial={back} busy={busy} problem={failed} onStart={(s) => void start(s)} />
          </TabsContent>
        ))}
      </Tabs>

      {problem && (
        <p className="text-sm text-destructive" role="alert" data-testid="distill-error">
          {problem.message}
        </p>
      )}
      {agentPrompt && <DistillAgentPrompt {...agentPrompt} />}
      {opened && !problem && !agentPrompt && (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="truncate text-sm">{job?.url ?? "Distill"}</CardTitle>
          </CardHeader>
          <CardContent>
            <DistillProgress job={job}>
              <ul className="divide-y rounded-md border" data-testid="distill-result">
                {job?.nodes.map((n) => (
                  <li key={n.id}>
                    <a
                      className="block truncate px-3 py-2 text-sm underline-offset-2 hover:underline"
                      href={`/nest/${encodeURIComponent(job.nest_id)}?doc=${encodeURIComponent(n.id)}`}
                      onClick={(e) => {
                        if (e.metaKey || e.ctrlKey || e.shiftKey) return;
                        e.preventDefault();
                        openReview(job.nest_id, nestName(job.nest_id), n.id);
                      }}
                    >
                      {n.title}
                    </a>
                  </li>
                ))}
              </ul>
            </DistillProgress>
          </CardContent>
        </Card>
      )}

      {!!jobs.data?.jobs.length && (
        <section aria-labelledby="distill-recent" className="space-y-2">
          <h2 id="distill-recent" className="text-sm font-semibold">
            Recent runs
          </h2>
          <ul className="divide-y rounded-md border" data-testid="distill-recent-runs">
            {jobs.data.jobs.map((j) => {
              const Icon = distillSources.find((s) => s.kind === j.source_kind)?.icon ?? Sparkles;
              return (
                <li key={j.id} className="flex items-center gap-3 px-3 py-2">
                  <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm">{j.url}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {nestName(j.nest_id)} · {relTime(j.created_at)}
                    </p>
                  </div>
                  <Badge variant={j.status === "failed" ? "destructive" : "secondary"}>
                    {j.status === "done" ? `${j.nodes.length} draft${j.nodes.length === 1 ? "" : "s"}` : j.status === "failed" ? "Failed" : "Running"}
                  </Badge>
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={`Show the run of ${j.url}`}
                    onClick={() => {
                      setProblem(null);
                      setAgentPrompt(null);
                      setOpened(j.id);
                    }}
                  >
                    Show
                  </Button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
