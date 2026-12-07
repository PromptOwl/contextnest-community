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
import type { HootieTool } from "../tools.js";
import type { RegistryContext } from "../mcp-provider.js";
import type { Gathered } from "../retrieval.js";
import { systemPrompt } from "../system-nest.js";

export interface ProviderContext extends RegistryContext {
  /** What the person wrote, verbatim. */
  message: string;
  /** The question: the message without its @names. */
  question: string;
  /** What was read before the first round (context.ts). */
  gathered: Gathered;
}

export interface Provider {
  id: string;
  /** Feature switches and surfaces; default on. */
  enabled?(ctx: ProviderContext): boolean;
  tools(ctx: ProviderContext): HootieTool[] | Promise<HootieTool[]>;
  /** Lines for the system prompt, asked only when the turn may use tools. */
  promptLines?(ctx: ProviderContext): string[] | Promise<string[]>;
}

const home = (ctx: ProviderContext) => ctx.principal.nestId === null;

/** Loaded on first use: the MCP registry's modules reach back into the
 *  conversation path, so nothing here is imported at module load. */
async function load(): Promise<Provider[]> {
  const [mcp, plate, people, message, external, view, skills, nest] = await Promise.all([
    import("../mcp-provider.js"),
    import("../plate-provider.js"),
    import("../people.js"),
    import("../message-provider.js"),
    import("../external-provider.js"),
    import("../view-provider.js"),
    import("../skills-provider.js"),
    import("../tools.js"),
  ]);
  return [
    nest.provider,
    { ...mcp.provider, enabled: home },
    { ...plate.provider, enabled: home },
    { ...people.provider, enabled: home },
    { ...message.provider, enabled: (ctx) => home(ctx) && config.TEAM_CHAT_ENABLED },
    // The connections belong to the nests' agents: offered while agents are on.
    { ...external.provider, enabled: (ctx) => home(ctx) && config.FEATURE_WORKFLOW_PLANE && config.FEATURE_METACOGNITION },
    { ...view.provider, enabled: home },
    { ...skills.provider, enabled: home },
  ];
}

/** A prompt document's lines, its {placeholders} filled. "" → none. */
export async function promptLines(nodeId: string, vars: Record<string, string | number> = {}): Promise<string[]> {
  const { text } = await systemPrompt(nodeId);
  return fill(text, vars);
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
  const tools = (await Promise.all(on.map((p) => p.tools(ctx)))).flat();
  // A provider's lines are a document (prompts/tools-<id> in the system
  // nest), filled with this turn's budget; a provider may add its own.
  const vars = { searches: ctx.turn.budget.searches, reads: ctx.turn.budget.reads };
  const lines = (await Promise.all(on.map(async (p) => [...(await promptLines(`nodes/prompts/tools-${p.id}`, vars)), ...((await p.promptLines?.(ctx)) ?? [])]))).flat();
  return { tools, lines };
}
