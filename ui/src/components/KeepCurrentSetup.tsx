/**
 * One screen to set up an agent that keeps a nest current (PO-1558).
 *
 * New: name, what to keep current (plain words), what it reads, whether it
 * may suggest edits, how often, and how much per run. Saving makes the agent
 * document and submits it for review, saves the metacognition settings and
 * adds the schedule (lib/keep-current.ts). Existing: the same screen says
 * where it stands (approval, next run, last skip, cost), and lets the owner
 * change the instructions, how often it runs, pause it, or run it now.
 * Every other setting stays in the full form ("More settings").
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FlaskConical, Loader2, Play, Save, Settings2 } from "lucide-react";
import {
  createNode,
  createSchedule,
  deleteSchedule,
  getMetacognitionStats,
  getNode,
  getNodeApprovers,
  getRun,
  listMetacognitionAgents,
  listNestFolderPaths,
  listRuns,
  listSchedules,
  runMetacognitionAgent,
  saveMetacognitionAgent,
  submitForReview,
  updateNode,
  updateSchedule,
  type AgentStats,
  type ApiError,
  type MetacognitionAgent,
  type MetacognitionTrace,
  type Schedule,
} from "../lib/api";
import {
  CADENCE_LABEL,
  WEEKDAYS,
  cadenceOf,
  changeInstructions,
  instructionsStateOf,
  parseCostLimit,
  scheduleTiming,
  setUpKeepCurrent,
  statusLines,
  type Cadence,
  type InstructionsState,
  type KeepCurrentInput,
  type KeepCurrentOps,
} from "../lib/keep-current";
import { EFFORT_LABEL, PRESETS, effortText, type Effort } from "../lib/metacognition-form";
import { Button } from "./ui/button";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Switch } from "./ui/switch";
import { Textarea } from "./ui/textarea";

const CADENCES: Cadence[] = ["off", "hourly", "daily", "weekly"];
const EFFORTS: Effort[] = ["light", "standard", "thorough"];

/** The REST calls behind the screen, as lib/keep-current wants them. */
export function keepCurrentOps(nestId: string): KeepCurrentOps {
  return {
    createAgentDoc: async (title, content) => {
      try {
        const r = (await createNode(nestId, { title, content, type: "agent", folder: "agents" }, { untracked: true })) as any;
        const node = r?.node ?? r;
        return { id: node.id, status: node.status };
      } catch (e) {
        // The node id comes from the name: a 409 means the name is taken.
        if ((e as ApiError)?.status === 409) throw new Error(`An agent or document named "${title}" already exists in agents/. Pick another name.`);
        throw e;
      }
    },
    updateAgentDoc: async (id, content) => {
      const r = (await updateNode(nestId, id, { content, changeNote: "New instructions" })) as any;
      return { status: (r?.node ?? r)?.status ?? "draft" };
    },
    submitForReview: async (id) => {
      await submitForReview(nestId, id, "Instructions for an agent that keeps this nest current");
    },
    saveConfig: async (id, config) => {
      await saveMetacognitionAgent(nestId, id, config);
    },
    createSchedule: async (id, timing) => {
      await createSchedule(nestId, { agent_node: id, ...timing });
    },
  };
}

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <fieldset className="space-y-1.5">
      <legend className="text-sm font-medium">{title}</legend>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      {children}
    </fieldset>
  );
}

function Radio({ name, checked, onChange, testId, children }: { name: string; checked: boolean; onChange: () => void; testId: string; children: React.ReactNode }) {
  return (
    <label className="flex items-start gap-2 text-sm cursor-pointer">
      <input type="radio" name={name} checked={checked} onChange={onChange} className="mt-1 accent-primary" data-testid={testId} />
      <span>{children}</span>
    </label>
  );
}

function CadencePicker({ value, onChange, name }: { value: Cadence | "custom"; onChange: (c: Cadence) => void; name: string }) {
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1.5">
      {CADENCES.map((c) => (
        <Radio key={c} name={name} checked={value === c} onChange={() => onChange(c)} testId={`keep-current-cadence-${c}`}>
          {CADENCE_LABEL[c]}
        </Radio>
      ))}
      {value === "custom" && <span className="text-xs text-muted-foreground">A custom interval is set. Pick one to replace it.</span>}
    </div>
  );
}

/** Day and time for daily and weekly runs, in the viewer's time zone. */
function WhenPicker({
  cadence,
  time,
  weekday,
  onChange,
  disabled,
}: {
  cadence: Cadence | "custom";
  time: string;
  weekday: number;
  onChange: (next: { time: string; weekday: number }) => void;
  disabled?: boolean;
}) {
  if (cadence !== "daily" && cadence !== "weekly") return null;
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <div className="flex flex-wrap items-center gap-2 pt-1 text-sm">
      {cadence === "weekly" && (
        <select
          className="h-8 rounded-md border bg-background px-2"
          value={weekday}
          onChange={(e) => onChange({ time, weekday: Number(e.target.value) })}
          disabled={disabled}
          aria-label="Day"
          data-testid="keep-current-weekday"
        >
          {WEEKDAYS.map((d, i) => (
            <option key={d} value={i}>
              {d}s
            </option>
          ))}
        </select>
      )}
      <span>at</span>
      <input
        type="time"
        className="h-8 rounded-md border bg-background px-2"
        value={time}
        onChange={(e) => e.target.value && onChange({ time: e.target.value, weekday })}
        disabled={disabled}
        aria-label="Time"
        data-testid="keep-current-time"
      />
      <span className="text-xs text-muted-foreground">your time ({tz})</span>
    </div>
  );
}

/** Where the agent stands, in sentences, plus what it cost. Pure: tested on its own. */
export function KeepCurrentStatus({ lines, stats }: { lines: string[]; stats: Pick<AgentStats, "window_days" | "est_cost_usd" | "tokens"> & { runs: { total: number } } | null }) {
  return (
    <div className="rounded-md border bg-muted/30 px-3 py-2 text-sm space-y-1" data-testid="keep-current-status">
      {lines.map((l, i) => (
        <p key={i}>{l}</p>
      ))}
      {stats && (
        <p className="text-muted-foreground" data-testid="keep-current-cost">
          Last {stats.window_days} days: {stats.runs.total} run{stats.runs.total === 1 ? "" : "s"}, about ${stats.est_cost_usd.toFixed(2)}.
        </p>
      )}
    </div>
  );
}

const WOULD_LABEL: Record<string, string> = {
  propose_edit: "Would suggest an edit to",
  propose_new: "Would suggest a new document in",
  comment: "Would comment on",
  notify: "Would notify",
  request_access: "Would ask for access to",
};

/** What a test run read, what it would have filed, and what it cost (EX-3). Pure: tested on its own. */
export function TestRunReport({ status, trace }: { status: string; trace: MetacognitionTrace | null }) {
  if (status === "running") {
    return (
      <p className="text-sm text-muted-foreground" data-testid="keep-current-test-report">
        <Loader2 className="mr-1.5 inline h-3.5 w-3.5 animate-spin" /> Test run in progress. Nothing it does is filed.
      </p>
    );
  }
  const t = trace ?? {};
  const would = t.would ?? [];
  const read = t.read ?? [];
  return (
    <div className="rounded-md border border-dashed px-3 py-2 text-sm space-y-2" data-testid="keep-current-test-report">
      <p className="font-medium">Test run: nothing was filed.</p>
      {t.skipped && <p>Skipped: {t.skipped}</p>}
      {t.error && <p className="text-destructive">It failed: {t.error}</p>}
      <div>
        <p className="text-muted-foreground">It read {read.length ? `${read.length} document${read.length === 1 ? "" : "s"}:` : "no documents."}</p>
        {read.length > 0 && <ul className="ml-4 list-disc text-xs [overflow-wrap:anywhere]">{read.map((r, i) => <li key={i}>{r}</li>)}</ul>}
      </div>
      <div>
        <p className="text-muted-foreground">{would.length ? "It would have filed:" : "It would have filed nothing."}</p>
        {would.map((w, i) => (
          <div key={i} className="mt-1 rounded bg-muted/40 px-2 py-1 text-xs [overflow-wrap:anywhere]">
            <p className="font-medium">
              {WOULD_LABEL[w.tool] ?? w.tool} {w.node_id ?? ""}
            </p>
            {w.note && <p>{w.note}</p>}
            {w.text && <p className="mt-1 max-h-32 overflow-y-auto whitespace-pre-wrap text-muted-foreground">{w.text}</p>}
          </div>
        ))}
      </div>
      {t.summary && <p className="whitespace-pre-wrap text-xs text-muted-foreground">{t.summary}</p>}
      {typeof t.est_cost_usd === "number" && <p className="text-muted-foreground">It cost about ${t.est_cost_usd.toFixed(2)}.</p>}
    </div>
  );
}

/** EX-8: the monthly cost limit, in dollars; empty = none. */
function CostLimitField({ value, onChange, disabled }: { value: string; onChange: (v: string) => void; disabled?: boolean }) {
  const bad = parseCostLimit(value) === "invalid";
  return (
    <div className="flex flex-wrap items-center gap-2 pt-1 text-sm">
      <Label htmlFor="keep-current-cost-limit">Stop when it has cost $</Label>
      <Input
        id="keep-current-cost-limit"
        className="h-8 w-24"
        inputMode="decimal"
        placeholder="no limit"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        aria-invalid={bad}
        data-testid="keep-current-cost-limit"
      />
      <span className="text-xs text-muted-foreground">in a month (UTC). You are told once when it stops.</span>
      {bad && <span className="text-xs text-destructive">A number of dollars from 0.01 to 10000, or empty.</span>}
    </div>
  );
}

/** The new-agent form. Exported for its render test. */
export function KeepCurrentFields({
  input,
  onChange,
  folders,
}: {
  input: KeepCurrentInput;
  onChange: (next: KeepCurrentInput) => void;
  folders: string[];
}) {
  const set = (patch: Partial<KeepCurrentInput>) => onChange({ ...input, ...patch });
  return (
    <div className="space-y-5">
      <div className="space-y-1.5">
        <Label htmlFor="keep-current-name">Name</Label>
        <Input id="keep-current-name" value={input.name} onChange={(e) => set({ name: e.target.value })} placeholder="Competitor watch" maxLength={60} data-testid="keep-current-name" />
      </div>
      <Section title="What should it keep current?" hint="Plain words. This becomes the agent's instructions, and it goes to review like any document.">
        <Textarea
          value={input.instructions}
          onChange={(e) => set({ instructions: e.target.value })}
          placeholder="Check our competitors' pricing pages and suggest edits to our comparison pages."
          rows={4}
          data-testid="keep-current-instructions"
        />
      </Section>
      <Section title="What should it read?">
        <Radio name="kc-read" checked={input.readAll} onChange={() => set({ readAll: true })} testId="keep-current-read-all">
          The whole nest
        </Radio>
        <Radio name="kc-read" checked={!input.readAll} onChange={() => set({ readAll: false })} testId="keep-current-read-folders">
          Only these folders
        </Radio>
        {!input.readAll &&
          (folders.length ? (
            <div className="ml-6 max-h-40 overflow-y-auto rounded-md border px-2 py-1.5 space-y-0.5">
              {folders.map((f) => (
                <label key={f} className="flex items-center gap-2 text-sm cursor-pointer" style={{ paddingLeft: `${(f.split("/").length - 1) * 1}rem` }}>
                  <input
                    type="checkbox"
                    className="accent-primary"
                    checked={input.read.includes(f)}
                    onChange={(e) => set({ read: e.target.checked ? [...input.read, f] : input.read.filter((x) => x !== f) })}
                    data-testid={`keep-current-folder-${f}`}
                  />
                  {f.split("/").pop()}
                </label>
              ))}
            </div>
          ) : (
            <p className="ml-6 text-xs text-muted-foreground">This nest has no folders yet.</p>
          ))}
      </Section>
      <Section title="What may it do?" hint="It never publishes. Everything it suggests goes to a reviewer.">
        <Radio name="kc-propose" checked={input.suggestEdits} onChange={() => set({ suggestEdits: true })} testId="keep-current-suggest">
          Suggest edits to what it reads
        </Radio>
        <Radio name="kc-propose" checked={!input.suggestEdits} onChange={() => set({ suggestEdits: false })} testId="keep-current-comment-only">
          Only leave comments
        </Radio>
      </Section>
      <Section title="How often?" hint="Runs are skipped until the instructions are published. Daily and weekly runs keep your local time when the clocks change.">
        <CadencePicker name="kc-cadence" value={input.cadence} onChange={(cadence) => set({ cadence })} />
        <WhenPicker cadence={input.cadence} time={input.time} weekday={input.weekday} onChange={set} />
      </Section>
      <Section title="How much per run?">
        <div className="flex flex-wrap gap-x-4 gap-y-1.5">
          {EFFORTS.map((e) => (
            <Radio key={e} name="kc-effort" checked={input.effort === e} onChange={() => set({ effort: e })} testId={`keep-current-effort-${e}`}>
              {EFFORT_LABEL[e]}
            </Radio>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">At most {effortText(PRESETS[input.effort])}.</p>
        <CostLimitField value={input.costLimit} onChange={(costLimit) => set({ costLimit })} />
      </Section>
    </div>
  );
}

export const EMPTY_INPUT: KeepCurrentInput = {
  name: "",
  instructions: "",
  readAll: true,
  read: [],
  suggestEdits: true,
  cadence: "weekly",
  time: "08:00",
  weekday: 1,
  effort: "standard",
  costLimit: "",
};

export function KeepCurrentSetup({
  nestId,
  agentId,
  onSaved,
  onClose,
  onMoreSettings,
}: {
  nestId: string;
  /** An existing agent: show where it stands. Leave out for a new one. */
  agentId?: string | null;
  onSaved: (nodeId: string) => void;
  onClose: () => void;
  /** Open the full settings form for this agent. */
  onMoreSettings: (nodeId: string) => void;
}) {
  const [id, setId] = useState<string | null>(agentId ?? null);
  const [input, setInput] = useState<KeepCurrentInput>(EMPTY_INPUT);
  const [folders, setFolders] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Existing agent state.
  const [name, setName] = useState("");
  const [text, setText] = useState("");
  const [savedText, setSavedText] = useState("");
  const [instructions, setInstructions] = useState<InstructionsState>("approved");
  const [hasApproved, setHasApproved] = useState(true);
  const [reviewers, setReviewers] = useState<string[]>([]);
  const [schedule, setSchedule] = useState<Schedule | null>(null);
  const [lastRun, setLastRun] = useState<{ status: string; skipped?: string | null } | null>(null);
  const [stats, setStats] = useState<AgentStats | null>(null);
  const [loading, setLoading] = useState(!!agentId);
  const [testRun, setTestRun] = useState<{ status: string; trace: MetacognitionTrace | null } | null>(null);
  const [agent, setAgent] = useState<MetacognitionAgent | null>(null);
  const [limitText, setLimitText] = useState("");
  const mounted = useRef(true);
  useEffect(() => () => void (mounted.current = false), []);

  useEffect(() => {
    listNestFolderPaths(nestId).then(setFolders).catch(() => setFolders([]));
  }, [nestId]);

  const load = useCallback(
    async (nodeId: string) => {
      const [node, approved, approvers, schedules, runs, st, agents] = await Promise.all([
        getNode(nestId, nodeId).then((r) => r.node),
        // Only a 404 means "no approved version"; any other failure is shown.
        getNode(nestId, nodeId, true).then(
          () => true,
          (e: ApiError) => {
            if (e?.status === 404) return false;
            throw e;
          },
        ),
        getNodeApprovers(nestId, nodeId).then((r) => r.approvers.map((a) => a.name || a.email)).catch(() => [] as string[]),
        listSchedules(nestId).catch(() => [] as Schedule[]),
        listRuns(nestId, nodeId, 10).catch(() => []),
        getMetacognitionStats(nestId, nodeId, 30, 1).catch(() => null),
        listMetacognitionAgents(nestId).catch(() => [] as MetacognitionAgent[]),
      ]);
      const a = agents.find((x) => x.node_id === nodeId) ?? null;
      setAgent(a);
      setLimitText(a?.cost_limit_usd ? String(a.cost_limit_usd) : "");
      setName(node?.title ?? nodeId);
      setText(String(node?.content ?? ""));
      setSavedText(String(node?.content ?? ""));
      setInstructions(instructionsStateOf(node?.status));
      setHasApproved(approved);
      setReviewers(approvers);
      setSchedule(schedules.find((s) => s.agent_node === nodeId) ?? null);
      // A test run is not "the last run": it files nothing and skips nothing.
      const r = runs.find((x) => !(x.trace as MetacognitionTrace | null)?.dry_run && !String(x.triggered_by ?? "").startsWith("test:"));
      setLastRun(r ? { status: r.status, skipped: (r.trace as MetacognitionTrace | null)?.skipped ?? null } : null);
      setStats(st);
    },
    [nestId],
  );

  useEffect(() => {
    if (!id) return;
    setLoading(true);
    load(id)
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load the agent"))
      .finally(() => setLoading(false));
  }, [id, load]);

  const act = async (what: string, fn: () => Promise<void>) => {
    setBusy(what);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(null);
    }
  };

  const lines = useMemo(
    () => statusLines({ instructions, hasApproved, reviewers, schedule, lastRun, costLimit: agent?.cost_limit_usd ?? null }),
    [instructions, hasApproved, reviewers, schedule, lastRun, agent],
  );

  if (!id) {
    return (
      <div className="rounded-lg border p-4 space-y-5" data-testid="keep-current-setup">
        <div>
          <h3 className="text-base font-semibold">Set up an agent that keeps this nest current</h3>
          <p className="text-sm text-muted-foreground">Say what to keep current, what it reads and how often. It suggests changes; a reviewer decides.</p>
        </div>
        <KeepCurrentFields input={input} onChange={setInput} folders={folders} />
        {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={!!busy}>
            Cancel
          </Button>
          <Button
            onClick={() =>
              act("save", async () => {
                const r = await setUpKeepCurrent(keepCurrentOps(nestId), input);
                setId(r.nodeId);
                onSaved(r.nodeId);
                // The document exists either way; a half-done set-up says so on the agent's view.
                if (r.problem) throw new Error(r.problem);
              })
            }
            disabled={
              !!busy ||
              !input.name.trim() ||
              !input.instructions.trim() ||
              (!input.readAll && input.read.length === 0) ||
              parseCostLimit(input.costLimit) === "invalid"
            }
            data-testid="keep-current-save"
          >
            {busy === "save" ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Save className="mr-1.5 h-4 w-4" />}
            Save
          </Button>
        </div>
      </div>
    );
  }

  // Start a test run, then follow it until it ends (a run is capped at 30 minutes).
  const runTest = () =>
    act("test", async () => {
      const { run_id } = await runMetacognitionAgent(nestId, id, { dryRun: true });
      setTestRun({ status: "running", trace: null });
      for (let i = 0; i < 900 && mounted.current; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        const run = await getRun(run_id);
        if (run.status !== "running") {
          if (mounted.current) setTestRun({ status: run.status, trace: run.trace as MetacognitionTrace | null });
          break;
        }
      }
      if (mounted.current) await load(id);
    });

  // The settings as stored, with only the limit changed (channels are kept by the server).
  const saveLimit = () =>
    act("limit", async () => {
      const c = parseCostLimit(limitText);
      if (!agent || c === "invalid") return;
      const { persona, scope, caps, feeds, mcp_servers, model, notify, enabled } = agent;
      await saveMetacognitionAgent(nestId, id, {
        persona: { name: persona.name, avatar: persona.avatar },
        scope,
        caps,
        feeds,
        mcp_servers,
        model,
        notify,
        enabled,
        cost_limit_usd: c,
      });
      await load(id);
    });
  const limitChanged = (agent?.cost_limit_usd ?? null) !== parseCostLimit(limitText);

  const unchanged = text.trim() === savedText.trim();
  const cadence = schedule ? cadenceOf(schedule.every_minutes) : "off";
  const time = schedule?.at_time ?? "08:00";
  const weekday = schedule?.weekday ?? 1;
  const applyTiming = (next: Cadence, when = { time, weekday }) =>
    act("cadence", async () => {
      if (next === "off") {
        if (schedule) await deleteSchedule(nestId, schedule.id);
      } else {
        const timing = scheduleTiming(next, when.time, when.weekday);
        if (schedule) await updateSchedule(nestId, schedule.id, timing);
        else await createSchedule(nestId, { agent_node: id, ...timing });
      }
      await load(id);
    });

  return (
    <div className="rounded-lg border p-4 space-y-5" data-testid="keep-current-setup">
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="text-base font-semibold [overflow-wrap:anywhere]">{name || "Agent"}</h3>
          <p className="text-sm text-muted-foreground">Keeps this nest current. It suggests changes; a reviewer decides.</p>
        </div>
        <Button variant="outline" size="sm" onClick={() => onMoreSettings(id)} data-testid="keep-current-more">
          <Settings2 className="mr-1.5 h-3.5 w-3.5" /> More settings
        </Button>
      </div>
      {loading ? (
        <div className="py-6 text-center text-muted-foreground">
          <Loader2 className="inline h-4 w-4 animate-spin" />
        </div>
      ) : (
        <>
          <KeepCurrentStatus lines={lines} stats={stats} />
          <Section title="What should it keep current?" hint="A change goes to review. The published instructions run until it is published.">
            <Textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} data-testid="keep-current-instructions" />
            <div className="flex justify-end">
              <Button
                variant="outline"
                size="sm"
                disabled={!!busy || !text.trim() || (unchanged && instructions !== "draft")}
                onClick={() =>
                  act("text", async () => {
                    // An unsent draft with no edit: just send it for review.
                    if (unchanged) await keepCurrentOps(nestId).submitForReview(id);
                    else setInstructions(await changeInstructions(keepCurrentOps(nestId), id, text));
                    await load(id);
                  })
                }
                data-testid="keep-current-save-instructions"
              >
                {busy === "text" && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                {unchanged && instructions === "draft" ? "Send for review" : "Save new instructions"}
              </Button>
            </div>
          </Section>
          <Section title="How often?">
            <CadencePicker name={`kc-cadence-${id}`} value={cadence} onChange={(c) => applyTiming(c)} />
            <WhenPicker
              cadence={cadence}
              time={time}
              weekday={weekday}
              disabled={!!busy}
              onChange={(when) => cadence !== "custom" && applyTiming(cadence, when)}
            />
            {schedule && (
              <label className="flex items-center gap-2 pt-1 text-sm">
                <Switch
                  checked={!schedule.enabled}
                  onCheckedChange={(paused) =>
                    act("pause", async () => {
                      await updateSchedule(nestId, schedule.id, { enabled: !paused });
                      await load(id);
                    })
                  }
                  data-testid="keep-current-pause"
                />
                Paused
              </label>
            )}
          </Section>
          {agent && (
            <Section title="How much may it cost?">
              <div className="flex flex-wrap items-center gap-2">
                <CostLimitField value={limitText} onChange={setLimitText} disabled={!!busy} />
                <Button
                  variant="outline"
                  size="sm"
                  onClick={saveLimit}
                  disabled={!!busy || !limitChanged || parseCostLimit(limitText) === "invalid"}
                  data-testid="keep-current-save-limit"
                >
                  {busy === "limit" && <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />}
                  Save limit
                </Button>
              </div>
            </Section>
          )}
          {testRun && <TestRunReport status={testRun.status} trace={testRun.trace} />}
          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <p className="mr-auto text-xs text-muted-foreground">
              Test run shows what it would do and files nothing; before it is published it tries your latest text. Run now uses the published instructions, and what it suggests goes to review.
            </p>
            <Button variant="outline" onClick={onClose} disabled={!!busy}>
              Done
            </Button>
            <Button variant="outline" onClick={runTest} disabled={!!busy} data-testid="keep-current-test-run">
              {busy === "test" ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <FlaskConical className="mr-1.5 h-4 w-4" />}
              Test run
            </Button>
            <Button
              onClick={() =>
                act("run", async () => {
                  await runMetacognitionAgent(nestId, id);
                  await load(id);
                })
              }
              disabled={!!busy || !hasApproved}
              title={hasApproved ? undefined : "The instructions have no published version yet"}
              data-testid="keep-current-run"
            >
              {busy === "run" ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Play className="mr-1.5 h-4 w-4" />}
              Run now
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
