/**
 * Context assembly on Home: what Hootie reads before the model's first round
 * when the question spans the person's nests. Separate from the loop and
 * from the tools.
 *
 * Every nest of the turn's principal (principal.ts — only nests this person may ask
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
import type { Principal, ReadableNest } from "./principal.js";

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
  principal: Principal;
  question: string;
  client: ClientMetadata;
  gathered: Gathered;
}): Promise<{ searched: ReadableNest[] }> {
  const { principal, question, client, gathered } = params;
  const searched = principal.ranked().filter((n) => n.document_count !== 0).slice(0, MAX_NESTS);
  const results = await Promise.allSettled(
    searched.map(async (nest) => ({
      nest,
      r: await resolveContext({
        nestId: nest.id,
        userId: principal.userId,
        baseUrl: principal.baseUrl,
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
