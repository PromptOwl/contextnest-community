/**
 * WelcomeScreen — first-run onboarding (PO-1185), in the final flow of the
 * onboarding doc "ContextNest onboarding for non-technical users". Shown in
 * place of the nest list for a signed-in person with no nest of their own,
 * and from All nests via "Getting started". One step open at a time:
 *
 *   1. Start with your website — paste the site and pick a role; "Build my
 *      nest" makes "<Name>'s nest" and starts reading the site
 *   2. Watch it learn          — the distill's real progress, in plain words
 *   3. Check five facts        — Looks right (approve) / Edit / Remove
 *   4. Ask it something        — Hootie answers from the nest
 *   5. Pick what this nest is for — five recipe cards, the role's pre-picked;
 *      the recipe goes on the nest that already holds the site's drafts
 *   6. Add more sources        — Upload files; GitHub and Google Drive once
 *      the server switches them on (state.sources); Skip for now
 *   7. Connect your AI tool    — chat apps and coding agents side by side,
 *      Claude open first (the plugin where it fits, a custom connector as the
 *      fallback); the MCP URL, API keys and other agents under Advanced
 *   8. Invite a reviewer       — one email field
 *
 * The setup checklist at the top sums up the four things a new nest needs.
 * "Later, not now": Slack shows only once the nest is a few days old.
 *
 * Pure logic lives in lib/first-run.ts and lib/onboarding.ts; the server
 * calls are /onboarding/* plus the ordinary approve, archive, upload and share
 * routes. Motion is tied to real events only: a spinner while a request or a
 * poll is in flight, the progress bar moving as the distill job reports steps.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { toast } from "sonner";
import {
  ArrowRight,
  Check,
  ChevronRight,
  CircleDashed,
  ExternalLink,
  Github,
  HardDrive,
  Info,
  Loader2,
  MessageSquare,
  Pencil,
  ThumbsUp,
  TriangleAlert,
  Upload,
  X,
} from "lucide-react";
import * as api from "../lib/api";
import {
  connectionLabel,
  generalInstructionsUrl,
  harnessTiles,
  slackReturn,
  slackTile,
  type HarnessTile,
  type OnboardingState,
  WELCOME_REOPEN_HINT,
} from "../lib/onboarding";
import {
  CLAUDE_PLUGIN_STEPS,
  FIRST_RUN_ROLES,
  FIRST_RUN_STEPS,
  FIRST_RUN_TOOLTIPS,
  AI_TOOL_GROUPS,
  DEFAULT_AI_TOOL,
  aiTool,
  toolSteps,
  UPLOAD_ACCEPT,
  claudeConnectorSteps,
  factPreview,
  factsSummary,
  factsToCheck,
  firstRunStore,
  isEmail,
  learnView,
  looksRightAction,
  nextStep,
  pluginFits,
  readFirstRunProgress,
  recipeCards,
  recipeOutcome,
  recipeStepView,
  setupChecklist,
  slackSuggestionDue,
  sourceButtons,
  stepEvent,
  suggestedRecipe,
  uploadKind,
  uploadTitle,
  websiteUrl,
  writeFirstRunProgress,
  type FactVerdict,
  type FirstRunProgress,
  type FirstRunRole,
  type FirstRunStepId,
} from "../lib/first-run";
import { HOOTIE_OPEN_EVENT } from "../lib/hootie-panel";
import { distillPath } from "../lib/distill";
import { track } from "../lib/analytics";
import { DistillAgentPrompt, DistillProgress, useDistillJob } from "./distill/DistillProgress";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useRecipes } from "./recipes/RecipePicker";
import { HarnessStep } from "./recipes/HarnessStep";
import { type HarnessKind, type RecipeApplied } from "../lib/recipes";
import { CopyButton } from "@/components/ui/copy-button";
import { cn } from "@/lib/utils";

export const ONBOARDING_QUERY_KEY = ["onboarding"] as const;

/** Write the onboarding state after a change. A read already in flight is older: it is cancelled, so it cannot put that state back. */
export async function putOnboardingState(qc: QueryClient, state: OnboardingState): Promise<void> {
  await qc.cancelQueries({ queryKey: ONBOARDING_QUERY_KEY, exact: true });
  qc.setQueryData(ONBOARDING_QUERY_KEY, state);
}

interface Props {
  state: OnboardingState;
  logoUrl: string;
  userName?: string | null;
  /** The signed-in person's email: the flow's progress is kept in this tab for them. Absent: nothing is kept. */
  userEmail?: string | null;
  onOpenNest: (nest: { id: string; name: string }) => void;
  /** Open one document of the nest (a fact's Edit). */
  onOpenDocument?: (nest: { id: string; name: string }, nodeId: string) => void;
  onManageKeys: () => void;
  /** Closed locally after Skip / Done (the server is told first). */
  onClosed: () => void;
}

/** A small (i) that explains a word in one line. */
function Tip({ text, label }: { text: string; label: string }) {
  return (
    <TooltipProvider delayDuration={150}>
      <Tooltip>
        <TooltipTrigger asChild>
          <button type="button" className="inline-flex text-muted-foreground hover:text-foreground" aria-label={`About ${label}`}>
            <Info className="h-3.5 w-3.5" aria-hidden />
          </button>
        </TooltipTrigger>
        <TooltipContent className="max-w-xs text-xs">{text}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/**
 * One step of the flow. Open: its body shows. Done and closed: its title and
 * a check, and a click opens it again. Not reached yet: its title, muted.
 */
function Step({
  id,
  n,
  title,
  description,
  open,
  done,
  reached,
  onOpen,
  tip,
  children,
}: {
  id: FirstRunStepId;
  n: number;
  title: string;
  description: string;
  open: boolean;
  done: boolean;
  reached: boolean;
  onOpen: () => void;
  tip?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className="grid gap-4 sm:grid-cols-[2rem_1fr]" aria-labelledby={`welcome-step-${id}`} data-testid={`welcome-step-${id}`} data-state={open ? "open" : done ? "done" : "closed"}>
      <div
        className={cn(
          "flex h-7 w-7 items-center justify-center rounded-full border text-xs font-medium",
          done && !open ? "border-primary bg-primary text-primary-foreground" : open ? "border-primary text-foreground" : "text-muted-foreground",
        )}
        aria-hidden
      >
        {done && !open ? <Check className="h-3.5 w-3.5" /> : n}
      </div>
      <div className="min-w-0 space-y-3">
        <div>
          <h2 id={`welcome-step-${id}`} className={cn("flex items-center gap-1.5 text-base font-semibold tracking-tight", !open && !done && "text-muted-foreground")}>
            {reached && !open ? (
              <button type="button" className="inline-flex items-center gap-1 hover:underline" onClick={onOpen}>
                {title} <ChevronRight className="h-3.5 w-3.5" aria-hidden />
              </button>
            ) : (
              title
            )}
            {open && tip}
          </h2>
          {open && <p className="mt-0.5 text-sm text-muted-foreground">{description}</p>}
        </div>
        {open && children}
      </div>
    </section>
  );
}

/** The setup checklist: the four things a new nest needs, ticked as they happen. */
function SetupChecklist({ items, onGo }: { items: ReturnType<typeof setupChecklist>; onGo: (step: FirstRunStepId) => void }) {
  const left = items.filter((i) => !i.done).length;
  return (
    <Card data-testid="setup-checklist">
      <CardContent className="space-y-2 pt-4">
        <p className="text-sm font-medium">{left ? `Set up your nest: ${items.length - left} of ${items.length} done` : "Your nest is set up"}</p>
        <ul className="grid gap-1.5 sm:grid-cols-2">
          {items.map((i) => (
            <li key={i.id}>
              <button
                type="button"
                className={cn("flex items-center gap-2 text-left text-sm", i.done ? "text-muted-foreground line-through" : "hover:underline")}
                onClick={() => onGo(i.step)}
                data-testid={`checklist-${i.id}`}
                data-done={i.done ? "true" : "false"}
              >
                {i.done ? <Check className="h-3.5 w-3.5 text-emerald-600" aria-hidden /> : <CircleDashed className="h-3.5 w-3.5 text-muted-foreground" aria-hidden />}
                {i.label}
              </button>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

function Monogram({ tile, logoUrl }: { tile: HarnessTile; logoUrl: string }) {
  if (tile.id === "hootie") return <img src={logoUrl} alt="" className="h-6 w-6 object-contain" />;
  return (
    <span className="flex h-6 w-6 items-center justify-center rounded-md bg-muted text-xs font-semibold text-muted-foreground" aria-hidden>
      {tile.name.charAt(0)}
    </span>
  );
}

function Markdown({ text }: { text: string }) {
  return (
    <article className="prose prose-sm dark:prose-invert max-w-none prose-pre:text-xs prose-code:before:content-none prose-code:after:content-none prose-code:break-all">
      <ReactMarkdown remarkPlugins={[remarkGfm]} components={{ a: ({ node: _n, ...p }) => <a {...p} target="_blank" rel="noopener noreferrer" /> }}>
        {text}
      </ReactMarkdown>
    </article>
  );
}

/** The connect proof for one open tile: polls while the tile is open and not yet proven. */
function ConnectionCheck({ tile, nestId }: { tile: Pick<HarnessTile, "id" | "name" | "clientPattern">; nestId: string }) {
  // The moment the tile opened: only reads after it count for this tile.
  const [since] = useState(() => new Date(Date.now() - 5_000).toISOString());
  const q = useQuery({
    queryKey: ["onboarding", "connection", nestId, tile.id, since],
    queryFn: () => api.getConnectionEvidence(nestId, since),
    refetchInterval: (query) => (query.state.data?.connected ? false : 3_000),
    refetchIntervalInBackground: false,
  });
  const label = connectionLabel(q.data, tile);
  return (
    <div
      className={cn(
        "flex items-center gap-2 rounded-md border px-3 py-2 text-sm",
        label.state === "connected" && "border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-100",
      )}
      role="status"
      data-testid={`connection-${tile.id}`}
    >
      {label.state === "waiting" ? (
        <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" aria-hidden />
      ) : (
        <Check className="h-4 w-4 shrink-0" aria-hidden />
      )}
      <span>
        {label.text}
        {label.state === "waiting" && <span className="text-muted-foreground"> — ask it to list the documents in your nest.</span>}
        {label.state === "other" && <span className="text-muted-foreground"> If that was {tile.name}, it is connected.</span>}
      </span>
    </div>
  );
}

function TilePanel({ tile, state, onOpenNest, onManageKeys }: { tile: HarnessTile; state: OnboardingState; onOpenNest: Props["onOpenNest"]; onManageKeys: () => void }) {
  const nest = state.nest!;
  return (
    <Card className="border-dashed" data-testid={`tile-panel-${tile.id}`}>
      <CardContent className="space-y-4 pt-5">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-semibold">{tile.name}</h3>
          <span className="text-sm text-muted-foreground">{tile.maker}</span>
          {!tile.confirmed && (
            <Badge variant="secondary" className="gap-1">
              <TriangleAlert className="h-3 w-3" aria-hidden /> Steps not confirmed
            </Badge>
          )}
        </div>
        <div className="min-w-0">
          <div className="mb-1 flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-muted-foreground">This nest's MCP URL</span>
            <CopyButton text={nest.mcp_url} variant="ghost" className="h-6 px-2" />
          </div>
          <pre className="overflow-x-auto rounded bg-muted px-3 py-2 font-mono text-xs">{nest.mcp_url}</pre>
        </div>
        {tile.inApp && (
          <Button
            onClick={() => {
              onOpenNest(nest);
              // The panel lives under the shell; open it once the nest page is up.
              setTimeout(() => window.dispatchEvent(new Event(HOOTIE_OPEN_EVENT)), 0);
            }}
          >
            <MessageSquare className="mr-2 h-4 w-4" /> Ask Hootie about {nest.name}
          </Button>
        )}
        <Markdown text={tile.steps} />
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          {tile.source && (
            <a className="inline-flex items-center gap-1 underline-offset-2 hover:underline" href={tile.source} target="_blank" rel="noopener noreferrer">
              {tile.name} documentation <ExternalLink className="h-3 w-3" />
            </a>
          )}
          <a className="inline-flex items-center gap-1 underline-offset-2 hover:underline" href={generalInstructionsUrl(state.server_url)} target="_blank" rel="noopener noreferrer">
            General MCP instructions <ExternalLink className="h-3 w-3" />
          </a>
          {tile.auth === "key" && !state.open_mode && (
            <button type="button" className="underline-offset-2 hover:underline" onClick={onManageKeys}>
              Create an API key
            </button>
          )}
        </div>
        <ConnectionCheck tile={tile} nestId={nest.id} />
      </CardContent>
    </Card>
  );
}

function SlackCard({ state }: { state: OnboardingState }) {
  const s = slackTile(state.connectors.slack, !!state.nest);
  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-sm">
          <MessageSquare className="h-4 w-4 text-muted-foreground" aria-hidden /> Connect Slack
        </CardTitle>
        <CardDescription>{s.text}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {s.action === "connect" && state.nest && (
          <Button asChild variant="outline">
            <a href={api.slackConnectUrl(state.nest.id)}>Connect Slack</a>
          </Button>
        )}
        {s.action === "connected" && (
          <p className="flex items-center gap-1.5 text-sm text-emerald-700 dark:text-emerald-400" data-testid="slack-connected">
            <Check className="h-4 w-4" /> Connected
          </p>
        )}
        {s.action === "admin" && state.connectors.slack.admin_settings_path && (
          <Button asChild variant="outline">
            <a href={state.connectors.slack.admin_settings_path}>Open Server settings</a>
          </Button>
        )}
        {s.action === "blocked" && !!s.contacts?.length && (
          <p className="text-sm text-muted-foreground" data-testid="slack-admin-contacts">
            Ask a server admin:{" "}
            {s.contacts.map((c, i) => (
              <span key={c.email ?? c.name ?? i}>
                {i > 0 && ", "}
                {c.email ? (
                  <a className="underline" href={`mailto:${c.email}`}>
                    {c.name ? `${c.name} (${c.email})` : c.email}
                  </a>
                ) : (
                  c.name
                )}
              </span>
            ))}
          </p>
        )}
        {(s.action === "connect" || s.action === "connected") && <p className="text-xs text-muted-foreground">{state.connectors.slack.disclosure}</p>}
      </CardContent>
    </Card>
  );
}


/** One fact to check: the draft's title and the start of its text, with Looks right / Edit / Remove. */
function FactCard({
  nest,
  node,
  verdict,
  onVerdict,
  onEdit,
}: {
  nest: { id: string; name: string };
  node: { id: string; title: string };
  verdict: FactVerdict | undefined;
  onVerdict: (v: FactVerdict) => void;
  onEdit?: () => void;
}) {
  const [busy, setBusy] = useState<FactVerdict | null>(null);
  const [held, setHeld] = useState(false);
  const q = useQuery({ queryKey: ["onboarding", "fact", nest.id, node.id], queryFn: () => api.getNode(nest.id, node.id), staleTime: 60_000 });
  const preview = factPreview(q.data?.node?.content);
  const act = async (v: FactVerdict) => {
    setBusy(v);
    try {
      if (v === "approved") {
        // Decide on the fact as it is now, not as it was cached.
        const fresh = await q.refetch();
        const fact = fresh.data?.node;
        if (fresh.error || !fact) throw new Error("Couldn't read that fact just now. Try again in a moment.");
        const how = looksRightAction(fact?.status);
        if (how === "approve") await api.approveNode(nest.id, node.id, "Checked on the welcome screen", fact?.version);
        else if (how === "publish") {
          const res = (await api.updateNode(nest.id, node.id, { status: "published", changeNote: "Checked on the welcome screen" }, fact?.version)) as { node?: { status?: string } };
          if (!res?.node) throw new Error("The server didn't say where that fact stands. Open it to check.");
          // With review on, the edit is kept as a draft for a reviewer: not
          // approved, and Looks right is not offered again (it would only save
          // the same edit once more). Remove stays.
          if (res.node.status !== "published") {
            setHeld(true);
            return;
          }
        } else if (how === null) throw new Error("That fact can't be approved from here. Open it to see where it stands.");
        // how === "live": already published, nothing to send.
      } else await api.archiveNode(nest.id, node.id, "Removed on the welcome screen");
      onVerdict(v);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : v === "approved" ? "That fact was not approved." : "That fact was not removed.");
    } finally {
      setBusy(null);
    }
  };
  return (
    <Card className={cn(verdict && "opacity-70")} data-testid={`fact-${node.id}`} data-verdict={verdict ?? ""}>
      <CardContent className="space-y-2 pt-4">
        <p className="font-medium">{node.title}</p>
        {q.isLoading ? (
          <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label="Loading" />
        ) : (
          preview && <p className="text-sm text-muted-foreground">{preview}</p>
        )}
        {verdict ? (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
            <Check className="h-3.5 w-3.5" aria-hidden /> {verdict === "approved" ? "Approved" : "Removed"}
          </p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {held ? (
              <p className="text-xs text-muted-foreground" role="status" data-testid={`fact-held-${node.id}`}>
                This nest has review on, so a reviewer publishes this fact.
              </p>
            ) : (
              <Button size="sm" onClick={() => void act("approved")} disabled={!!busy || !q.data} data-testid={`fact-approve-${node.id}`}>
                {busy === "approved" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <ThumbsUp className="mr-1.5 h-3.5 w-3.5" />}
                Looks right
              </Button>
            )}
            {onEdit && (
              <Button size="sm" variant="outline" onClick={onEdit} disabled={!!busy}>
                <Pencil className="mr-1.5 h-3.5 w-3.5" /> Edit
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={() => void act("removed")} disabled={!!busy} data-testid={`fact-remove-${node.id}`}>
              {busy === "removed" ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <X className="mr-1.5 h-3.5 w-3.5" />}
              Remove
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** One AI tool's guided screen: its steps on this server, the key steps as a fallback, and the connect proof. */
export function OtherToolPanel({ id, state, onManageKeys }: { id: string; state: OnboardingState; onManageKeys: () => void }) {
  const nest = state.nest!;
  const tool = aiTool(id);
  const s = toolSteps(id, {
    serverUrl: state.server_url,
    serverMcpUrl: nest.server_mcp_url,
    nestMcpUrl: nest.mcp_url,
    oauth: state.mcp_oauth_enabled,
    openMode: state.open_mode,
  });
  if (!tool || !s) return null;
  const makeKey = (
    <Button variant="outline" size="sm" onClick={onManageKeys}>
      Create an API key
    </Button>
  );
  return (
    <Card data-testid={`other-tool-${id}`}>
      <CardContent className="space-y-3 pt-4">
        <Markdown text={s.steps} />
        {s.needsKey && makeKey}
        {s.keyFallback && (
          <details className="text-sm" data-testid={`other-tool-key-${id}`}>
            <summary className="cursor-pointer text-muted-foreground underline-offset-2 hover:underline">Sign-in not working? Use an API key instead.</summary>
            <div className="mt-3 space-y-3">
              <Markdown text={s.keyFallback} />
              {makeKey}
            </div>
          </details>
        )}
        <a className="inline-flex items-center gap-1 text-xs text-muted-foreground underline-offset-2 hover:underline" href={s.docs} target="_blank" rel="noopener noreferrer">
          {tool.name} documentation <ExternalLink className="h-3 w-3" />
        </a>
        <ConnectionCheck tile={tool} nestId={nest.id} />
      </CardContent>
    </Card>
  );
}

/** The two buttons every step ends with: go on, and (where it makes sense) skip. */
function StepActions({ onNext, nextLabel = "Continue", busy, disabled, onSkip, skipLabel = "Skip for now", testId }: {
  onNext?: () => void;
  nextLabel?: string;
  busy?: boolean;
  disabled?: boolean;
  onSkip?: () => void;
  skipLabel?: string;
  testId?: string;
}) {
  return (
    <div className="flex flex-wrap items-center gap-2 pt-1">
      {onNext && (
        <Button onClick={onNext} disabled={busy || disabled} data-testid={testId}>
          {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
          {nextLabel} {!busy && <ArrowRight className="ml-1.5 h-4 w-4" />}
        </Button>
      )}
      {onSkip && (
        <Button variant="ghost" onClick={onSkip} disabled={busy}>
          {skipLabel}
        </Button>
      )}
    </div>
  );
}

export function WelcomeScreen({ state, logoUrl, userName, userEmail, onOpenNest, onOpenDocument, onManageKeys, onClosed }: Props) {
  const qc = useQueryClient();
  const nest = state.nest;
  // Ask Hootie and a fact's Edit leave the screen: what the person did comes back in this tab.
  const [kept] = useState(() => (userEmail && nest ? readFirstRunProgress(firstRunStore(), userEmail, nest.id) : null));
  // Reopened with a nest already made: every step can be opened, in any order.
  const [step, setStep] = useState<FirstRunStepId>(kept?.step ?? "website");
  const [reached, setReached] = useState<Set<FirstRunStepId>>(() => new Set(nest ? FIRST_RUN_STEPS.map((s) => s.id) : ["website"]));
  const [done, setDone] = useState<Set<FirstRunStepId>>(() => new Set(kept?.done));
  const [closing, setClosing] = useState(false);

  // 1. website
  const [site, setSite] = useState(kept?.site ?? "");
  const [role, setRole] = useState<FirstRunRole | null>(kept?.role ?? null);
  const [building, setBuilding] = useState(false);
  const [siteError, setSiteError] = useState<string | null>(null);
  // 2. learn
  const [jobId, setJobId] = useState<string | null>(kept?.jobId ?? null);
  const [agentPrompt, setAgentPrompt] = useState<{ reason: string; prompt: string } | null>(kept?.agentPrompt ?? null);
  const jobQuery = useDistillJob(jobId);
  const job = jobQuery.data?.job;
  // 3. check
  const [verdicts, setVerdicts] = useState<Record<string, FactVerdict>>(kept?.verdicts ?? {});
  // 4. ask
  const [asked, setAsked] = useState(kept?.asked ?? false);
  // 5. recipe
  const recipes = useRecipes();
  const cards = useMemo(() => recipeCards(recipes.data?.recipes), [recipes.data]);
  // The person's own pick; until they make one, the card for their role.
  const [pickedRecipe, setRecipe] = useState<string | null>(kept?.pickedRecipe ?? null);
  const recipe = pickedRecipe ?? suggestedRecipe(role, cards);
  const [applying, setApplying] = useState(false);
  const [applied, setApplied] = useState<{ result: RecipeApplied; name: string } | null>(null);
  // 6. sources
  const fileInput = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  const [uploaded, setUploaded] = useState(kept?.uploaded ?? 0);
  // 7. connect
  const [openTile, setOpenTile] = useState<string | null>(null);
  const [tool, setTool] = useState<string>(DEFAULT_AI_TOOL);
  const [harness, setHarness] = useState<HarnessKind>("local");
  // 8. invite
  const [reviewer, setReviewer] = useState("");
  const [inviting, setInviting] = useState(false);
  const [invited, setInvited] = useState<string | null>(kept?.invited ?? null);
  const [inviteError, setInviteError] = useState<string | null>(null);

  const tiles = useMemo(
    () =>
      nest
        ? harnessTiles({ nest, serverUrl: state.server_url, openMode: state.open_mode, mcpOauthEnabled: state.mcp_oauth_enabled, hootieEnabled: state.hootie_enabled })
        : [],
    [nest, state.server_url, state.open_mode, state.mcp_oauth_enabled, state.hootie_enabled],
  );
  const claudeTile = tiles.find((t) => t.id === "claude") ?? null;
  const pluginFirst = pluginFits(state.server_url);

  // The connect proof for the checklist: any agent read of the nest counts.
  const [connectSince] = useState(() => kept?.connectSince ?? new Date(Date.now() - 5_000).toISOString());
  const proof = useQuery({
    queryKey: ["onboarding", "connection", nest?.id ?? "", "checklist", connectSince],
    queryFn: () => api.getConnectionEvidence(nest!.id, connectSince),
    enabled: !!nest && step === "connect",
    refetchInterval: (q) => (q.state.data?.connected ? false : 3_000),
    refetchIntervalInBackground: false,
  });
  const connected = !!proof.data?.connected;

  // Back from Slack's OAuth: say so once and drop the query string.
  useEffect(() => {
    const r = slackReturn(window.location.search);
    if (!r.returned) return;
    if (r.connected) toast.success("Slack is connected to your nest.");
    window.history.replaceState(null, "", `${window.location.pathname}${r.clean}`);
    void qc.invalidateQueries({ queryKey: ONBOARDING_QUERY_KEY });
  }, [qc]);

  // Keep the progress for this nest (WelcomeGate remounts the screen when its nest changes: nextScreenNest).
  const keep = (over: Partial<FirstRunProgress> = {}) => {
    if (!userEmail || !nest) return;
    writeFirstRunProgress(firstRunStore(), {
      who: userEmail, nest: nest.id, step, reached: [...reached], done: [...done], site, role, jobId, agentPrompt,
      verdicts, asked, pickedRecipe, uploaded, invited, connectSince, ...over,
    });
  };
  // Write only when the progress changes: a write on every render (polls) would put the record back
  // between a sign-out's clear and the page reload.
  useEffect(() => keep(), [userEmail, nest?.id, step, done, site, role, jobId, agentPrompt, verdicts, asked, pickedRecipe, uploaded, invited, connectSince]); // eslint-disable-line react-hooks/exhaustive-deps

  const goTo = (id: FirstRunStepId) => {
    setReached((r) => new Set(r).add(id));
    setStep(id);
  };
  /** Finish (or skip) a step and open the next. */
  const finish = (id: FirstRunStepId, outcome: "done" | "skipped" = "done", to?: FirstRunStepId | null) => {
    const e = stepEvent(id, outcome);
    track(e.event, e.props);
    if (outcome === "done") setDone((d) => new Set(d).add(id));
    const next = to === undefined ? nextStep(id) : to;
    if (next) goTo(next);
  };

  const checklist = setupChecklist({
    website: done.has("website") && (!!jobId || !!agentPrompt),
    sources: uploaded > 0,
    connected,
    asked,
  });

  // ─── actions ──────────────────────────────────────────────────────────────

  const ensureNest = async () => {
    if (nest) return nest;
    const out = await api.createMyNest();
    await putOnboardingState(qc, out.state);
    void qc.invalidateQueries({ queryKey: ["nests"] });
    return out.state.nest!;
  };

  const build = async (withSite: boolean) => {
    setSiteError(null);
    const url = withSite ? websiteUrl(site) : null;
    if (withSite && !url) {
      setSiteError("Enter your company website, like acme.com.");
      return;
    }
    setBuilding(true);
    try {
      const n = await ensureNest();
      if (!url) {
        finish("website", "skipped", "recipe");
        return;
      }
      // Its distill_completed / distill_failed come from the job poll below (distill-outcome.ts).
      const started = await api.startDistill(n.id, url, "onboarding");
      if (started.mode === "server") {
        setJobId(started.job.id);
        setAgentPrompt(null);
      } else {
        setJobId(null);
        setAgentPrompt({ reason: started.reason, prompt: started.prompt });
      }
      finish("website");
    } catch (err) {
      setSiteError(err instanceof Error ? err.message : "We could not read that website.");
    } finally {
      setBuilding(false);
    }
  };

  const pickRecipe = async () => {
    const id = recipe;
    if (id === "blank") {
      finish("recipe");
      return;
    }
    setApplying(true);
    try {
      const out = await api.applyMyNestRecipe(id);
      await putOnboardingState(qc, out.state);
      // Stay on the step so the person reads what was added; Continue moves on.
      if (out.recipe) setApplied({ result: out.recipe, name: cards.find((c) => c.id === id)?.label ?? "The recipe" });
      else finish("recipe");
    } catch (err) {
      const msg = err instanceof Error ? err.message : "The recipe could not be applied.";
      // A nest that already has a recipe keeps it; the flow goes on.
      if (/already has a recipe/i.test(msg)) {
        toast.message(msg);
        finish("recipe", "skipped");
      } else toast.error(msg);
    } finally {
      setApplying(false);
    }
  };

  const upload = async (list: FileList | null) => {
    if (!nest || !list?.length) return;
    const files = Array.from(list).filter((f) => uploadKind(f.name));
    const skipped = list.length - files.length;
    if (!files.length) {
      toast.error("Upload PDF or Markdown files.");
      return;
    }
    let made = 0;
    try {
      for (const f of files) {
        setUploading(f.name);
        try {
          if (uploadKind(f.name) === "pdf") await api.createPdfNode(nest.id, f, { title: uploadTitle(f.name) });
          else await api.createNode(nest.id, { title: uploadTitle(f.name), content: await f.text(), type: "document" });
          made++;
        } catch (err) {
          toast.error(`${f.name}: ${err instanceof Error ? err.message : "not uploaded"}`);
        }
      }
    } finally {
      setUploading(null);
      if (fileInput.current) fileInput.current.value = "";
    }
    if (made) {
      setUploaded((n) => n + made);
      toast.success(`Added ${made} ${made === 1 ? "file" : "files"}${skipped ? ` (skipped ${skipped} that were not PDF or Markdown)` : ""}.`);
    }
  };

  const invite = async () => {
    if (!nest) return;
    const email = reviewer.trim();
    if (!isEmail(email)) {
      setInviteError("Enter an email address.");
      return;
    }
    setInviting(true);
    setInviteError(null);
    try {
      // The ordinary nest share, as an editor, then the reviewer role: the
      // same two calls as Collaboration's "Invite as a reviewer".
      await api.addCollaborator(nest.id, { email, permission: "write" });
      try {
        await api.assignSteward(nest.id, { scope: "nest", users: [{ email, role: "reviewer" }] });
      } catch (err) {
        setInviteError(`Added ${email}, but could not make them a reviewer: ${err instanceof Error ? err.message : "unknown error"}`);
      }
      setInvited(email);
      setReviewer("");
      finish("invite", "done", null);
    } catch (err) {
      setInviteError(err instanceof Error ? err.message : "The invite was not sent.");
    } finally {
      setInviting(false);
    }
  };

  const close = async (thenOpen?: boolean) => {
    setClosing(true);
    try {
      const next = await api.dismissOnboarding();
      await putOnboardingState(qc, next);
      onClosed();
      if (thenOpen && nest) onOpenNest(nest);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not close the welcome screen.");
    } finally {
      setClosing(false);
    }
  };

  // ─── render ───────────────────────────────────────────────────────────────

  const first = (userName ?? "").trim().split(/\s+/)[0];
  const recipeView = recipeStepView(nest, !!state.recipe_set && !applied);
  // A failed apply leaves the cards usable, so Set up my nest can try again.
  const outcome = applied ? recipeOutcome(applied.result, applied.name) : null;
  const active = tiles.find((t) => t.id === openTile) ?? null;
  const facts = factsToCheck(job?.nodes);
  const steps = FIRST_RUN_STEPS.map((s, i) => ({ ...s, n: i + 1 }));
  const stepProps = (id: FirstRunStepId) => {
    const s = steps.find((x) => x.id === id)!;
    return { id, n: s.n, title: s.title, description: s.description, open: step === id, done: done.has(id), reached: reached.has(id), onOpen: () => goTo(id) };
  };
  const slackLater = !!nest && slackSuggestionDue(nest.created_at);

  return (
    <div className="mx-auto max-w-3xl space-y-8 py-6" data-testid="welcome-screen">
      <header className="flex items-start justify-between gap-4">
        <div className="flex items-start gap-3">
          <img src={logoUrl} alt="" className="mt-0.5 h-9 w-9 object-contain" />
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">{first ? `Welcome, ${first}` : "Welcome"}</h1>
            <p className="mt-1 flex items-center gap-1.5 text-sm text-muted-foreground">
              Build your team's knowledge base from your website, then use it from the AI tools you already work in.
              <Tip label="your nest" text={FIRST_RUN_TOOLTIPS.nest} />
            </p>
          </div>
        </div>
        <Button variant="ghost" size="sm" onClick={() => void close()} disabled={closing} data-testid="welcome-skip">
          Skip
        </Button>
      </header>

      {nest && <SetupChecklist items={checklist} onGo={goTo} />}

      {!nest && !state.can_create_nest ? (
        <p className="text-sm text-muted-foreground">Only a server admin can create nests on this server. Ask your admin to make one for you or share one with you.</p>
      ) : (
        <div className="space-y-7">
          <Step {...stepProps("website")} tip={<Tip label="the website box" text={FIRST_RUN_TOOLTIPS.website} />}>
            <div className="space-y-3">
              <Input
                value={site}
                onChange={(e) => setSite(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && void build(true)}
                placeholder="acme.com"
                inputMode="url"
                autoComplete="url"
                aria-label="Your company website"
                disabled={building}
                data-testid="welcome-website"
              />
              <div role="radiogroup" aria-label="Your role" className="flex flex-wrap gap-2">
                {FIRST_RUN_ROLES.map((r) => (
                  <button
                    key={r}
                    type="button"
                    role="radio"
                    aria-checked={role === r}
                    onClick={() => setRole(role === r ? null : r)}
                    className={cn("rounded-full border px-3 py-1 text-sm transition-colors hover:bg-muted/50", role === r && "border-primary bg-muted/60")}
                    data-testid={`welcome-role-${r.toLowerCase()}`}
                  >
                    {r}
                  </button>
                ))}
              </div>
              {siteError && (
                <p className="text-sm text-destructive" role="alert">
                  {siteError}
                </p>
              )}
              <StepActions
                onNext={() => void build(true)}
                nextLabel={nest ? "Read my website" : "Build my nest"}
                busy={building}
                testId="welcome-build"
                onSkip={() => void build(false)}
                skipLabel="I don't have a website"
              />
            </div>
          </Step>

          <Step {...stepProps("learn")}>
            {learnView({ agentPrompt, jobId, jobLost: jobQuery.isError && !jobQuery.data }) === "idle" ? (
              <div className="space-y-3">
                <p className="text-sm text-muted-foreground" role="status" data-testid="welcome-learn-idle">
                  No website is being read right now. Go back to step 1 to read one.
                </p>
                <StepActions onNext={() => goTo("website")} nextLabel="Read my website" onSkip={() => finish("learn", "skipped", "ask")} />
              </div>
            ) : agentPrompt ? (
              <div className="space-y-3">
                <DistillAgentPrompt reason={agentPrompt.reason} prompt={agentPrompt.prompt} />
                <StepActions onNext={() => finish("learn", "done", "ask")} nextLabel="My agent has read it" onSkip={() => finish("learn", "skipped", "ask")} />
              </div>
            ) : (
              <div className="space-y-3">
                <DistillProgress job={job} />
                {job?.status === "done" && <StepActions onNext={() => finish("learn")} nextLabel={job.nodes.length ? "Check the facts" : "Continue"} testId="welcome-learn-next" />}
                {job?.status === "failed" && <StepActions onNext={() => goTo("website")} nextLabel="Try another address" onSkip={() => finish("learn", "skipped", "recipe")} />}
              </div>
            )}
          </Step>

          <Step {...stepProps("check")}>
            {facts.length ? (
              <div className="space-y-3">
                {facts.map((f) => (
                  <FactCard
                    key={f.id}
                    nest={nest!}
                    node={f}
                    verdict={verdicts[f.id]}
                    onVerdict={(v) => setVerdicts((m) => ({ ...m, [f.id]: v }))}
                    onEdit={onOpenDocument ? () => onOpenDocument(nest!, f.id) : undefined}
                  />
                ))}
                <p className="text-xs text-muted-foreground" role="status">
                  {factsSummary(verdicts, facts.length)}
                </p>
                <StepActions onNext={() => finish("check")} testId="welcome-check-next" onSkip={() => finish("check", "skipped")} skipLabel="Check them later" />
              </div>
            ) : (
              <div className="space-y-3">
                <p className="text-sm text-muted-foreground">No facts to check yet. They show here as soon as your website has been read.</p>
                <StepActions onNext={() => finish("check", "skipped")} />
              </div>
            )}
          </Step>

          <Step {...stepProps("ask")}>
            <div className="space-y-3">
              {state.hootie_enabled && nest ? (
                <Button
                  variant="outline"
                  onClick={() => {
                    setAsked(true);
                    // The screen unmounts in this same event, before the effect sees asked: keep it now.
                    keep({ asked: true });
                    onOpenNest(nest);
                    // The panel lives under the shell; open it once the nest page is up.
                    setTimeout(() => window.dispatchEvent(new Event(HOOTIE_OPEN_EVENT)), 0);
                  }}
                  data-testid="welcome-ask"
                >
                  <MessageSquare className="mr-2 h-4 w-4" /> Ask Hootie about {nest.name}
                </Button>
              ) : (
                <p className="text-sm text-muted-foreground">Ask from Claude or another AI tool once it is connected, a few steps on.</p>
              )}
              <StepActions onNext={() => finish("ask", asked ? "done" : "skipped")} />
            </div>
          </Step>

          <Step {...stepProps("recipe")}>
            {recipeView === "elsewhere" ? (
              <div className="space-y-3">
                <p className="text-sm text-muted-foreground" role="status" data-testid="welcome-recipe-elsewhere">
                  This screen adds a recipe only to the nest that it made for you. You made {nest?.name} in another place, so this step has nothing to set up.
                </p>
                <StepActions onNext={() => finish("recipe", "skipped")} testId="welcome-recipe-next" />
              </div>
            ) : recipeView === "set" ? (
              <div className="space-y-3">
                <p className="text-sm text-muted-foreground" role="status" data-testid="welcome-recipe-set">
                  This nest already has a recipe, so its folders, starter pages and board are in place.
                </p>
                <StepActions onNext={() => finish("recipe", "skipped")} testId="welcome-recipe-next" />
              </div>
            ) : (
            <div className="space-y-3">
              <div role="radiogroup" aria-label="What this nest is for" className="grid gap-2 sm:grid-cols-2">
                {cards.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    role="radio"
                    aria-checked={recipe === c.id}
                    onClick={() => setRecipe(c.id)}
                    disabled={applying || !!outcome?.locked}
                    className={cn(
                      "rounded-lg border px-4 py-3 text-left transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      recipe === c.id && "border-primary bg-muted/40",
                    )}
                    data-testid={`welcome-recipe-${c.id}`}
                  >
                    <span className="block text-sm font-medium">{c.label}</span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">{c.gets}</span>
                  </button>
                ))}
              </div>
              {outcome && (
                <p
                  className={cn("rounded-md border px-3 py-2 text-xs", outcome.locked ? "text-muted-foreground" : "border-destructive/40 text-destructive")}
                  role="status"
                  data-testid="recipe-applied"
                >
                  {outcome.line}
                </p>
              )}
              <StepActions onNext={outcome?.locked ? () => finish("recipe") : () => void pickRecipe()} nextLabel={outcome?.locked ? "Continue" : "Set up my nest"} busy={applying} disabled={!nest} testId="welcome-recipe-next" />
            </div>
            )}
          </Step>

          <Step {...stepProps("sources")} tip={<Tip label="adding sources" text={FIRST_RUN_TOOLTIPS.sources} />}>
            <div className="space-y-3">
              <input ref={fileInput} type="file" multiple accept={UPLOAD_ACCEPT} className="hidden" onChange={(e) => void upload(e.target.files)} data-testid="welcome-upload-input" />
              <div className="flex flex-wrap gap-2">
                {sourceButtons(state.sources).map((b) =>
                  b.id === "upload" ? (
                    <Button key={b.id} variant="outline" onClick={() => fileInput.current?.click()} disabled={!!uploading || !nest} data-testid="welcome-source-upload">
                      {uploading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Upload className="mr-2 h-4 w-4" />}
                      {b.label} <span className="ml-1 text-xs text-muted-foreground">(PDF or Markdown)</span>
                    </Button>
                  ) : (
                    <Button key={b.id} asChild variant="outline" data-testid={`welcome-source-${b.id}`}>
                      <a href={distillPath({ into: nest?.id, source: b.id })}>
                        {b.id === "github" ? <Github className="mr-2 h-4 w-4" /> : <HardDrive className="mr-2 h-4 w-4" />}
                        {b.label}
                      </a>
                    </Button>
                  ),
                )}
              </div>
              {uploading && (
                <p className="text-xs text-muted-foreground" role="status">
                  Adding {uploading}
                </p>
              )}
              {uploaded > 0 && !uploading && (
                <p className="flex items-center gap-1.5 text-xs text-muted-foreground" role="status" data-testid="welcome-uploaded">
                  <Check className="h-3.5 w-3.5" aria-hidden /> {uploaded} {uploaded === 1 ? "file is" : "files are"} in your nest.
                </p>
              )}
              <StepActions onNext={uploaded ? () => finish("sources") : undefined} onSkip={uploaded ? undefined : () => finish("sources", "skipped")} testId="welcome-sources-next" />
            </div>
          </Step>

          <Step {...stepProps("connect")} tip={<Tip label="connecting your AI tool" text={FIRST_RUN_TOOLTIPS.connect} />}>
            {!nest ? (
              <p className="text-sm text-muted-foreground">Build your nest first.</p>
            ) : (
              <div className="space-y-4">
                {AI_TOOL_GROUPS.map((g) => (
                  <div key={g.label} className="space-y-2">
                    <p className="text-xs font-medium text-muted-foreground">{g.label}</p>
                    <div className="flex flex-wrap gap-2" role="group" aria-label={g.label}>
                      {g.tools.map((t) => (
                        <button
                          key={t.id}
                          type="button"
                          aria-pressed={tool === t.id}
                          onClick={() => setTool(t.id)}
                          className={cn("rounded-md border px-3 py-1.5 text-sm hover:bg-muted/50", tool === t.id && "border-primary bg-muted/40")}
                          data-testid={`welcome-tool-${t.id}`}
                        >
                          {t.name}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}

                {tool === DEFAULT_AI_TOOL ? (
                  <Card data-testid="welcome-connect-claude">
                    <CardContent className="space-y-3 pt-4">
                      {pluginFirst ? (
                        <>
                          <Markdown text={CLAUDE_PLUGIN_STEPS} />
                          <details className="text-sm" data-testid="welcome-connect-fallback">
                            <summary className="cursor-pointer text-muted-foreground underline-offset-2 hover:underline">Can’t add plugins at work? Set up a custom connector instead.</summary>
                            <div className="mt-3 space-y-3">
                              <Markdown text={claudeConnectorSteps({ serverMcpUrl: nest.server_mcp_url, nestMcpUrl: nest.mcp_url, oauth: state.mcp_oauth_enabled, openMode: state.open_mode })} />
                            </div>
                          </details>
                        </>
                      ) : (
                        <Markdown text={claudeConnectorSteps({ serverMcpUrl: nest.server_mcp_url, nestMcpUrl: nest.mcp_url, oauth: state.mcp_oauth_enabled, openMode: state.open_mode })} />
                      )}
                      {claudeTile && <ConnectionCheck tile={claudeTile} nestId={nest.id} />}
                    </CardContent>
                  </Card>
                ) : (
                  <OtherToolPanel key={tool} id={tool} state={state} onManageKeys={onManageKeys} />
                )}

                <details className="text-sm" data-testid="welcome-connect-advanced">
                  <summary className="cursor-pointer text-muted-foreground underline-offset-2 hover:underline">Advanced: MCP, API keys and other agents</summary>
                  <div className="mt-3 space-y-3">
                    <HarnessStep
                      value={harness}
                      onChange={setHarness}
                      local={
                        <div className="space-y-3">
                          <p className="text-xs text-muted-foreground">Pick the agent you use. Each one gets this nest's address, and the check turns green when it really reads your nest.</p>
                          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" role="tablist" aria-label="Agents">
                            {tiles.map((t) => (
                              <button
                                key={t.id}
                                type="button"
                                role="tab"
                                aria-selected={openTile === t.id}
                                data-testid={`tile-${t.id}`}
                                onClick={() => setOpenTile(openTile === t.id ? null : t.id)}
                                className={cn(
                                  "flex items-center gap-2.5 rounded-lg border px-3 py-2.5 text-left transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                                  openTile === t.id && "border-primary bg-muted/40",
                                )}
                              >
                                <Monogram tile={t} logoUrl={logoUrl} />
                                <span className="min-w-0">
                                  <span className="block truncate text-sm font-medium">{t.name}</span>
                                  <span className="block truncate text-xs text-muted-foreground">{t.confirmed ? t.maker : "General steps"}</span>
                                </span>
                              </button>
                            ))}
                          </div>
                          {active && <TilePanel key={active.id} tile={active} state={state} onOpenNest={onOpenNest} onManageKeys={onManageKeys} />}
                        </div>
                      }
                    />
                  </div>
                </details>
                <StepActions onNext={() => finish("connect", connected ? "done" : "skipped")} />
              </div>
            )}
          </Step>

          <Step {...stepProps("invite")}>
            <div className="space-y-3">
              {invited ? (
                <p className="flex items-center gap-1.5 text-sm text-emerald-700 dark:text-emerald-400" role="status" data-testid="welcome-invited">
                  <Check className="h-4 w-4" aria-hidden /> {invited} can now check facts in {nest?.name}.
                </p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <Input
                    type="email"
                    value={reviewer}
                    onChange={(e) => setReviewer(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && void invite()}
                    placeholder="name@company.com"
                    aria-label="Reviewer's email"
                    className="max-w-xs"
                    disabled={inviting || !nest}
                    data-testid="welcome-reviewer"
                  />
                  <Button onClick={() => void invite()} disabled={inviting || !nest} data-testid="welcome-invite">
                    {inviting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                    Invite
                  </Button>
                </div>
              )}
              {inviteError && (
                <p className="text-sm text-destructive" role="alert">
                  {inviteError}
                </p>
              )}
              {!invited && <StepActions onSkip={() => finish("invite", "skipped", null)} />}
            </div>
          </Step>
        </div>
      )}

      {slackLater && (
        <section className="space-y-2" data-testid="welcome-later">
          <h2 className="text-sm font-semibold">Keep it up to date from Slack</h2>
          <SlackCard state={state} />
        </section>
      )}

      <footer className="flex items-center justify-between border-t pt-6">
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <CircleDashed className="h-3.5 w-3.5" aria-hidden /> {WELCOME_REOPEN_HINT}
        </p>
        <Button onClick={() => void close(true)} disabled={closing || !nest} data-testid="welcome-done">
          Done <ArrowRight className="ml-1.5 h-4 w-4" />
        </Button>
      </footer>
    </div>
  );
}
