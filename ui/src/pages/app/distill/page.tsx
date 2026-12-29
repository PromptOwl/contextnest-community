/**
 * DistillPage — Distill (/distill): turn a source into draft documents in a
 * nest, once or on a schedule. Two tabs:
 *   Distill    the nest picker, the form (components/distill/DistillForm, which
 *              the welcome screen shows too) and the recent runs;
 *   Schedules  the saved distills by status (components/distill/DistillSchedules).
 */
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Sparkles } from "lucide-react";
import * as api from "../../../lib/api";
import { useAppNav } from "../../../lib/app-nav";
import { reads, useNests } from "../../../lib/queries";
import { useAuth } from "../../../auth/AuthContext";
import { ANON_USER_ID } from "../../../lib/constants";
import { relTime } from "../../../lib/dates";
import { sourceIcon, type DistillSourceInput } from "../../../lib/distill-sources";
import { NEW_NEST, PROVIDER_NAMES, connectErrorText, newNestName, pickNest, providerOfSource, readDistillReturn, scheduleCounts, writableNests } from "../../../lib/distill";
import { DISTILL_JOBS_KEY, DISTILL_SCHEDULES_KEY, DistillForm, STEP } from "../../../components/distill/DistillForm";
import { DistillSchedules } from "../../../components/distill/DistillSchedules";
import { SearchableSelect } from "@/components/SearchableSelect";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { PageTitle } from "@/components/ui/page-title";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export default function DistillPage() {
  const { openReview, manageKeys, openNest } = useAppNav();
  const qc = useQueryClient();
  // Read once: the effect below removes these from the address.
  const [back] = useState(() => readDistillReturn(window.location.search));
  useEffect(() => {
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${back.clean}${window.location.hash}`);
    // One id for each message: React can run this effect two times.
    const provider = back.connected ?? providerOfSource(back.source);
    if (back.connected) toast.success(`${PROVIDER_NAMES[provider] ?? "The source"} is connected. Start the distill when you are ready.`, { id: "connect" });
    if (back.connectError) toast.error(connectErrorText(back.connectError, provider), { id: "connect" });
  }, [back]);

  const nestList = useNests();
  const nests = writableNests(nestList.data?.nests);
  // The same rule as the Nests page: admins-only unless the server opens it (NEST_CREATION).
  const { authMode, isAdmin } = useAuth();
  const health = useQuery(reads.health()).data;
  const canCreate = authMode === "open" || isAdmin || health?.nest_creation === "everyone";
  const [chosen, setChosen] = useState<string | null>(back.into);
  const nestId = pickNest(chosen, nests, canCreate);
  const [newName, setNewName] = useState("");
  const nestName = (id: string) => nestList.data?.nests.find((n: any) => n.id === id)?.name ?? "A nest you cannot open now";

  const target = async (source: DistillSourceInput) => {
    if (nestId !== NEW_NEST) return { id: nestId!, name: nestName(nestId!) };
    // The name the person typed, or one from the source.
    const name = newName.trim() || newNestName(source, (nestList.data?.nests ?? []).map((n: any) => n.name));
    const id = (await api.createNest(name)).nest.id as string;
    // Chosen from now on: a second start, after a refusal, uses this nest.
    setChosen(id);
    void qc.invalidateQueries({ queryKey: ["nests"] });
    return { id, name };
  };

  const jobs = useQuery({ queryKey: DISTILL_JOBS_KEY, queryFn: () => api.listDistillJobs() });
  const schedules = useQuery({ queryKey: DISTILL_SCHEDULES_KEY, queryFn: () => api.listDistillSchedules() });
  const activeSchedules = scheduleCounts(schedules.data?.schedules ?? []).active;
  const [view, setView] = useState<"distill" | "schedules">(back.section === "schedules" ? "schedules" : "distill");
  // "New schedule" in the Schedules tab opens the form with Repeat on.
  const [repeatFirst, setRepeatFirst] = useState(false);
  const [opened, setOpened] = useState<string | null>(null);
  // A job in progress shows again after a reload, and stays open when it ends.
  const runningId = jobs.data?.jobs.find((j) => j.status === "running")?.id ?? null;
  useEffect(() => {
    if (runningId) setOpened((id) => id ?? runningId);
  }, [runningId]);

  return (
    <div className="mx-auto max-w-3xl space-y-6" data-testid="distill-page">
      <PageTitle icon={Sparkles} title="Distill" description="Turn a repository, a site or a Google Drive folder into a first set of linked documents, once or on a schedule, here or from your own agent over MCP. Each document is a draft until a person approves it." />

      <Tabs value={view} onValueChange={(v) => setView(v as "distill" | "schedules")}>
        <TabsList aria-label="Distill page">
          <TabsTrigger value="distill" data-testid="distill-view-distill">
            Distill
          </TabsTrigger>
          <TabsTrigger value="schedules" data-testid="distill-view-schedules">
            Schedules
            {activeSchedules > 0 && (
              <Badge variant="secondary" className="ml-1.5 h-5 px-1.5" aria-label={`${activeSchedules} active`}>
                {activeSchedules}
              </Badge>
            )}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="schedules" className="pt-4">
          <DistillSchedules
            nestName={nestName}
            onOpenNest={(id) => {
              const n = nestList.data?.nests.find((x: any) => x.id === id);
              if (n) openNest(n.id, n.name, n.is_owner ?? false, n.user_id === ANON_USER_ID, !!n.archived_at);
            }}
            onRun={(jobId) => {
              setOpened(jobId);
              setView("distill");
            }}
            onNew={() => {
              setRepeatFirst(true);
              setView("distill");
            }}
          />
        </TabsContent>

        <TabsContent value="distill" className="space-y-6 pt-4">
          <div className="space-y-6 rounded-lg border bg-card p-5 shadow-sm" data-testid="distill-form-card">
            <div className="space-y-1.5">
              <h3 className={STEP}>Nest</h3>
              <SearchableSelect
                ariaLabel="Nest"
                value={nestId ?? ""}
                onChange={setChosen}
                options={[...(canCreate ? [{ value: NEW_NEST, label: "Create a new nest" }] : []), ...nests.map((n) => ({ value: n.id, label: n.name }))]}
                searchValues={false}
                placeholder={nestList.isLoading ? "Loading nests…" : "Choose a nest"}
                searchPlaceholder="Search nests…"
                emptyText="No nests match."
                disabled={nests.length === 0 && !canCreate}
                testId="distill-nest-select"
              />
              {nestId === NEW_NEST && (
                <div className="space-y-1.5 pt-1">
                  <Label htmlFor="distill-new-nest-name">Name of the new nest</Label>
                  <Input
                    id="distill-new-nest-name"
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    maxLength={100}
                    placeholder="Leave it empty to use the name of the source"
                    data-testid="distill-new-nest-name"
                  />
                </div>
              )}
              {!nestList.isLoading && nests.length === 0 && !canCreate && <p className="text-xs text-muted-foreground">You have no nest with edit access. Ask an owner for edit access, or ask a server admin to create a nest.</p>}
            </div>

            <DistillForm
              from="distill_form"
              nestId={nestId}
              nestName={nestId && nestId !== NEW_NEST ? nestName(nestId) : null}
              target={target}
              initial={back}
              jobId={opened}
              onJobId={setOpened}
              onManageKeys={manageKeys}
              onScheduled={() => {
            setRepeatFirst(false);
            setView("schedules");
          }}
          initialRepeat={repeatFirst}
              drafts={(job) => (
                <ul className="divide-y rounded-md border" data-testid="distill-result">
                  {job.nodes.map((n) => (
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
              )}
            />
          </div>

          {!!jobs.data?.jobs.length && (
            <section aria-labelledby="distill-recent" className="space-y-2">
              <h2 id="distill-recent" className="text-sm font-semibold">
                Recent runs
              </h2>
              <ul className="divide-y rounded-md border" data-testid="distill-recent-runs">
                {jobs.data.jobs.map((j) => {
                  const Icon = sourceIcon(j.source_kind);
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
                        onClick={() => setOpened(j.id)}
                      >
                        Show
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}
