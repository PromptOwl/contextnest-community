/**
 * The runner: how every Hootie turn reaches the model — Home and a nest's
 * panel (routes.ts), a conversation thread and MCP ask (agents/ask-nest.ts),
 * and a helper's child turn (task-provider.ts). One model route, one loop
 * call, one way rounds end. What each caller does with the events is its
 * sink: an SSE stream, a posted reply, a helper's answer.
 */
import { teamCredential } from "../shared/team-credential.js";
import { noModelKeyReason } from "../shared/model-key-copy.js";
import { resolveModelCredential, hootieModel, resolveGatewayModel, credentialLabel, ownModelRoute } from "../shared/model-credential.js";
import { ModelRoute } from "../shared/model-route.js";
import { OutOfCreditsError } from "../shared/out-of-credits.js";
import { AppError } from "../shared/errors.js";
import { hasEntitlement } from "../auth/entitlements.js";
import { runAgent, type AgentEvent, type HootieTool } from "./agent.js";
import { describeModelError, ModelRefusedError, ToolsRejectedError, type ModelTurn } from "./model.js";
import { stoppedLine, type TurnContext } from "./turn.js";

/** The turn's model: the admin's pick, on an own key where they added one. */
export interface HootieRoute {
  /** The model as stored (before the gateway's team prefix). */
  picked: string;
  route: ModelRoute;
}

/**
 * The one model setup (po-1419): the admin's pick; on PromptOwl's gateway, a
 * provider the admin added their own key for runs on that key and falls back
 * to the gateway when it fails. Null: no model credential at all.
 */
export async function hootieRoute(userId?: string): Promise<HootieRoute | null> {
  const base = (userId && await teamCredential({ userId })) || resolveModelCredential();
  if (!base) return null;
  const picked = hootieModel(base);
  const gatewayModel = await resolveGatewayModel(base, picked);
  const own = !base.hostedTeam && base.source === "promptowl" ? ownModelRoute(gatewayModel) : null;
  const credential = own?.credential ?? base;
  const model = own?.model ?? gatewayModel;
  console.log(`[hootie] model=${picked} call=${model} ${credentialLabel(credential)}`);
  return { picked, route: new ModelRoute(credential, model, own ? { fallbackModel: gatewayModel } : {}) };
}

/** No model credential: the 503 every Hootie surface answers (chat routes, ask-nest). */
export class NoModelKeyError extends AppError {
  readonly reason = "no_api_key";
  constructor() {
    super(
      503,
      noModelKeyReason(hasEntitlement("byok")),
    );
    this.name = "NoModelKeyError";
  }
}

/** What the person is told when a model round fails: the same words on every surface. */
export function failureText(err: unknown, route: HootieRoute["route"]): string {
  // Out of credits: the neutral line, because a thread or channel reply is read by everyone.
  if (err instanceof OutOfCreditsError) return err.message;
  return err instanceof ModelRefusedError ? err.message : describeModelError(err, { model: hootieModel(route.credential), gateway: !!route.credential.baseUrl });
}

/** What a helper leaves its parent turn: time to read the answer and reply. */
export const HELPER_RESERVE_MS = 8_000;

/** One loop over the route: the parts every caller shares. */
export interface LoopParams {
  system: string;
  cacheBreak?: number;
  turns: ModelTurn[];
  tools: HootieTool[];
  turn: TurnContext;
  fenceTag: string;
  signal: AbortSignal;
  stillAllowed: () => Promise<boolean>;
}

export function loop(r: HootieRoute, p: LoopParams): AsyncGenerator<AgentEvent> {
  const { credential, model } = r.route;
  return runAgent({ apiKey: credential.apiKey, model, baseUrl: credential.baseUrl, route: r.route, ...p });
}

/** The one more ask when a turn's answer came back empty, and the line when
 *  that is empty too (PO-1674). */
export const EMPTY_RETRY =
  "Answer my last question now, in plain words, from what you have. If you could not find what it needs, say what you looked for and that you could not find it.";
export const EMPTY_ANSWER = "I couldn't put an answer together for that. Ask me again, or name the document you mean.";

/**
 * One turn's rounds: with tools; once more without them when the model or
 * its gateway refuses tools (`refused`, after the caller looked further
 * itself) or when `again` says the first answer should be re-done with what
 * was found since; and the stopped-looking line when the budget or the
 * clock ended the looking. `sink` gets every event, and the final line as
 * text. An answer is never re-run for what it says: nothing structural
 * tells "I proposed it" from "Dana proposed it", and a second round could
 * put a card in front of the person that they never asked for (PO-1720).
 */
export async function runTurn(
  r: HootieRoute,
  p: Omit<LoopParams, "system" | "cacheBreak" | "tools"> & {
    prompt: (canSearch: boolean) => { system: string; cacheBreak?: number };
    tools: HootieTool[];
    sink: (ev: AgentEvent) => void | Promise<void>;
    /** After tools were refused, before answering without them. */
    refused?: () => Promise<void>;
    /** After the first answer: true re-answers without tools. */
    again?: (answer: string) => Promise<boolean>;
    /** The clock ran out (not a hang-up): the stopped line applies. */
    timedOut?: () => boolean;
  },
): Promise<{ answer: string; toolsRefused: boolean }> {
  let answer = "";
  let sawCard = false;
  const pass = async (canSearch: boolean, turns = p.turns) => {
    for await (const ev of loop(r, { ...p.prompt(canSearch), turns, tools: canSearch ? p.tools : [], turn: p.turn, fenceTag: p.fenceTag, signal: p.signal, stillAllowed: p.stillAllowed })) {
      if (p.signal.aborted) return;
      // Whatever was written before a tool call is superseded by what follows.
      if (ev.type === "status") answer = "";
      else if (ev.type === "text") answer += ev.text;
      else if (ev.type === "card") sawCard = true;
      await p.sink(ev);
    }
  };
  let toolsRefused = false;
  try {
    await pass(true);
    if (!p.signal.aborted && p.again && (await p.again(answer))) {
      answer = "";
      await pass(false);
    }
  } catch (err) {
    if (!(err instanceof ToolsRejectedError)) throw err;
    toolsRefused = true;
    await p.refused?.();
    answer = "";
    if (!p.signal.aborted) await pass(false);
  }
  if (p.timedOut?.()) p.turn.exhausted = true;
  // Never an empty answer (PO-1674): a turn whose last pass wrote nothing (a
  // refused call left it answer-only, and the model said nothing) is asked
  // once more for a plain answer, without tools; then a fixed line.
  if (!p.signal.aborted && !p.turn.exhausted && !sawCard && !answer.trim()) {
    const last = p.turns.at(-1);
    const turns = last?.role === "user" && typeof last.content === "string"
      ? [...p.turns.slice(0, -1), { ...last, content: `${last.content}\n\n${EMPTY_RETRY}` }]
      : [...p.turns, { role: "user" as const, content: EMPTY_RETRY }];
    await pass(false, turns);
    if (!p.signal.aborted && !answer.trim()) {
      answer = EMPTY_ANSWER;
      await p.sink({ type: "text", text: answer });
    }
  }
  if (p.turn.exhausted) {
    const line = `${answer.trim() ? "\n\n" : ""}${stoppedLine(p.turn)}`;
    answer += line;
    await p.sink({ type: "text", text: line });
  }
  return { answer, toolsRefused };
}
