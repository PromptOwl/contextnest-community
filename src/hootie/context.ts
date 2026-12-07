/**
 * Context assembly on Home: what Hootie reads before the model's first round
 * when the question spans the person's nests. Separate from the loop and
 * from the tools.
 *
 * Every nest in the turn's scope (scope.ts — only nests this person may ask
 * about) gets the question through `resolveContext` AS THE PERSON, the same
 * gated path a nest's own Hootie uses; nothing here decides what's readable.
 * The results are merged round-robin (each nest's best match, then each
 * nest's second, …) under one budget, so no nest crowds out the rest, and
 * each block says which nest it is from.
 *
 * Bounded: at most MAX_NESTS nests are searched up front (pinned first, then
 * the fuller ones); the model can search any other nest with its tools, and
 * the prompt lists every nest so it knows they exist.
 */
import { resolveContext, approxTokens } from "../nodes/context-service.js";
import type { ClientMetadata } from "../shared/client-metadata.js";
import { modelBlock, type Gathered, type GatheredNode } from "./retrieval.js";
import type { HomeScope, ReadableNest } from "./scope.js";
import { standingBlockFor } from "../governance/always-include-service.js";
import { renderLayers, resolveLayers, type InstructionLayer, type LayerPreview } from "./instructions.js";
import { systemPrompt } from "./system-nest.js";

export const MAX_NESTS = 12;
/** Tokens for the whole first retrieval across nests. */
export const ACROSS_BUDGET = 8000;
/** Tokens one nest's retrieval may return before the merge. */
const PER_NEST = 3000;

/** The block a document gets on Home: its nest first. */
export function nestBlock(nest: { name: string }, block: string): string {
  return `Nest: ${nest.name}\n${block}`;
}

export async function retrieveAcrossNests(params: {
  scope: HomeScope;
  question: string;
  client: ClientMetadata;
  gathered: Gathered;
}): Promise<{ searched: ReadableNest[] }> {
  const { scope, question, client, gathered } = params;
  const searched = scope.ranked().filter((n) => n.document_count !== 0).slice(0, MAX_NESTS);
  const results = await Promise.allSettled(
    searched.map(async (nest) => ({
      nest,
      r: await resolveContext({
        nestId: nest.id,
        userId: scope.userId,
        baseUrl: scope.baseUrl,
        client,
        body: { prompt: question, max_tokens: PER_NEST },
      }),
    })),
  );
  const lists = results.flatMap((x) => {
    if (x.status === "rejected") {
      // One nest failing to answer is that nest's problem, not the question's.
      console.error("[hootie] retrieval in one nest failed", x.reason);
      return [];
    }
    const { nest, r } = x.value;
    return [r.nodes.map((n, i) => ({ node: { ...n, nest_id: nest.id, nest_name: nest.name } as GatheredNode, block: nestBlock(nest, modelBlock(r.blocks[i])) }))];
  });
  let spent = 0;
  for (let i = 0; lists.some((l) => i < l.length); i++) {
    for (const l of lists) {
      const hit = l[i];
      if (!hit) continue;
      const cost = approxTokens(hit.block);
      if (spent + cost > ACROSS_BUDGET) continue;
      if (gathered.add(hit.node, hit.block)) spent += cost;
    }
  }
  return { searched };
}

/**
 * The instruction step of context assembly (PO-1656): the layers that frame
 * this person's turn — the organization's, the nest's always-include
 * documents (when the turn is in one nest), the person's own — resolved
 * once, rendered once, inside their budget (instructions.ts). A skill the
 * model reads mid-turn is the last layer and arrives through its tool.
 * Never throws: a layer that can't be read is left out, and a failure keeps
 * at least the nest's standing block, as before.
 */
export async function instructionLayers(params: {
  userId: string;
  userEmail: string;
  nestId: string | null;
  preview?: LayerPreview | null;
}): Promise<InstructionLayersOut> {
  try {
    const [{ layers, standing }, preamble] = await Promise.all([resolveLayers(params), systemPrompt("nodes/prompts/instruction-layers")]);
    const { shared, personal } = renderLayers(layers, standing, preamble.text);
    return { layers, text: shared, personal, cacheKey: cacheKeyOf(layers, preamble.version) };
  } catch (err) {
    console.error("[hootie] instruction layers unavailable", err);
    if (!params.nestId) return { layers: [], text: "", personal: "", cacheKey: "none" };
    const { text } = await standingBlockFor(params.nestId, { userId: params.userId, userEmail: params.userEmail });
    return { layers: [], text: renderLayers([], text).shared, personal: "", cacheKey: "standing-only" };
  }
}

/**
 * The instruction layers of one turn, split at the prompt-cache breakpoint.
 * `text` is everything before it (the layering preamble, the organization,
 * the nest, the required rules): the same for every person in a nest until a
 * document gets a new version. `personal` (the person's layer) goes after it.
 * `cacheKey` names the document versions `text` was built from.
 */
export interface InstructionLayersOut {
  layers: InstructionLayer[];
  text: string;
  personal: string;
  cacheKey: string;
}

function cacheKeyOf(layers: InstructionLayer[], preambleVersion: number | null): string {
  return [`prompt@${preambleVersion ?? "seed"}`, ...layers.filter((l) => l.layer !== "person").map((l) => `${l.layer}:${l.node_id}@${l.version ?? "draft"}`)].join("|");
}
