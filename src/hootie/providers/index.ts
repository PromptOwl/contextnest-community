/**
 * Hootie's tool providers — the one list the runner reads.
 *
 * A provider brings its own tools and its own prompt lines, in one call.
 * Adding one is a new module plus one line in PROVIDERS: the loop, the route
 * and the prompt builder don't change. `enabled` is the only place a feature
 * switch or a surface (Home, one nest, a conversation) decides what a turn
 * gets.
 *
 * Everything a provider acts with is the turn's (prepare.ts): the principal
 * (who asks, which nests), the turn (allowlist, budget), the system
 * documents as one snapshot, where proposals go. A provider never resolves
 * permissions itself (principal.ts) and never writes without a proposal
 * (confirm.ts).
 */
import { config } from "../../config.js";
import type { HootieTool } from "../agent.js";
import type { RegistryContext } from "../mcp-provider.js";
import type { Gathered } from "../retrieval.js";
import type { SystemSnapshot } from "../system-nest.js";
import type { TaskKit } from "../task-provider.js";
import type { Crew } from "../../agents/handoff-provider.js";

export interface ProviderContext extends RegistryContext {
  /** What the person wrote, verbatim. */
  message: string;
  /** The question: the message without its @names. */
  question: string;
  /** What was read before the first round (context.ts). */
  gathered: Gathered;
  /** This turn's system documents, read once (system-nest.ts). */
  system: SystemSnapshot;
  /** How a helper's child turn runs (task-provider.ts): set where helpers may run. */
  helper?: Pick<TaskKit, "run" | "onRun" | "until">;
  /** The rest of a channel crew, for its lead's hand_off (crew.ts). */
  crew?: Crew;
}

/** What one provider gives a turn. */
export interface Loaded {
  tools: HootieTool[];
  /** Lines for the system prompt, used when the turn may use tools. */
  lines?: string[];
}

export interface Provider {
  id: string;
  /** Feature switches and surfaces; default on. */
  enabled?(ctx: ProviderContext): boolean;
  load(ctx: ProviderContext): Loaded | Promise<Loaded>;
}

/** The provider whose tools are documents (tool-docs.ts). */
const DOCS = "docs";

const home = (ctx: ProviderContext) => ctx.principal.nestId === null;

/** Loaded on first use: the MCP registry's modules reach back into the
 *  conversation path, so nothing here is imported at module load. */
async function load(): Promise<Provider[]> {
  const [mcp, plate, people, message, external, view, skills, docs, apps, task, handoff, memory] = await Promise.all([
    import("../mcp-provider.js"),
    import("../plate-provider.js"),
    import("../people.js"),
    import("../message-provider.js"),
    import("../external-provider.js"),
    import("../view-provider.js"),
    import("../skills-provider.js"),
    import("../tool-docs.js"),
    import("../app-provider.js"),
    import("../task-provider.js"),
    import("../../agents/handoff-provider.js"),
    import("../memory-card.js"),
  ]);
  // Tools that are documents (tool-docs.ts), bound to MCP ops or primitives:
  // the app file ops, and a crew lead's hand_off.
  const docTools: Provider = {
    id: DOCS,
    load: (ctx) => ({ tools: docs.docTools(ctx.system.tools, ctx, mcp.mcpRegistry(), { ...apps.appPrimitives(ctx), ...handoff.handOffPrimitive(ctx.crew) }) }),
  };
  // Helpers: the task tool, each helper a child turn of this one.
  const taskTools: Provider = {
    id: "task",
    enabled: (ctx) => home(ctx) && !!ctx.helper,
    load: async (ctx) => task.taskProvider.load(ctx, await skills.findSkills(ctx), ctx.system.helpers, { ...ctx.helper!, toolsFor: async (child) => (await toolsFor({ ...ctx, ...child })).tools }),
  };
  // A nest's own panel and its conversations get the same MCP tools and
  // tool documents as Home, scoped to that one nest (principal.ts).
  return [
    mcp.provider,
    // Memory rules (context_memory_rules) as a tool of their own, with their card lines.
    memory.provider,
    { ...plate.provider, enabled: home },
    { ...people.provider, enabled: home },
    { ...message.provider, enabled: (ctx) => home(ctx) && config.TEAM_CHAT_ENABLED },
    // The connections belong to the nests' agents: offered while agents are on.
    { ...external.provider, enabled: (ctx) => home(ctx) && config.FEATURE_WORKFLOW_PLANE && config.FEATURE_METACOGNITION },
    { ...view.provider, enabled: home },
    { ...skills.provider, enabled: home },
    docTools,
    taskTools,
  ];
}

export function fill(text: string, vars: Record<string, string | number>): string[] {
  return text
    .replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m))
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
}

let providers: Promise<Provider[]> | null = null;
export const PROVIDERS = (): Promise<Provider[]> => (providers ??= load());

/** One turn's tools and prompt lines, from every enabled provider. */
export async function toolsFor(ctx: ProviderContext, list?: Provider[]): Promise<{ tools: HootieTool[]; lines: string[] }> {
  const on = (list ?? (await PROVIDERS())).filter((p) => p.enabled?.(ctx) ?? true);
  const { admitDocTools, docPromptLines } = await import("../tool-docs.js");
  const each = await Promise.all(on.map(async (p) => ({ id: p.id, ...(await p.load(ctx)) })));
  // A tool document never takes a name a provider's own tool has, or one an
  // earlier document took.
  const taken = new Set(each.filter((e) => e.id !== DOCS).flatMap((e) => e.tools.map((t) => t.name)));
  const tools = each.flatMap((e) => (e.id === DOCS ? admitDocTools(e.tools, taken) : e.tools));
  // The lines are documents (prompts/ with `requires`: added when the turn
  // has those tools), filled with this turn's budget and crew; a provider
  // may add lines it computes (skills, helpers).
  const vars = { searches: ctx.turn.budget.searches, reads: ctx.turn.budget.reads, ...(ctx.crew ? { agents: ctx.crew.targets.map((t) => `${t.name} (@${t.handle})`).join(", ") } : {}) };
  return { tools, lines: [...docPromptLines(ctx.system.prompts, tools, vars), ...each.flatMap((e) => e.lines ?? [])] };
}
