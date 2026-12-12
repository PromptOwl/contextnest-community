/**
 * One turn of a metacognition agent's ReAct loop: a Messages API call with
 * tools. Kept to a single function with a plain contract so the loop (and its
 * tests) never touch the SDK — tests replace `createTurn` with a script and
 * exercise everything else for real, the way Hootie's tests replace
 * streamAnswer.
 */
import Anthropic from "@anthropic-ai/sdk";
import type { ModelCredential } from "../shared/model-credential.js";
import { ModelRoute, type ModelRouteTrace } from "../shared/model-route.js";
import { isScripted, scriptedTurn } from "../hootie/scripted-model.js";

export interface TurnRequest {
  model: string;
  system: string;
  messages: Anthropic.MessageParam[];
  tools: Anthropic.Tool[];
  max_tokens: number;
  /** Set (e.g. 0 for the Surfaces judge) → a plain, untuned call at this
   *  temperature: adaptive thinking requires the default temperature. */
  temperature?: number;
}

export interface TurnResult {
  content: Anthropic.ContentBlock[] | Array<Record<string, unknown>>;
  stop_reason: string | null;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    cache_read_input_tokens?: number | null;
    cache_creation_input_tokens?: number | null;
  };
  stop_details?: { explanation?: string | null } | null;
  /** Set when this call (or an earlier one on the same route) fell back to PromptOwl's gateway. */
  model_route?: ModelRouteTrace;
}

/**
 * Models (per endpoint) that rejected the tuned request and took the bare one.
 * The model is admin-set and may be a gateway model that knows nothing of
 * adaptive thinking or effort; remembered so only the first turn pays the
 * extra round trip — the same rule as Hootie's model call.
 */
const plainModels = new Set<string>();

/** Models (per endpoint) that refused a `temperature` and took the call without it. */
const noTemperatureModels = new Set<string>();

/**
 * Non-streaming on purpose: a turn is a bounded `max_tokens` (the loop caps
 * it), the loop needs the whole message before it can run tools, and nothing
 * renders tokens as they arrive. Adaptive thinking at `medium` effort: the
 * work is reading and proposing, not deep reasoning, and every turn is billed.
 * Thinking blocks come back in `content` and the loop appends them unchanged.
 */
export async function createTurn(params: {
  credential: ModelCredential;
  request: TurnRequest;
  signal?: AbortSignal;
  /**
   * The run's route (po-1419): pass one route for every turn of a run so a
   * fallback to PromptOwl's gateway sticks. Without one, this call alone may
   * fall back. Either way the fallback is the route's, never the caller's.
   */
  route?: ModelRoute;
}): Promise<TurnResult> {
  const route = params.route ?? new ModelRoute(params.credential, params.request.model);
  const res = await route.call(
    (credential, model) => turnOn(credential, { ...params.request, model }, params.signal),
    params.signal,
  );
  return route.fallback ? { ...res, model_route: route.fallback } : res;
}

/** One call on one credential: the tuned request, with its one-step retries. */
async function turnOn(credential: ModelCredential, request: TurnRequest, signal?: AbortSignal): Promise<TurnResult> {
  // A test server's scripted model (src/hootie/scripted-model.ts) ends the turn at once.
  if (isScripted(credential.baseUrl)) return scriptedTurn();
  const client = clientFor(credential.apiKey, credential.baseUrl);
  const key = `${credential.baseUrl ?? ""}|${request.model}`;
  const base = {
    model: request.model,
    max_tokens: request.max_tokens,
    // Two cache breakpoints. The system prompt (persona + instructions) and
    // the tool list open every request unchanged; the run's first user
    // message — its memory of past runs and verdicts — follows them and is
    // also fixed for the run. Caching through it means each later turn pays
    // full price only for the conversation since.
    system: [{ type: "text" as const, text: request.system, cache_control: { type: "ephemeral" as const } }],
    messages: withMemoryBreakpoint(request.messages),
    tools: request.tools,
  };
  if (request.temperature !== undefined) {
    // Current Claude models 400 on a non-default temperature (po-1407): retry once
    // at the default and remember the model. Any other 400 is thrown.
    if (!noTemperatureModels.has(key)) {
      try {
        return (await client.messages.create({ ...base, temperature: request.temperature }, { signal })) as TurnResult;
      } catch (err) {
        const e = err as { status?: number; error?: { error?: { message?: string } }; message?: string };
        const msg = `${e?.error?.error?.message ?? ""} ${e?.message ?? ""}`.toLowerCase();
        // The API's invalid_request_error names the parameter; gateways keep the wording.
        if (e?.status !== 400 || !/temperature|sampling/.test(msg)) throw err;
        const res = (await client.messages.create(base, { signal })) as TurnResult;
        if (noTemperatureModels.size < 100) noTemperatureModels.add(key); // hard bound; one entry per configured model
        return res;
      }
    }
    return (await client.messages.create(base, { signal })) as TurnResult;
  }
  if (!plainModels.has(key)) {
    try {
      // `as any`: this SDK version's params type predates `output_config`.
      return (await client.messages.create(
        { ...base, thinking: { type: "adaptive" }, output_config: { effort: "medium" } } as any,
        { signal },
      )) as TurnResult;
    } catch (err) {
      // Only a rejection of the tuning itself falls back. Any other 400 (a
      // bad tools or messages payload) is a real error: retrying would bill a
      // second round trip and mark a capable model "plain" for good.
      const e = err as { status?: number; error?: { error?: { message?: string } }; message?: string };
      const msg = `${e?.error?.error?.message ?? ""} ${e?.message ?? ""}`.toLowerCase();
      if (e?.status !== 400 || !/thinking|effort|output_config|adaptive/.test(msg)) throw err;
      const plain = (await client.messages.create(base, { signal })) as TurnResult;
      plainModels.add(key);
      return plain;
    }
  }
  return (await client.messages.create(base, { signal })) as TurnResult;
}

/** Mark the end of the first (memory) message as a cache breakpoint. The
 *  caller's array is left as it was. */
export function withMemoryBreakpoint(messages: Anthropic.MessageParam[]): Anthropic.MessageParam[] {
  const [first, ...rest] = messages;
  if (!first || first.role !== "user" || typeof first.content !== "string") return messages;
  return [
    { role: "user", content: [{ type: "text", text: first.content, cache_control: { type: "ephemeral" } }] },
    ...rest,
  ];
}

let cached: { apiKey: string; baseUrl: string | null; client: Anthropic } | null = null;
function clientFor(apiKey: string, baseUrl: string | null): Anthropic {
  if (!cached || cached.apiKey !== apiKey || cached.baseUrl !== baseUrl) {
    cached = { apiKey, baseUrl, client: new Anthropic({ apiKey, ...(baseUrl ? { baseURL: baseUrl } : {}) }) };
  }
  return cached.client;
}

/**
 * List price per million tokens (Anthropic first-party, as of 2026-09-25), by
 * model family, for the run's cost
 * ESTIMATE. Not a bill: PromptOwl's gateway meters credits itself, and an own
 * key is billed by the customer's provider. A model this doesn't recognise
 * gets no estimate rather than a wrong one.
 */
const PRICES: Array<[RegExp, { input: number; output: number; cacheRead: number; cacheWrite: number }]> = [
  [/fable|mythos/i, { input: 10, output: 50, cacheRead: 0.25, cacheWrite: 12.5 }],
  [/opus-5-5/i, { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 }],
  [/opus/i, { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 }],
  [/sonnet-5/i, { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 }],
  [/sonnet/i, { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 }],
  [/haiku/i, { input: 1, output: 5, cacheRead: 0.1, cacheWrite: 1.25 }],
];

export interface Usage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
}

export function estimateCostUsd(model: string, u: Usage): number | null {
  const hit = PRICES.find(([re]) => re.test(model));
  if (!hit) return null;
  const p = hit[1];
  const usd =
    (u.input_tokens * p.input +
      u.output_tokens * p.output +
      u.cache_read_input_tokens * p.cacheRead +
      u.cache_creation_input_tokens * p.cacheWrite) /
    1_000_000;
  return Math.round(usd * 10_000) / 10_000;
}
