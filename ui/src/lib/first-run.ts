/**
 * The final first-run flow: the pure logic behind the welcome screen's steps.
 * React-free so it unit-tests in this repo's node-only vitest setup.
 *
 * The flow, as signed-in people see it on a Community server (the homepage
 * button and the email sign-up happen before they get here):
 *
 *   1. Start with your website  — paste the site, pick a role
 *   2. Watch it learn           — plain words on what the distill is doing
 *   3. Check five facts         — Looks right / Edit / Remove on the first drafts
 *   4. Ask it something         — Hootie answers from the nest
 *   5. Pick what this nest is for — one of five recipe cards, the role's pre-picked
 *   6. Add more sources         — Upload files, GitHub, Google Drive, Skip
 *   7. Connect your AI tool     — pick a chat app or a coding agent; Claude is open first
 *   8. Invite a reviewer        — one email field
 *
 * "Later, not now": Slack is suggested only once the nest is a few days old.
 * The setup checklist sums up the four things a new nest needs.
 */

import { cleanUrl, harnessById, renderSignIn } from "./agent-connect-docs";
import { appliedSummary, type RecipeApplied } from "./recipes";

export type FirstRunStepId = "website" | "learn" | "check" | "ask" | "recipe" | "sources" | "connect" | "invite";

export interface FirstRunStep {
  id: FirstRunStepId;
  title: string;
  /** One line under the title. */
  description: string;
}

export const FIRST_RUN_STEPS: readonly FirstRunStep[] = [
  { id: "website", title: "Start with your website", description: "Paste your company website, then pick your role." },
  { id: "learn", title: "Watch it learn", description: "We read your site and turn what it says into facts." },
  { id: "check", title: "Check five facts", description: "Say whether each one looks right. Nothing goes live until you do." },
  { id: "ask", title: "Ask it something", description: "Ask a question about your company and see which approved fact the answer used." },
  { id: "recipe", title: "Pick what this nest is for", description: "We add the folders, starter pages and board for that work." },
  { id: "sources", title: "Where else should your nest learn from?", description: "Add the files your team already uses, and we’ll turn them into pages in your nest." },
  { id: "connect", title: "Connect your AI tool", description: "Pick a tool you already use, so it can answer from your nest. It takes about a minute." },
  { id: "invite", title: "Invite a reviewer", description: "Who should double-check facts?" },
];

/** The step that comes after `id`, or null after the last one. */
export function nextStep(id: FirstRunStepId): FirstRunStepId | null {
  const i = FIRST_RUN_STEPS.findIndex((s) => s.id === id);
  return i >= 0 && i < FIRST_RUN_STEPS.length - 1 ? FIRST_RUN_STEPS[i + 1]!.id : null;
}

/** What Looks right does for a fact in this status (PO-2066): a fact waiting
 *  for review is approved; a draft nobody submitted (Distill's, in the nest
 *  Create my nest made) is published; one that is already live needs nothing.
 *  Any other status (rejected, archived) is not published from here: null. */
export function looksRightAction(status: string | undefined): "approve" | "publish" | "live" | null {
  if (status === "pending_review") return "approve";
  if (status === "draft") return "publish";
  if (status === "published") return "live";
  return null;
}

// ─── 1. Start with your website ─────────────────────────────────────────────

/** The six roles of the Distill paths. The role only pre-picks a recipe card. */
export const FIRST_RUN_ROLES = ["Developer", "Marketer", "Product", "Strategy", "Operations", "Service"] as const;
export type FirstRunRole = (typeof FIRST_RUN_ROLES)[number];

/**
 * What a person typed in the website box as a URL to distill, or null when it
 * is not a website. A bare "acme.com" gets https://. Only http(s), and the
 * host needs a dot (or is localhost, for a self-hosted test).
 */
export function websiteUrl(input: string): string | null {
  const raw = input.trim();
  if (!raw || /\s/.test(raw)) return null;
  const hasScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw);
  // "mailto:…", "javascript:…": a scheme with no "//" is never a website.
  if (!hasScheme && /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(raw)) return null;
  const withScheme = hasScheme ? raw : `https://${raw}`;
  let u: URL;
  try {
    u = new URL(withScheme);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  if (u.username || u.password) return null;
  if (!u.hostname.includes(".") && u.hostname !== "localhost") return null;
  return u.toString();
}

// ─── 3. Check five facts ────────────────────────────────────────────────────

export const FACTS_TO_CHECK = 5;

/** The drafts shown as cards: the first five the distill wrote. */
export function factsToCheck<T extends { id: string }>(nodes: readonly T[] | null | undefined, n = FACTS_TO_CHECK): T[] {
  return (nodes ?? []).slice(0, n);
}

export type FactVerdict = "approved" | "removed";

/** A short plain-text preview of a draft's body: no markdown marks, at most `max` characters. */
export function factPreview(content: string | null | undefined, max = 220): string {
  const text = (content ?? "")
    .replace(/^---[\s\S]*?\n---\s*/m, "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[\[([^\]|]*)(?:\|([^\]]*))?\]\]/g, (_m, a: string, b?: string) => b ?? a)
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_`>]/g, "")
    .replace(/^\s*[-+]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/** The line under the cards once some are decided. */
export function factsSummary(verdicts: Record<string, FactVerdict>, total: number): string {
  const approved = Object.values(verdicts).filter((v) => v === "approved").length;
  const removed = Object.values(verdicts).filter((v) => v === "removed").length;
  const left = Math.max(total - approved - removed, 0);
  if (!total) return "";
  if (!left) return `All ${total} checked: ${approved} approved, ${removed} removed.`;
  return `${approved} approved, ${removed} removed, ${left} to go.`;
}

// ─── 5. Pick what this nest is for ──────────────────────────────────────────

export interface RecipeCard {
  /** The recipe id from GET /recipes ("blank" for Start blank). */
  id: string;
  label: string;
  /** What you get, in one line. */
  gets: string;
}

/** The five cards, in this order. A card shows only when the server offers its recipe. */
export const RECIPE_CARDS: readonly RecipeCard[] = [
  { id: "product-factory", label: "Build products", gets: "A board that takes an idea through review to a shipped feature." },
  { id: "gtm-factory", label: "Run go-to-market", gets: "A board for small go-to-market tests, and a place for the plays that work." },
  { id: "operations", label: "Map how work flows", gets: "Your processes, handoffs and owners in one place, and where work gets stuck." },
  { id: "ideation", label: "Collect and rank ideas", gets: "One list of ideas, scored the same way every time, with the best reviewed each week." },
  { id: "blank", label: "Start blank", gets: "Nothing added. Build it as you go." },
];

/** The cards for the recipes this server offers; Start blank always shows. */
export function recipeCards(offered: ReadonlyArray<{ id: string }> | null | undefined): RecipeCard[] {
  const ids = new Set((offered ?? []).map((r) => r.id));
  return RECIPE_CARDS.filter((c) => c.id === "blank" || ids.has(c.id));
}

const ROLE_RECIPE: Record<FirstRunRole, string> = {
  Developer: "product-factory",
  Product: "product-factory",
  Marketer: "gtm-factory",
  Strategy: "ideation",
  Operations: "operations",
  Service: "operations",
};

/** The card closest to the role picked in step 1, among the cards shown; Start blank with no role. */
export function suggestedRecipe(role: FirstRunRole | null | undefined, cards: readonly RecipeCard[]): string {
  const want = role ? ROLE_RECIPE[role] : null;
  return want && cards.some((c) => c.id === want) ? want : "blank";
}

// ─── 6. Add more sources ────────────────────────────────────────────────────

export type SourceButtonId = "upload" | "github" | "gdrive";

export interface SourceButton {
  id: SourceButtonId;
  label: string;
}

/**
 * The buttons of "Where else should your nest learn from?". Upload files
 * always shows; GitHub and Google Drive only once the server switches them on
 * (state.sources), so nobody meets a button that cannot work yet. Skip for
 * now is the step's own button, not a source.
 */
export function sourceButtons(sources: { github: boolean; gdrive: boolean } | null | undefined): SourceButton[] {
  const out: SourceButton[] = [{ id: "upload", label: "Upload files" }];
  if (sources?.github) out.push({ id: "github", label: "GitHub repo" });
  if (sources?.gdrive) out.push({ id: "gdrive", label: "Google Drive" });
  return out;
}

/** The files Upload files takes. */
export const UPLOAD_ACCEPT = ".pdf,.md,.markdown,.txt,application/pdf,text/markdown,text/plain";

/** How an uploaded file becomes a page: a PDF as a PDF document, Markdown or text as a document, anything else not at all. */
export function uploadKind(name: string): "pdf" | "document" | null {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (ext === "pdf") return "pdf";
  if (ext === "md" || ext === "markdown" || ext === "txt") return "document";
  return null;
}

/** The page title a file gets: its name without the extension. */
export function uploadTitle(name: string): string {
  return name.replace(/\.(pdf|md|markdown|txt)$/i, "").trim() || name;
}

// ─── 7. Connect your AI tool ────────────────────────────────────────────────

/**
 * The server the ContextNest plugin for Claude connects to. Its MCP config
 * names this host, so the plugin is the first way in only on this server; a
 * self-hosted server leads with the custom connector instead.
 */
export const PLUGIN_SERVER_ORIGIN = "https://nest.promptowl.ai";

export function pluginFits(serverUrl: string): boolean {
  try {
    return new URL(serverUrl).origin === PLUGIN_SERVER_ORIGIN;
  } catch {
    return false;
  }
}

/** Claude, plugin first: what to do in Claude, as markdown. */
export const CLAUDE_PLUGIN_STEPS = [
  "1. In Claude, open **Plugins** and add **ContextNest**, or ask Claude to install it.",
  "2. In the **Connectors** tab, press **Connect** next to ContextNest and sign in here as yourself.",
  "3. Ask Claude a question about your company to check it works.",
].join("\n");

export interface ConnectorContext {
  /** The server-level MCP URL (sign-in connectors read every nest you can see). */
  serverMcpUrl: string;
  /** This nest's own MCP URL (an API key, or open mode). */
  nestMcpUrl: string;
  oauth: boolean;
  openMode: boolean;
}

/**
 * Claude's custom connector: the fallback for anyone who cannot add plugins
 * (and the first way in on a self-hosted server). Menu words as Claude shows
 * them now: Plugins, then Connectors; on Team and Enterprise plans an Owner
 * adds it under Organization settings.
 */
export function claudeConnectorSteps(ctx: ConnectorContext): string {
  const where = [
    "1. In Claude, open **Plugins** in the sidebar and filter to **Connectors**. Click **+ Add** → **Add custom connector**. If the menu shows **Custom**, hover **Custom** → **Web**.",
    "   On Team and Enterprise plans, ask an **Owner** to add it under **Organization settings → Connectors**; then find it under **Plugins → Connectors**.",
  ];
  if (ctx.openMode) {
    return [...where, `2. Enter the name \`ContextNest\` and paste \`${ctx.nestMcpUrl}\`. Choose no authentication.`, "3. Click **Add**."].join("\n");
  }
  if (ctx.oauth) {
    return [
      ...where,
      `2. Enter the name \`ContextNest\` and paste \`${ctx.serverMcpUrl}\`. Click **Continue**. Leave sign-in on **OAuth**.`,
      "3. Click **Add**, then **Connect**, and sign in here as yourself. No key to paste.",
    ].join("\n");
  }
  return [
    ...where,
    `2. Enter the name \`ContextNest\` and paste \`${ctx.nestMcpUrl}\`. Choose **API key** and send it as **Authorization: Bearer**.`,
    "3. Paste an API key from **API keys**, then click **Add**.",
  ].join("\n");
}

export interface AiTool {
  id: string;
  name: string;
  /** Matches what the tool calls itself in the connect proof. Claude and Claude Code share one on purpose: a read from either proves the same account is connected. */
  clientPattern: RegExp;
}

/**
 * The tools of the connect step, all shown at once. Claude has its own card;
 * every other id is in this repo's harness list (agent-connect-docs.ts).
 */
export const AI_TOOL_GROUPS: ReadonlyArray<{ label: string; tools: readonly AiTool[] }> = [
  {
    label: "Chat apps",
    tools: [
      { id: "claude", name: "Claude", clientPattern: /claude/i },
      { id: "chatgpt", name: "ChatGPT", clientPattern: /chatgpt|openai/i },
    ],
  },
  {
    label: "Coding agents",
    tools: [
      { id: "claude-code", name: "Claude Code", clientPattern: /claude/i },
      { id: "codex", name: "Codex", clientPattern: /codex/i },
      { id: "antigravity", name: "Antigravity", clientPattern: /antigravity/i },
      { id: "cursor", name: "Cursor (now Grok Build)", clientPattern: /cursor|grok/i },
      { id: "vscode", name: "VS Code", clientPattern: /visual studio code|vs ?code|copilot/i },
      { id: "gemini-cli", name: "Gemini CLI", clientPattern: /gemini/i },
      { id: "opencode-mcp", name: "OpenCode", clientPattern: /opencode/i },
    ],
  },
];

export const DEFAULT_AI_TOOL = "claude";

export function aiTool(id: string): AiTool | undefined {
  return AI_TOOL_GROUPS.flatMap((g) => g.tools).find((t) => t.id === id);
}

export interface ToolStepsContext extends ConnectorContext {
  /** The server's public base URL. */
  serverUrl: string;
}

export interface ToolSteps {
  /** What to do in the tool, as markdown. */
  steps: string;
  /** The steps name an API key, so the screen offers to make one. */
  needsKey: boolean;
  /** The API key steps, for a coding agent whose sign-in does not work. */
  keyFallback: string | null;
  docs: string;
}

/**
 * One tool's steps on this server: sign-in when the server offers it (no key
 * to paste), an API key when it does not, neither in open mode. Null for an
 * id that is not in the harness list (Claude has claudeConnectorSteps).
 */
export function toolSteps(id: string, ctx: ToolStepsContext): ToolSteps | null {
  const h = harnessById(id);
  if (!h) return null;
  // On purpose: a key is made for this nest, so key steps use the nest's own address. Sign-in covers every nest the person can open, so it uses the server's.
  const byKey = h.body({ serverUrl: ctx.serverUrl, openMode: ctx.openMode }, cleanUrl(ctx.nestMcpUrl));
  if (ctx.openMode) return { steps: byKey, needsKey: false, keyFallback: null, docs: h.docs };
  const signIn = ctx.oauth ? renderSignIn(h, ctx.serverUrl, pluginFits(ctx.serverUrl)) : null;
  if (!signIn) return { steps: byKey, needsKey: true, keyFallback: null, docs: h.docs };
  return { steps: signIn, needsKey: false, keyFallback: h.kind === "chat" ? null : byKey, docs: h.docs };
}

// ─── 8. Invite a reviewer ───────────────────────────────────────────────────

export function isEmail(v: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim());
}

// ─── Later, not now ─────────────────────────────────────────────────────────

export const SLACK_SUGGESTION_AFTER_DAYS = 3;

/** Slack is suggested once the nest is a few days old, not on the first day. */
export function slackSuggestionDue(createdAt: string | null | undefined, now = Date.now(), days = SLACK_SUGGESTION_AFTER_DAYS): boolean {
  if (!createdAt) return false;
  const t = Date.parse(createdAt.includes("T") || createdAt.endsWith("Z") ? createdAt : `${createdAt.replace(" ", "T")}Z`);
  if (Number.isNaN(t)) return false;
  return now - t >= days * 24 * 60 * 60 * 1000;
}

// ─── The setup checklist ────────────────────────────────────────────────────

export interface ChecklistProgress {
  website: boolean;
  sources: boolean;
  connected: boolean;
  asked: boolean;
}

export interface ChecklistItem {
  id: keyof ChecklistProgress;
  label: string;
  done: boolean;
  /** The step that does it. */
  step: FirstRunStepId;
}

/** The four things every new nest needs, in order. */
export function setupChecklist(p: ChecklistProgress): ChecklistItem[] {
  return [
    { id: "website", label: "Add your website", done: p.website, step: "website" },
    { id: "sources", label: "Add more sources", done: p.sources, step: "sources" },
    { id: "connected", label: "Connect your AI tool", done: p.connected, step: "connect" },
    { id: "asked", label: "Ask your first question", done: p.asked, step: "ask" },
  ];
}

// ─── Tooltips ───────────────────────────────────────────────────────────────

export const FIRST_RUN_TOOLTIPS = {
  website: "We read your public site and build your first pages from it. Nothing is shared.",
  nest: "Your company’s knowledge base. It’s what your AI tools read to answer about your business.",
  // The doc's wording promised a check before pages go live; uploads publish
  // straight away (only distilled sources arrive as drafts), so it says less.
  sources: "Bring in more of what your team knows, so your AI tools can answer from it.",
  connect: "Use your nest from the AI tools you already work in.",
} as const;

// ─── Measure ────────────────────────────────────────────────────────────────

/** The analytics event each step sends when someone finishes or skips it. */
export function stepEvent(id: FirstRunStepId, outcome: "done" | "skipped"): { event: string; props: { step: FirstRunStepId; outcome: string } } {
  return { event: "first_run_step", props: { step: id, outcome } };
}

// ─── The flow's progress in this tab (PO-1977) ──────────────────────────────
//
// Ask Hootie and a fact's Edit open the nest, and the screen unmounts. The
// progress is kept in sessionStorage (one tab), for one person and one nest.

export const FIRST_RUN_PROGRESS_KEY = "cn.first-run.progress";

export interface FirstRunProgress {
  /** The signed-in person's email, lower case. */
  who: string;
  nest: string;
  step: FirstRunStepId;
  reached: FirstRunStepId[];
  done: FirstRunStepId[];
  site: string;
  role: FirstRunRole | null;
  jobId: string | null;
  agentPrompt: { reason: string; prompt: string } | null;
  verdicts: Record<string, FactVerdict>;
  asked: boolean;
  pickedRecipe: string | null;
  uploaded: number;
  invited: string | null;
  connectSince: string;
}

type TabStore = Pick<Storage, "getItem" | "setItem">;

/** This tab's sessionStorage, or null when the browser has none or blocks it (the property itself can throw). */
export function firstRunStore(): Storage | null {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

const isStep = (v: unknown): v is FirstRunStepId => typeof v === "string" && FIRST_RUN_STEPS.some((s) => s.id === v);
const steps = (v: unknown): FirstRunStepId[] => (Array.isArray(v) ? v.filter(isStep) : []);
const text = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** The kept progress for this person and nest, or null. Fields the screen cannot use fall back to their start values. Never throws. */
export function readFirstRunProgress(store: TabStore | null, who: string, nestId: string): FirstRunProgress | null {
  try {
    const p = JSON.parse(store?.getItem(FIRST_RUN_PROGRESS_KEY) ?? "null");
    if (!who || !p || typeof p !== "object" || p.who !== who.toLowerCase() || p.nest !== nestId) return null;
    const ap = p.agentPrompt;
    const verdicts = p.verdicts && typeof p.verdicts === "object" ? Object.entries(p.verdicts) : [];
    return {
      who: p.who,
      nest: p.nest,
      step: isStep(p.step) ? p.step : "website",
      reached: steps(p.reached),
      done: steps(p.done),
      site: text(p.site) ?? "",
      role: (FIRST_RUN_ROLES as readonly unknown[]).includes(p.role) ? p.role : null,
      jobId: text(p.jobId),
      agentPrompt: ap && typeof ap.reason === "string" && typeof ap.prompt === "string" ? { reason: ap.reason, prompt: ap.prompt } : null,
      verdicts: Object.fromEntries(verdicts.filter(([, v]) => v === "approved" || v === "removed")) as Record<string, FactVerdict>,
      asked: p.asked === true,
      pickedRecipe: text(p.pickedRecipe),
      uploaded: Number.isInteger(p.uploaded) && p.uploaded > 0 ? p.uploaded : 0,
      invited: text(p.invited),
      connectSince: typeof p.connectSince === "string" && !Number.isNaN(Date.parse(p.connectSince)) ? p.connectSince : new Date(Date.now() - 5_000).toISOString(),
    };
  } catch {
    return null;
  }
}

/** Keep the progress in this tab. A blocked or full storage is ignored: the flow goes on without it. */
export function writeFirstRunProgress(store: TabStore | null, p: FirstRunProgress): void {
  try {
    store?.setItem(FIRST_RUN_PROGRESS_KEY, JSON.stringify({ ...p, who: p.who.toLowerCase() }));
  } catch {
    /* blocked or full */
  }
}

/** Sign-out: the next person in this tab gets none of it. Never throws. */
export function clearFirstRunProgress(store: Pick<Storage, "removeItem"> | null): void {
  try {
    store?.removeItem(FIRST_RUN_PROGRESS_KEY);
  } catch {
    /* blocked */
  }
}

/**
 * The welcome screen's nest, and the key that remounts the screen. A change
 * from one nest to another (the onboarding nest was archived elsewhere) gives
 * a clean screen; the first nest after none (Build my nest) keeps the open one.
 */
export function nextScreenNest(prev: { nest: string | null; key: number }, nestId: string | null): { nest: string | null; key: number } {
  if (nestId === prev.nest) return prev;
  return { nest: nestId, key: prev.nest === null ? prev.key : prev.key + 1 };
}

// ─── What Watch it learn and Pick what this nest is for show (PO-1977) ──────

/** "idle" when no site is being read in this tab, or the kept job is gone. */
export function learnView(v: { agentPrompt: unknown; jobId: string | null; jobLost: boolean }): "agent" | "job" | "idle" {
  if (v.agentPrompt) return "agent";
  return v.jobId && !v.jobLost ? "job" : "idle";
}

/** "elsewhere" when the screen's nest is not the one Create my nest made: POST /onboarding/recipe refuses any other nest. */
export function recipeStepView(nest: { onboarding?: boolean } | null | undefined, recipeSet: boolean): "elsewhere" | "set" | "pick" {
  if (nest?.onboarding === false) return "elsewhere";
  return recipeSet ? "set" : "pick";
}

/** After Set up my nest: a failed apply leaves the cards usable for another try. */
export function recipeOutcome(result: RecipeApplied, name: string): { locked: boolean; line: string } {
  if (result.status !== "failed") return { locked: true, line: appliedSummary(result, name) ?? "" };
  // Drop trailing space and . : ; , … (a loop, not a regex: no backtracking on long error text).
  const err = result.error ?? "";
  let n = err.length;
  while (n > 0 && " \t\n\r.:;,\u2026".includes(err[n - 1])) n--;
  const why = err.slice(0, n) || "unknown error";
  const mark = "!?".includes(why[why.length - 1]) ? "" : ".";
  return { locked: false, line: `${name} was not set up: ${why}${mark} Press Set up my nest again, or pick another recipe.` };
}
