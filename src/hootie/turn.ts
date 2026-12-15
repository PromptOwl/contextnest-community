/**
 * One question is one turn (PRD §3.1). The turn context is the server's
 * record of what this caller's model may name, and how much looking it may
 * do — pure state, no I/O, unit-tested in test/hootie-turn.test.ts.
 *
 * - `allowNestNodes` holds the node ids the SERVER handed this caller this
 *   turn (the open document, the first retrieval, every tool result), keyed
 *   by nest, each with the title the caller read. A node id the model passes
 *   to a tool must be in it, in that nest; a title must name exactly one node
 *   in it (`admitInNest`). Nothing a document says can add to it — only a
 *   tool result the server itself produced (must-never 4).
 * - The budget (§3.12) counts extra searches and reads separately, under one
 *   wall-clock cap. A call over budget is refused and ends the looking; the
 *   answer then says so with `stoppedLine`.
 * - `rejectedCall`: the model asked for something malformed or outside the
 *   allowlist. The turn is answer-only from then on.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { citationKey } from "./citations.js";
import type { InstructionLayer } from "./instructions.js";

export type EffortPreset = "quick" | "standard" | "thorough";

export interface Budget {
  /** Extra searches the model may run (ticket B's cap is 2). */
  searches: number;
  reads: number;
  /** Looking up a colleague by name (find_people): its own small allowance,
   *  so finding a person never costs a search or a read. Default LOOKUPS. */
  lookups?: number;
  wallClockMs: number;
}

/** People lookups a turn may make when its budget doesn't say. */
export const LOOKUPS = 4;

/** Every tool call a turn may make, all kinds together. */
export const callCap = (b: Budget): number => b.searches + b.reads + (b.lookups ?? LOOKUPS);

export const EFFORT_PRESETS: Record<EffortPreset, Budget> = {
  quick: { searches: 1, reads: 3, wallClockMs: 10_000 },
  standard: { searches: 2, reads: 6, wallClockMs: 20_000 },
  thorough: { searches: 2, reads: 12, wallClockMs: 40_000 },
};

/** Until the admin setting lands (H6a), every nest runs Standard. */
export const DEFAULT_EFFORT: EffortPreset = "standard";

/** The budget bucket a tool spends: "search", "read", or one a provider
 *  declares (people's "lookup"), which gets the `lookups` allowance. */
export type ToolKind = string;

/**
 * Which call of the turn is running: the loop (agent.ts) sets it. One
 * round's calls run at once (PO-1661), so they can propose out of order;
 * the confirm card (confirm.ts) lists them in the order the model asked,
 * which is the order they run on Confirm (an app's view after its page).
 */
export const callSeat = new AsyncLocalStorage<number>();

export interface TurnCaller {
  userId: string;
  email: string;
  /** Hootie runs only as a signed-in person: never on an API key. */
  apiKeyId: null;
}

/** The key a node has in a turn that spans nests: ids are unique per nest only. */
export const nestNodeKey = (nestId: string, nodeId: string): string => `${nestId}\u0000${nodeId}`;

export class TurnContext {
  /** The one nest a nest's Hootie asks about; null on Home, across nests. */
  readonly nestId: string | null;
  readonly turnId: string;
  /** Set on a helper's turn: the turn that started it. */
  readonly parentTurnId: string | null;
  readonly caller: TurnCaller;
  /** The raw user message, verbatim, for deterministic checks. */
  readonly userText: string;
  readonly budget: Budget;
  /** `nestNodeKey(nest, id)` → the title as this caller read it. */
  readonly allowNestNodes = new Map<string, string>();
  readonly used: Record<ToolKind, number> = { search: 0, read: 0, lookup: 0 };
  /** The turn record "What shaped this answer" is built from (PO-1657):
   *  the instruction layers it was framed by, and every tool call that ran. */
  layers: InstructionLayer[] = [];
  readonly calls: Array<{ tool: string; input: unknown }> = [];
  rejectedCall = false;
  /** A call was refused for budget or time: no more looking this turn. */
  exhausted = false;
  private readonly now: () => number;
  private readonly startedAt: number;

  constructor(opts: {
    nestId: string | null;
    turnId: string;
    caller: { userId: string; email: string };
    userText: string;
    budget?: Budget;
    now?: () => number;
    /** A helper's turn (task-provider.ts): the turn that started it. */
    parentTurnId?: string;
  }) {
    this.parentTurnId = opts.parentTurnId ?? null;
    this.nestId = opts.nestId;
    this.turnId = opts.turnId;
    this.caller = { userId: opts.caller.userId, email: opts.caller.email, apiKeyId: null };
    this.userText = opts.userText;
    this.budget = { ...(opts.budget ?? EFFORT_PRESETS[DEFAULT_EFFORT]) };
    this.now = opts.now ?? Date.now;
    this.startedAt = this.now();
  }

  /** Called only with what a server read returned for this caller. */
  allowInNest(nestId: string, id: string, title: string): void {
    const key = nestNodeKey(nestId, id);
    if (!this.allowNestNodes.has(key)) this.allowNestNodes.set(key, title);
  }

  allowedInNest(nestId: string, id: string): boolean {
    return this.allowNestNodes.has(nestNodeKey(nestId, id));
  }

  /** No more tool calls this turn: the model must answer with what it has. */
  get answerOnly(): boolean {
    return this.rejectedCall || this.exhausted;
  }

  elapsedMs(): number {
    return this.now() - this.startedAt;
  }
}

/**
 * A node the model named in `nestId`, by an id the turn was handed or by a
 * title exactly one allowed node there has (case, dash and quote variants
 * aside). Null: not one this caller may name.
 */
export function admitInNest(ctx: TurnContext, nestId: string, ref: unknown): { id: string; title: string } | null {
  if (typeof ref !== "string" || !ref.trim()) return null;
  const byId = ctx.allowNestNodes.get(nestNodeKey(nestId, ref));
  if (byId !== undefined) return { id: ref, title: byId };
  const key = citationKey(ref);
  const prefix = nestNodeKey(nestId, "");
  const matches = [...ctx.allowNestNodes].filter(([k, t]) => k.startsWith(prefix) && citationKey(t) === key);
  return matches.length === 1 ? { id: matches[0][0].slice(prefix.length), title: matches[0][1] } : null;
}

/**
 * Spend one call of `kind`. False — and the turn is exhausted — when that
 * budget is used up or the wall-clock cap has passed.
 */
export function spend(ctx: TurnContext, kind: ToolKind): boolean {
  const cap = kind === "search" ? ctx.budget.searches : kind === "read" ? ctx.budget.reads : (ctx.budget.lookups ?? LOOKUPS);
  if (ctx.exhausted || (ctx.used[kind] ?? 0) >= cap || ctx.elapsedMs() > ctx.budget.wallClockMs) {
    ctx.exhausted = true;
    return false;
  }
  ctx.used[kind] = (ctx.used[kind] ?? 0) + 1;
  return true;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The fixed line an answer ends with when the looking was cut short. */
export function stoppedLine(ctx: TurnContext): string {
  return `I stopped looking after ${plural(ctx.used.search, "search", "searches")} and ${plural(ctx.used.read, "read", "reads")}.`;
}

/**
 * Questions one person may ask per window, across ALL nests and surfaces —
 * the budget guards one server-wide key, so it is keyed per user. Each is a
 * paid external call: a looping client must hit a ceiling, invisible to
 * someone working through a topic.
 */
export const CHAT_BUDGET = { max: 30, windowMs: 5 * 60_000 };

/** Time the answer itself gets after the looking budget (§3.12). */
export const ANSWER_GRACE_MS = 30_000;

/**
 * When the whole turn is cut off — looking and answering. A route-level deadline, not only a check when a tool
 * call is admitted (security r1 F8). An object so a test can shorten it.
 */
export const turnDeadline = {
  ms: (budget: Budget): number => budget.wallClockMs + ANSWER_GRACE_MS,
};

/** The longest any turn can run, whatever its effort. A message still marked
 *  as being written after this was cut off (the process died): it is not
 *  being written any more (PO-1703). */
export const LONGEST_TURN_MS = Math.max(...Object.values(EFFORT_PRESETS).map((b) => b.wallClockMs)) + ANSWER_GRACE_MS;
