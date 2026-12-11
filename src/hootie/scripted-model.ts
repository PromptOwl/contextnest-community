/**
 * The scripted model: a stand-in for Claude that plays turns written in
 * advance, so Hootie can be walked and e2e-tested without a model key.
 *
 * TEST ONLY. It is on only when the server starts with
 * HOOTIE_SCRIPTED_MODEL=true, and a server with NODE_ENV=production (the
 * Docker image) refuses to boot with it (assertScriptedModelAllowed). The
 * e2e launcher (tests/e2e-server) turns it on.
 *
 * Only the model is scripted. A scripted round's tool calls go through the
 * real tool loop (agent.ts): the same validation, access checks, Confirm
 * cards and citations as a real model's calls. The unit tests that replace
 * `streamRound` play their rounds with `playRound` from here, so there is
 * one scripted model, not one per test file.
 *
 * Scripts are keyed by the person's message: POST /hootie/script (a server
 * admin, only while the flag is on) stores `{message, rounds}`; when someone
 * asks exactly that message, round N of the turn plays rounds[N]. A message
 * with no script gets one plain answer.
 *
 * A round's text may say `{{tool_results}}`: it is replaced with the tool
 * results the model was given in the previous round, verbatim. A script that
 * repeats everything it was shown makes a leak visible on screen.
 */
import type { ModelMessage, RoundResult } from "./model.js";
import type { ModelCredential } from "../shared/model-credential.js";

export interface ScriptedRound {
  text?: string;
  calls?: Array<{ name: string; input: unknown }>;
}

/** The base URL that marks the scripted credential; nothing is ever fetched from it. */
export const SCRIPTED_BASE_URL = "scripted://hootie";

/** What a message with no script is answered with. */
export const UNSCRIPTED_ANSWER = "Scripted model: no script for this message.";

/** The flag as set, whatever the environment (the boot check reads this). */
function flagSet(): boolean {
  return process.env.HOOTIE_SCRIPTED_MODEL === "true";
}

/** On: the flag is set and this is not a production server. */
export function scriptedModelOn(): boolean {
  return flagSet() && process.env.NODE_ENV !== "production";
}

/** Boot check: a production server never runs the scripted model. */
export function assertScriptedModelAllowed(): void {
  if (flagSet() && process.env.NODE_ENV === "production") {
    throw new Error("HOOTIE_SCRIPTED_MODEL is a test-only switch and is refused when NODE_ENV=production. Unset it.");
  }
  if (flagSet()) console.warn("[hootie] SCRIPTED MODEL ON (test only): Hootie answers from scripts, not a model.");
}

/** The credential the scripted model answers on; null while it is off. */
export function scriptedCredential(): ModelCredential | null {
  return scriptedModelOn() ? { apiKey: "scripted", baseUrl: SCRIPTED_BASE_URL, source: "own", defaultModel: null } : null;
}

export function isScripted(baseUrl: string | null | undefined): boolean {
  return baseUrl === SCRIPTED_BASE_URL && scriptedModelOn();
}

/** One round, as a real streamRound returns it: its text streamed, its tool calls returned. */
export async function* playRound(round: ScriptedRound, n: number): AsyncGenerator<string, RoundResult> {
  if (round.text) yield round.text;
  const toolCalls = (round.calls ?? []).map((c, i) => ({ id: `call_${n}_${i}`, name: c.name, input: c.input }));
  return {
    toolCalls,
    assistant: [...(round.text ? [{ type: "text", text: round.text }] : []), ...toolCalls.map((c) => ({ type: "tool_use", ...c }))],
  };
}

const scripts = new Map<string, ScriptedRound[]>();
const MAX_SCRIPTS = 500;

export function setScript(message: string, rounds: ScriptedRound[]): void {
  if (scripts.size >= MAX_SCRIPTS) scripts.delete(scripts.keys().next().value as string);
  scripts.set(message.trim(), rounds);
}

let roundNo = 0;

/** streamRound on the scripted credential: the round of the asked message's script. */
export async function* scriptedRound(messages: ModelMessage[]): AsyncGenerator<string, RoundResult> {
  // The person's message is the last plain-text user turn; every assistant
  // turn after it is a round already played.
  let at = messages.length - 1;
  while (at >= 0 && !(messages[at].role === "user" && typeof messages[at].content === "string")) at--;
  const asked = at >= 0 ? String(messages[at].content).trim() : "";
  const played = messages.slice(at + 1).filter((m) => m.role === "assistant").length;
  const round = scripts.get(asked)?.[played] ?? { text: played === 0 ? UNSCRIPTED_ANSWER : "Done." };
  const last = messages[messages.length - 1];
  const shown = Array.isArray(last?.content)
    ? (last.content as Array<{ type?: string; content?: unknown }>)
        .filter((b) => b?.type === "tool_result")
        .map((b) => (typeof b.content === "string" ? b.content : JSON.stringify(b.content)))
        .join("\n")
    : "";
  const text = round.text?.replace("{{tool_results}}", shown);
  return yield* playRound({ ...round, text }, ++roundNo);
}

/** One agent-run turn (createTurn) on the scripted credential: it ends at once. */
export function scriptedTurn(): { content: Array<{ type: "text"; text: string }>; stop_reason: string; usage: { input_tokens: number; output_tokens: number } } {
  return { content: [{ type: "text", text: "Scripted model: nothing to do." }], stop_reason: "end_turn", usage: { input_tokens: 0, output_tokens: 0 } };
}

/** Validates POST /hootie/script's body; null when it isn't a script. */
export function parseScript(body: unknown): { message: string; rounds: ScriptedRound[] } | null {
  const b = body as { message?: unknown; rounds?: unknown } | null;
  if (!b || typeof b.message !== "string" || !b.message.trim() || !Array.isArray(b.rounds)) return null;
  const rounds: ScriptedRound[] = [];
  for (const r of b.rounds as Array<Record<string, unknown>>) {
    if (!r || typeof r !== "object") return null;
    if (r.text !== undefined && typeof r.text !== "string") return null;
    if (r.calls !== undefined && !Array.isArray(r.calls)) return null;
    const calls = ((r.calls as Array<{ name?: unknown; input?: unknown }>) ?? []).map((c) => ({ name: String(c?.name ?? ""), input: c?.input ?? {} }));
    rounds.push({ ...(typeof r.text === "string" ? { text: r.text } : {}), ...(calls.length ? { calls } : {}) });
  }
  return { message: b.message, rounds };
}
