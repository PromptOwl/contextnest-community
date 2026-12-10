/**
 * Context assembly: everything Hootie reads before the model's first round,
 * in one place, for every surface. Separate from the loop and the tools.
 *
 * - One nest: the open document first (cut to its own budget, never
 *   dropped), its neighbours in the room it left, then the question; the
 *   nest's standing instructions.
 * - Home: the question in every nest of the principal, merged round-robin
 *   under one budget so no nest crowds out the rest, each block naming its
 *   nest.
 * - `broaden`: the deterministic second look in one nest, when the first was
 *   thin and the model didn't (or couldn't) look further.
 * - `acrossNests`: the one fan-out over the principal's nests — bounded in
 *   nests and in time, so a slow nest never holds the first token.
 *
 * Everything runs through `resolveContext` or an MCP op AS THE PERSON;
 * nothing here decides what is readable.
 */
import { resolveContext, approxTokens, type ContextNodeSummary, type ContextResult } from "../nodes/context-service.js";
import { standingBlockFor } from "../governance/always-include-service.js";
import { extractMentions, stripMentions } from "../shared/mentions.js";
import type { ClientMetadata } from "../shared/client-metadata.js";
import { tokenizePrompt } from "../nodes/prompt-compiler.js";
import { AccessLostError } from "./agent.js";
import { Gathered, modelBlock, nestBlock, type GatheredNode } from "./retrieval.js";
export { nestBlock } from "./retrieval.js";
import type { Principal, ReadableNest } from "./principal.js";
import { renderLayers, resolveLayers, type InstructionLayer, type LayerPreview } from "./instructions.js";
import { refreshSystemDocs, systemPrompt } from "./system-nest.js";
import { promptRules, type PromptRules } from "./prompt.js";

/** How Hootie's own reads are attributed in the activity log. */
export const HOOTIE_CLIENT: ClientMetadata = { agent: "hootie" };

/** Nests a fan-out reaches up front (pinned first, then the fuller ones). */
export const MAX_NESTS = 12;
/** The pre-first-token budget of one fan-out: a nest slower than this is
 *  left out of the first look (the model can still search it). */
export const PRELOAD_MS = 4000;
/** Retrieval budget per source (anchor document, question) — tokens. */
const CONTEXT_BUDGET = 6000;
/** The open document's own budget: over it, it is cut (and says so). */
const ANCHOR_BUDGET = 6000;
/** Room its neighbours always get, however much the open document took. */
const NEIGHBOUR_FLOOR = 1500;
/** Tokens for the whole first retrieval across nests, and per nest. */
export const ACROSS_BUDGET = 8000;
const PER_NEST = 3000;
/** Tokens per broadening retrieval. */
const BROADEN_BUDGET = 4000;

/**
 * Run `f` in the principal's nests (pinned first, at most `max`, empty ones
 * skipped unless `all`), in parallel, each bounded by `ms`. A nest that
 * fails or runs late is left out — that nest's problem, not the question's.
 */
export async function acrossNests<T>(
  principal: Principal,
  f: (nest: ReadableNest) => Promise<T>,
  opts: { max?: number; ms?: number; all?: boolean } = {},
): Promise<Array<{ nest: ReadableNest; value: T }>> {
  const nests = principal
    .ranked()
    .filter((n) => opts.all || n.document_count !== 0)
    .slice(0, opts.max ?? MAX_NESTS);
  const ms = opts.ms ?? PRELOAD_MS;
  const settled = await Promise.allSettled(
    nests.map(async (nest) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`over ${ms} ms`)), ms);
      });
      try {
        return { nest, value: await Promise.race([f(nest), late]) };
      } finally {
        clearTimeout(timer);
      }
    }),
  );
  return settled.flatMap((x) => {
    if (x.status === "fulfilled") return [x.value];
    console.error("[hootie] one nest left out of the first look", x.reason);
    return [];
  });
}

export interface Assembled {
  gathered: Gathered;
  /** The open document (one nest only). */
  anchor: ContextNodeSummary | null;
  /** The question's own retrieval in one nest, for `broaden`. */
  first: ContextResult | null;
  /** The message without its @names. */
  question: string;
  /** The instruction layers (instructionLayers): the cached part and the person's own. */
  instructions: InstructionLayersOut;
  /** The rule documents (prompt.ts promptRules). */
  rules: PromptRules;
}

/**
 * What the turn reads before round one. Null: the open document isn't one
 * this person can ask about (one answer for "missing" and "not yours").
 */
export async function assemble(params: {
  principal: Principal;
  message: string;
  /** The document the panel has open (one nest only), id-shaped already. */
  nodeId?: string | null;
  client?: ClientMetadata;
  /** Home: the document a step is about (next-steps.ts NodeRef), read as
   *  the person and handed over as a document like any other. */
  subject?: { nestId: string; nodeId: string } | null;
  /** "Try it" (PO-1656): a draft layer instead of the live one. */
  preview?: LayerPreview | null;
}): Promise<Assembled | null> {
  const { principal, message } = params;
  const client = params.client ?? HOOTIE_CLIENT;
  const nestId = principal.nestId;
  const gathered = new Gathered();
  // @names are colleagues, not search terms: a mention mustn't drag in every
  // document that quotes an email.
  const question = stripMentions(message);
  const base = { userId: principal.userId, baseUrl: principal.baseUrl, client };
  let anchor: ContextNodeSummary | null = null;
  let first: ContextResult | null = null;

  if (nestId && params.nodeId) {
    // By id, never by title (titles aren't unique). Drafts too: the person
    // has it OPEN, often as the draft they are writing. The document alone
    // first (a one-document result is never budgeted away), cut to its own
    // budget; then its neighbours in the room it left.
    const selector = `[[${params.nodeId}]]`;
    const own = await resolveContext({ ...base, nestId, body: { selector, hops: 0, max_tokens: ANCHOR_BUDGET, include_drafts: true } });
    const at = own.nodes.findIndex((n) => n.id === params.nodeId);
    if (at < 0) return null;
    anchor = own.nodes[at];
    const block = modelBlock(own.blocks[at], ANCHOR_BUDGET);
    gathered.add(anchor, block);
    const room = Math.max(NEIGHBOUR_FLOOR, CONTEXT_BUDGET - approxTokens(block));
    const near = await resolveContext({
      ...base,
      nestId,
      body: { selector, hops: 1, max_tokens: room + approxTokens(own.blocks[at].markdown), include_drafts: true },
    });
    gathered.take(near);
  } else if (!nestId && params.subject) {
    // By id, as the open document is; a document this person can't open is
    // a missing one.
    const { nestId: inNest, nodeId } = params.subject;
    const nest = principal.nests.get(inNest);
    if (!nest || !(await principal.mayOpen(inNest, nodeId))) return null;
    const own = await resolveContext({ ...base, nestId: inNest, body: { selector: `[[${nodeId}]]`, hops: 0, max_tokens: ANCHOR_BUDGET, include_drafts: true } });
    const at = own.nodes.findIndex((n) => n.id === nodeId);
    if (at < 0) return null;
    // Its id rides with it, inside the block: data, like the title.
    gathered.add({ ...own.nodes[at], nest_id: nest.id, nest_name: nest.name }, nestBlock(nest, `Id: ${nodeId}\n${modelBlock(own.blocks[at], ANCHOR_BUDGET)}`));
  }

  if (question && nestId) {
    first = await resolveContext({ ...base, nestId, body: { prompt: question, max_tokens: CONTEXT_BUDGET } });
    gathered.take(first);
  } else if (question) {
    await questionAcrossNests(principal, question, client, gathered);
  }

  // The organization's, the nest's (always-include) and the person's layers.
  // Every Hootie document read once per turn (system-nest.ts), then the rules.
  const [instructions] = await Promise.all([instructionLayers({ userId: principal.userId, userEmail: principal.email, nestId, preview: params.preview }), refreshSystemDocs()]);
  const rules = promptRules();
  return { gathered, anchor, first, question, instructions, rules };
}

/**
 * The instruction step of context assembly (PO-1656): the layers that frame
 * this person's turn — the organization's, the nest's always-include
 * documents (when the turn is in one nest), the person's own — resolved
 * once, rendered once, inside their budget (instructions.ts). Never throws:
 * a layer that can't be read is left out, and a failure keeps at least the
 * nest's standing block.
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
 * `text` is everything before it: the same for every person in a nest until
 * a document gets a new version. `personal` goes after it. `cacheKey` names
 * the document versions `text` was built from.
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

/** Home's first look: each nest's best match, then each nest's second, … */
async function questionAcrossNests(principal: Principal, question: string, client: ClientMetadata, gathered: Gathered): Promise<void> {
  const results = await acrossNests(principal, (nest) =>
    resolveContext({ nestId: nest.id, userId: principal.userId, baseUrl: principal.baseUrl, client, body: { prompt: question, max_tokens: PER_NEST } }),
  );
  const lists = results.map(({ nest, value: r }) =>
    r.nodes.map((n, i) => ({ node: { ...n, nest_id: nest.id, nest_name: nest.name } as GatheredNode, block: nestBlock(nest, modelBlock(r.blocks[i])) })),
  );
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
}

/**
 * Might the message name a colleague? An @tag, an email, or a capitalised
 * word after the first. Only then are the rosters read before round one.
 */
export function mayNameSomeone(message: string): boolean {
  if (extractMentions(message).length > 0 || /\S@\S/.test(message)) return true;
  return message
    .split(/\s+/)
    .slice(1)
    .some((w) => /^\p{Lu}/u.test(w));
}

// ─── Broadening ─────────────────────────────────────────────────────────

/** Weak = the question compiled to no tag or title, or fewer than two hits. */
export function isWeakRetrieval(r: ContextResult | null): boolean {
  if (!r) return true;
  const compiled = r.trace.compiled;
  const matched = compiled ? compiled.matched_tags.length + compiled.matched_titles.length : 0;
  return matched === 0 || r.nodes.length < 2;
}

/** Strip a common English ending, keeping a stem of at least 4 letters. */
export function stem(word: string): string {
  const m = /^(.{4,}?)(?:ations?|ments?|ings?|ers?|ies|es|ed|ly|s)$/.exec(word);
  return m ? m[1] : word;
}

/** The question's keywords, stemmed — null when stemming changes nothing. */
export function relaxedQuery(question: string): string | null {
  const tokens = tokenizePrompt(question);
  const stems = Array.from(new Set(tokens.map(stem)));
  return stems.length && stems.join(" ") !== tokens.join(" ") ? stems.join(" ") : null;
}

/**
 * The deterministic second look in one nest: the question's keywords relaxed
 * to their stems (the scorer matches word prefixes), then the link-graph
 * neighbours of the best two hits. Gated retrievals as the person, with
 * `stillAllowed` before each.
 */
export async function broaden(params: {
  principal: Principal;
  question: string;
  first: ContextResult | null;
  gathered: Gathered;
  client?: ClientMetadata;
}): Promise<void> {
  const { principal, question, first, gathered } = params;
  const base = { nestId: principal.nestId!, userId: principal.userId, baseUrl: principal.baseUrl, client: params.client ?? HOOTIE_CLIENT };
  const gate = async () => {
    if (!(await principal.stillAllowed())) throw new AccessLostError();
  };
  const hits: ContextNodeSummary[] = [...(first?.nodes ?? [])];
  const relaxed = relaxedQuery(question);
  if (relaxed) {
    await gate();
    const r = await resolveContext({ ...base, body: { prompt: relaxed, max_tokens: BROADEN_BUDGET } });
    gathered.take(r);
    hits.push(...r.nodes);
  }
  const top = [...new Set(hits.filter((n) => n.via !== "hop").map((n) => n.id))].slice(0, 2);
  if (top.length === 0) return;
  await gate();
  gathered.take(await resolveContext({ ...base, body: { selector: top.map((id) => `[[${id}]]`).join(" | "), hops: 1, max_tokens: BROADEN_BUDGET } }));
}
