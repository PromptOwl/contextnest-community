/**
 * show_view: put a nest's view — its layout page, or its app — inline in the
 * answer as a card, drawn by the renderer the nest already uses for it (the
 * server's hosted view page in a frame, the same one a view node opens).
 *
 * Only a view this turn's reads handed the person (must-never 4), in a nest
 * of the turn's scope; the page itself is served on the person's own
 * session, with the server's checks, so the card never shows more than
 * opening the view would.
 */
import type { HootieTool } from "./tools.js";
import { NO_SUCH_NEST, NOT_ALLOWED_NODE, type RegistryContext } from "./mcp-provider.js";
import { nestNodeKey } from "./turn.js";
import type { ReadableNest } from "./principal.js";
import type { Provider } from "./providers/index.js";

/** A document read for the turn before the first round (retrieval), by Home key. */
export type GatheredLookup = (nestId: string, id: string) => { id: string; title: string; type?: string | null } | undefined;

export function showViewTool(ctx: RegistryContext, gathered: GatheredLookup = () => undefined): HootieTool {
  const find = (input: unknown): { refused: string } | { nest: ReadableNest; node: { id: string; title: string; type?: string | null }; app: boolean } => {
    const i = (input ?? {}) as { nest?: unknown; id?: unknown; app?: unknown };
    const nest = ctx.principal.resolveNest(i.nest);
    if (!nest) return { refused: NO_SUCH_NEST };
    if (typeof i.id !== "string" || !ctx.turn.allowedInNest(nest.id, i.id)) return { refused: NOT_ALLOWED_NODE };
    const seen = ctx.seen.get(nestNodeKey(nest.id, i.id)) ?? gathered(nest.id, i.id);
    if (!seen || seen.type !== "view") return { refused: "That is not a view. Find views with context_list { type: \"view\" }." };
    return { nest, node: seen, app: i.app === true };
  };
  return {
    name: "show_view",
    kind: "read",
    description:
      "Show one of the nest's views (a dashboard, board or table layout, or an app) inline in your answer, as the person would see it when opening it: { nest, id, app? }. Find views with context_list { type: \"view\" }. app: true shows only its app.",
    input_schema: {
      type: "object",
      properties: {
        nest: { type: "string", description: "The view's nest (id or name)" },
        id: { type: "string", description: "The view's id, from a read this turn" },
        app: { type: "boolean", description: "Show only the view's app" },
      },
      required: ["nest", "id"],
    },
    validate: (input) => {
      const f = find(input);
      return "refused" in f ? f.refused : null;
    },
    status: (input) => {
      const f = find(input);
      return "refused" in f ? "Looked for a view" : `Showed ${f.node.title} · ${f.nest.name}`;
    },
    run: async (input) => {
      const f = find(input);
      if ("refused" in f) return { content: f.refused, isError: true };
      return {
        content: `Shown to the person as a card under your answer: the view "${f.node.title}" from ${f.nest.name}. You can't see it; don't describe its contents unless you read them.`,
        card: { kind: "view", nest_id: f.nest.id, nest_name: f.nest.name, node_id: f.node.id, title: f.node.title, app: f.app },
      };
    },
  };
}

export const provider: Provider = {
  id: "view",
  tools: (ctx) => [showViewTool(ctx, (nest, id) => ctx.gathered.nodes.find((n) => n.nest_id === nest && n.id === id))],
  promptLines: () => ["When the person asks to see a view (a dashboard, board, table or app; type view), show it with show_view instead of retelling it."],
};
