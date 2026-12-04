/**
 * DistillPage — Distill (/distill): turn a repository or a site into draft
 * documents in a nest. The sources come from lib/distill-sources; this file
 * holds the nest picker, the run and the recent runs.
 */
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Plug, Sparkles } from "lucide-react";
import * as api from "../../../lib/api";
import { useAppNav } from "../../../lib/app-nav";
import { reads, useNests } from "../../../lib/queries";
import { useAuth } from "../../../auth/AuthContext";
import { relTime } from "../../../lib/dates";
import { distillSources, type DistillSourceInput } from "../../../lib/distill-sources";
import { NEW_NEST, connectErrorText, newNestName, pickNest, readDistillReturn, writableNests } from "../../../lib/distill";
import { DistillAgentPrompt, DistillProgress, useDistillJob } from "../../../components/distill/DistillProgress";
import { ConnectModal } from "../../../components/ConnectModal";
import { SearchableSelect } from "@/components/SearchableSelect";
import { CopyButton } from "@/components/ui/copy-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { PageTitle } from "@/components/ui/page-title";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

const JOBS_KEY = ["distill", "jobs"] as const;

export default function DistillPage() {
  const { openReview, manageKeys } = useAppNav();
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
  // The same rule as the Nests page: admins-only unless the server opens it (NEST_CREATION).
  const { authMode, isAdmin } = useAuth();
  const health = useQuery(reads.health()).data;
  const canCreate = authMode === "open" || isAdmin || health?.nest_creation === "everyone";
  const [chosen, setChosen] = useState<string | null>(back.into);
  const nestId = pickNest(chosen, nests, canCreate);
  const nestName = (id: string) => nestList.data?.nests.find((n: any) => n.id === id)?.name ?? "A nest you cannot open now";

  const [tab, setTab] = useState(distillSources.find((s) => s.kind === back.source)?.kind ?? distillSources[0]!.kind);
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState<{ message: string; code: string | null } | null>(null);
  // The nest of the prompt: the agent must be connected to it (the MCP URL and the Connect dialog).
  const [agentPrompt, setAgentPrompt] = useState<{ reason: string; prompt: string; nestId: string; nestName: string } | null>(null);
  const [connectOpen, setConnectOpen] = useState(false);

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
      let into = nestId;
      let intoName = nestName(nestId);
      if (into === NEW_NEST) {
        intoName = newNestName(source, (nestList.data?.nests ?? []).map((n: any) => n.name));
        into = (await api.createNest(intoName)).nest.id as string;
        // Chosen from now on: a second start, after a refusal, uses this nest.
        setChosen(into);
        void qc.invalidateQueries({ queryKey: ["nests"] });
      }
      const out = await api.startDistillSource(into, source);
      if (out.mode === "server") {
        setOpened(out.job.id);
        void qc.invalidateQueries({ queryKey: JOBS_KEY });
      } else setAgentPrompt({ reason: out.reason, prompt: out.prompt, nestId: into, nestName: intoName });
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
      <PageTitle icon={Sparkles} title="Distill" description="Turn a repository, a site, or content that your agent reads with MCP into a first set of linked documents. Each document is a draft until a person approves it." />

      <div className="space-y-1.5">
        <Label>Nest</Label>
        <SearchableSelect
          ariaLabel="Nest"
          value={nestId ?? ""}
          onChange={setChosen}
          options={[...(canCreate ? [{ value: NEW_NEST, label: "Create a new nest" }] : []), ...nests.map((n) => ({ value: n.id, label: n.name }))]}
          searchValues={false}
          placeholder={nestList.isLoading ? "Loading nests…" : "Choose a nest"}
          searchPlaceholder="Search nests…"
          emptyText="No nests match."
          disabled={busy || (nests.length === 0 && !canCreate)}
          testId="distill-nest-select"
        />
        {nestId === NEW_NEST && <p className="text-xs text-muted-foreground">The distill creates a new nest with the name of the source.</p>}
        {!nestList.isLoading && nests.length === 0 && !canCreate && <p className="text-xs text-muted-foreground">You have no nest with edit access. Ask an owner for edit access, or ask a server admin to create a nest.</p>}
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
      {agentPrompt && (
        <div className="space-y-3">
          <DistillAgentPrompt reason={agentPrompt.reason} prompt={agentPrompt.prompt} />
          <div className="space-y-2 rounded-md border p-3" data-testid="distill-agent-connect">
            <p className="text-xs text-muted-foreground">
              Connect your agent to the nest "{agentPrompt.nestName}" before you give it the prompt. The first step of the prompt reads the nest, and the agent stops when it cannot.
            </p>
            <div className="flex items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 text-xs" title="This nest's MCP URL">
                {`${window.location.origin}/nests/${agentPrompt.nestId}/mcp`}
              </code>
              <CopyButton text={`${window.location.origin}/nests/${agentPrompt.nestId}/mcp`} variant="outline" className="h-7 px-2" label="Copy MCP URL" />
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
            manageKeys();
          }}
        />
      )}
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
