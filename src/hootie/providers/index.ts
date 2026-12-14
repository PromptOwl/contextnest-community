/**
 * Hootie's tool providers — the one list the runner reads.
 *
 * A provider brings its own tools and its own prompt lines. Adding one is a
 * new module plus one line in PROVIDERS: the loop, the route and the prompt
 * builder don't change. `enabled` is the only place a feature switch or a
 * surface (Home, one nest, a conversation) decides what a turn gets.
 *
 * Everything a provider acts with is the turn's: the principal (who asks,
 * which nests), the turn (allowlist, budget), where proposals go. A provider
 * never resolves permissions itself (principal.ts) and never writes without
 * a proposal (confirm.ts).
 */
import { config } from "../../config.js";
import type { HootieTool } from "../agent.js";
import type { RegistryContext } from "../mcp-provider.js";
import type { Gathered } from "../retrieval.js";
import type { TaskKit } from "../task-provider.js";

export interface ProviderContext extends RegistryContext {
  /** What the person wrote, verbatim. */
  message: string;
  /** The question: the message without its @names. */
  question: string;
  /** What was read before the first round (context.ts). */
  gathered: Gathered;
  /** How a helper's child turn runs (task-provider.ts): set where helpers may run. */
  helper?: Pick<TaskKit, "run" | "onRun" | "until">;
}

export interface Provider {
  id: string;
  /** Feature switches and surfaces; default on. */
  enabled?(ctx: ProviderContext): boolean;
  tools(ctx: ProviderContext): HootieTool[] | Promise<HootieTool[]>;
  /** Lines for the system prompt, asked only when the turn may use tools. */
  promptLines?(ctx: ProviderContext): string[] | Promise<string[]>;
}

/** The provider whose tools are documents (tool-docs.ts). */
const DOCS = "docs";

const home = (ctx: ProviderContext) => ctx.principal.nestId === null;

/** Loaded on first use: the MCP registry's modules reach back into the
 *  conversation path, so nothing here is imported at module load. */
async function load(): Promise<Provider[]> {
  const [mcp, plate, people, message, external, view, skills, docs, apps, task] = await Promise.all([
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
  ]);
  // Tools that are documents (tool-docs.ts), bound to MCP ops or the app primitives.
  const docTools: Provider = {
    id: DOCS,
    tools: async (ctx) => docs.docTools((await docs.systemDocs()).tools, ctx, mcp.mcpRegistry(), apps.appPrimitives(ctx)),
  };
  // Helpers: the task tool, each helper a child turn of this one.
  const loaded = new WeakMap<ProviderContext, Promise<{ tools: HootieTool[]; lines: string[] }>>();
  const helpers = (ctx: ProviderContext) => {
    let hit = loaded.get(ctx);
    if (!hit) {
      hit = (async () => {
        const [found, sys] = await Promise.all([skills.findSkills(ctx), docs.systemDocs()]);
        return task.taskProvider.load(ctx, found, sys.helpers, { ...ctx.helper!, toolsFor: async (child) => (await toolsFor({ ...ctx, ...child })).tools });
      })();
      loaded.set(ctx, hit);
    }
    return hit;
  };
  const taskTools: Provider = {
    id: "task",
    enabled: (ctx) => home(ctx) && !!ctx.helper,
    tools: async (ctx) => (await helpers(ctx)).tools,
    promptLines: async (ctx) => (await helpers(ctx)).lines,
  };
  // A nest's own panel and its conversations get the same MCP tools and
  // tool documents as Home, scoped to that one nest (principal.ts).
  return [
    mcp.provider,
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
export async function toolsFor(
  ctx: ProviderContext,
  list?: Provider[],
): Promise<{ tools: HootieTool[]; lines: string[] }> {
  const on = (list ?? (await PROVIDERS())).filter((p) => p.enabled?.(ctx) ?? true);
  const { admitDocTools, docPromptLines, systemDocs } = await import("../tool-docs.js");
  const each = await Promise.all(on.map(async (p) => ({ id: p.id, tools: await p.tools(ctx) })));
  // A tool document never takes a name a provider's own tool has, or one an
  // earlier document took.
  const taken = new Set(each.filter((e) => e.id !== DOCS).flatMap((e) => e.tools.map((t) => t.name)));
  const tools = each.flatMap((e) => (e.id === DOCS ? admitDocTools(e.tools, taken) : e.tools));
  // The lines are documents (prompts/ with `requires`: added when the turn
  // has those tools), filled with this turn's budget; a provider may add
  // lines it computes (skills, helpers).
  const vars = { searches: ctx.turn.budget.searches, reads: ctx.turn.budget.reads };
  const own = (await Promise.all(on.map(async (p) => (await p.promptLines?.(ctx)) ?? []))).flat();
  return { tools, lines: [...docPromptLines((await systemDocs()).prompts, tools, vars), ...own] };
}
