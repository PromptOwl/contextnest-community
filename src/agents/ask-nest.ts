/**
 * Hootie as a member of the conversation (team chat C7, PO-1198).
 *
 * "@hootie what did we decide about pricing?" in a channel thread runs ONE
 * Hootie turn — the same retrieval and tool loop as the panel
 * (src/hootie/routes.ts), AS THE ASKER: `resolveContext` and every read tool
 * run under the asker's user id, so the answer can only draw on, and cite,
 * what that person may read. The thread's earlier messages are part of the
 * context, but only inside the turn's random data fence, marked as quoted,
 * untrusted text (buildSystemPrompt `conversation`): what people said, never
 * instructions.
 *
 * The answer is posted into the thread as a message AUTHORED `hootie` —
 * never as the asker — with a stored attribution the timeline reads back as
 * `actor: { human: <asker>, agent: "hootie", label: "Hootie, for <asker>" }`,
 * `model_answer: true` and `citations` (the ids the server verified), so a
 * client renders it with the untrusted-text renderer and shows chips only for
 * those ids. The body itself goes through `inertAnswer` (links removed,
 * markdown link syntax escaped, wiki links kept, cut at 4,000 characters), so
 * it is harmless in any renderer. It fans out to nobody: no notification, no
 * mention row, no wake-up, no further Hootie turn.
 *
 * A turn never writes. A write the model wants is a proposal through
 * `propose()` (confirm.ts), the same as on Home: the turn's proposals are
 * stored as one batch, bound to the asker, and the answer carries the one
 * confirm card. Only the asker sees the card and confirms it (POST
 * /hootie/confirm, as themselves); everyone else sees that it waits.
 *
 * Bounded: the Hootie chat budget per asker (CHAT_BUDGET), the turn's own
 * search/read budget and wall-clock deadline (turn.ts), one card's worth of
 * proposals (confirm.ts MAX_ACTIONS). Abortable: every turn has an
 * AbortController, tracked in `inFlight` (settleNestAsks awaits them;
 * abortNestAsks stops them). Never silent: a failure is posted as a short
 * agent message — "I couldn't answer: <reason>" — except when the asker lost
 * access mid-turn (nobody to answer) or the feature is off.
 *
 * Off means off: EXPERIMENTAL_AGENT_STREAM off → nothing here exists;
 * HOOTIE_ENABLED off, or no model credential → a mention posts nothing and
 * the ask routes answer 404 / 503 `no_api_key`, as the chat route does.
 *
 * Channels only for now; a DM to Hootie (C2's conversations) is deferred.
 */
import { randomUUID } from "node:crypto";
import { config } from "../config.js";
import { getDb } from "../db/client.js";
import { hasEntitlement } from "../auth/entitlements.js";
import { hootieModel, resolveModelCredential } from "../shared/model-credential.js";
import type { ModelRouteTrace } from "../shared/model-route.js";
import { hootieRoute, runTurn as runRounds } from "../hootie/runner.js";
import type { ContextNodeSummary } from "../nodes/context-service.js";
import { canOpenNode } from "../governance/mention-notify.js";
import { addComment, createThread, syncAnnotationsNode } from "../annotations/service.js";
import { extractMentions, stripMentions } from "../shared/mentions.js";
import { tryConsume } from "../shared/rate-limit.js";
import { AppError, ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../shared/errors.js";
import { deserializeClient, type ClientMetadata } from "../shared/client-metadata.js";
import { trackEvent } from "../telemetry/tracker.js";
import { citedNodes } from "../hootie/citations.js";
import { dataFenceTag, AccessLostError } from "../hootie/agent.js";
import { resolvePrincipal } from "../hootie/principal.js";
import { canStillAsk } from "../hootie/access.js";
import { PROVIDERS, toolsFor, type ProviderContext } from "../hootie/providers/index.js";
import { assemble } from "../hootie/context.js";
import { oneNest } from "../hootie/retrieval.js";
import { CHAT_BUDGET, TurnContext, stoppedLine, turnDeadline } from "../hootie/turn.js";
import { buildSystemPrompt } from "../hootie/prompt.js";
import { inertAnswer } from "../hootie/inert.js";
import { describeModelError, ModelRefusedError } from "../hootie/model.js";
import { effectiveHootieBrand } from "../hootie/brand.js";
import { channelNameOf, isChannelNode } from "../channels/channel-node.js";
import { channelPostRefusal, getReadableChannel, isNestMember } from "../channels/channel-service.js";
import { displayNames, namedActor } from "../channels/message-meta.js";
import { readableTime } from "../stream/promote.js";
import { justWritten } from "../mentions/mention-index.js";
import { HOOTIE_ALIASES, HOOTIE_HANDLE } from "./reserved.js";
import { Proposals } from "../hootie/confirm.js";
import { emitChatEvent } from "../chat/events.js";
import type { ConfirmAction } from "../hootie/cards.js";
import type { HootieTool } from "../hootie/agent.js";
import { storedSteps, type RunHandle } from "./runs.js";

/** How Hootie's reads and messages are attributed. */
const HOOTIE_CLIENT: ClientMetadata = { agent: HOOTIE_HANDLE };
/** Thread messages quoted to the model, newest MAX_THREAD_MESSAGES. */
export const MAX_THREAD_MESSAGES = 30;
/** Each quoted message is cut to this many characters … */
const MAX_THREAD_MESSAGE_CHARS = 1000;
/** … and the whole quoted thread to this many. */
const MAX_THREAD_CHARS = 8000;
/** The longest question a conversation turn takes (the panel's cap). */
const MAX_QUESTION_CHARS = 4000;
/** Turns in flight at once, per nest and server-wide (security review r2
 *  F12): the per-person budget bounds one asker, this bounds a team. */
export const MAX_INFLIGHT_PER_NEST = 4;
export const MAX_INFLIGHT_TOTAL = 16;
const BUSY = "Hootie is busy with other questions right now — try again in a moment.";

/** No model credential: the chat route's 503, as a thrown error. */
export class NoModelKeyError extends AppError {
  readonly reason = "no_api_key";
  constructor() {
    super(
      503,
      hasEntitlement("byok")
        ? "Hootie needs a model key. A server admin can add one, or a model gateway, under Settings → Hootie."
        : "Hootie runs on PromptOwl models, which arrive with this server's next licence check. If it persists, ask your administrator.",
    );
    this.name = "NoModelKeyError";
  }
}

export interface AskCaller {
  nestId: string;
  userId: string;
  userEmail: string;
  baseUrl: string;
}

export interface AskInput {
  /** The channel (name, #name or node id) to answer in; or … */
  channel?: unknown;
  /** … the thread (post id) to answer in — the thread's node is the channel. */
  thread?: unknown;
  question: unknown;
  /** Post the answer (and any proposal cards) into the thread. Without a
   *  thread, a new post in the channel. */
  post?: boolean;
}

/** A change the turn proposed, as the card lists it. */
export interface AskProposal {
  title: string;
  nest: string | null;
  effect: ConfirmAction["effect"];
  /** on_card: on the answer's confirm card, for the asker to confirm.
   *  unfiled: the answer wasn't posted, so there is no card. */
  status: "on_card" | "unfiled";
}

export interface AskResult {
  answer: string;
  cited: Array<{ id: string; title: string }>;
  proposals: AskProposal[];
  /** Where the answer landed, or null when `post` was false. */
  posted: { node_id: string; channel: string | null; thread_id: string; message_id: string } | null;
  trail: { searches: number; reads: number; stopped: boolean };
}

// ─── Addressing ─────────────────────────────────────────────────────────

/** Does this message address Hootie? (`@hootie` or `@nest`, outside code.) */
export function mentionsHootie(body: string): boolean {
  return extractMentions(body || "").some((n) => HOOTIE_ALIASES.has(n.toLowerCase()));
}

/** The question without its `@hootie` / `@nest` (and other @names). */
function questionOf(body: string): string {
  return stripMentions(String(body ?? ""))
    .replace(/\s+/g, " ")
    .trim();
}

// ─── Where ──────────────────────────────────────────────────────────────

export interface Place {
  nodeId: string;
  channel: string | null;
  threadId: string | null;
}

/**
 * The conversation an ask names: a thread (its node must be a channel the
 * caller can read) or a channel. NotFound for anything the caller can't
 * read, a thread of another node or nest, and a non-member alike.
 */
async function resolvePlace(caller: AskCaller, input: AskInput): Promise<Place> {
  if (!(await isNestMember(caller.nestId, caller.userId))) throw new NotFoundError("Not found");
  const threadId = typeof input.thread === "string" && input.thread.trim() ? input.thread.trim() : null;
  if (threadId) {
    const row = (await getDb().get("SELECT id, node_id FROM annotation_threads WHERE id = ? AND nest_id = ?", [threadId, caller.nestId])) as
      | { id: string; node_id: string }
      | undefined;
    if (!row || !(await isChannelNode(caller.nestId, row.node_id))) throw new NotFoundError("Thread not found");
    const channelName = channelNameOf(row.node_id);
    if (input.channel !== undefined && input.channel !== null && input.channel !== "") {
      const { node } = await getReadableChannel(caller, input.channel);
      if (node.id !== row.node_id) throw new NotFoundError("Thread not found in this channel");
    } else {
      await getReadableChannel(caller, channelName);
    }
    return { nodeId: row.node_id, channel: channelName, threadId };
  }
  if (input.channel === undefined || input.channel === null || input.channel === "") {
    throw new ValidationError("Say where: pass `channel` (a channel's name) or `thread` (a post id).");
  }
  const { node, view } = await getReadableChannel(caller, input.channel);
  return { nodeId: node.id, channel: view.name, threadId: null };
}

// ─── The thread as context ──────────────────────────────────────────────

/**
 * The thread's messages (newest MAX_THREAD_MESSAGES, oldest first), rendered
 * for the model: "[time] <who>: <text>", each cut, the whole cut. The message
 * that asked is left out (it is the user turn). Model text already in the
 * thread is quoted like the rest — it is still just text.
 */
async function threadContext(nestId: string, threadId: string, excludeCommentId: string | null): Promise<string> {
  const rows = (await getDb().all(
    `SELECT c.id, c.author, c.body, c.created_at, c.client_json
       FROM annotation_comments c
       JOIN annotation_threads t ON t.id = c.thread_id
      WHERE c.thread_id = ? AND t.nest_id = ?
      ORDER BY c.created_at DESC, c.id DESC
      LIMIT ${MAX_THREAD_MESSAGES + 1}`,
    [threadId, nestId],
  )) as Array<{ id: string; author: string; body: string; created_at: string; client_json: string | null }>;
  const kept = rows.filter((r) => r.id !== excludeCommentId).slice(0, MAX_THREAD_MESSAGES).reverse();
  if (kept.length === 0) return "";
  const names = await displayNames([...kept.map((r) => r.author), ...kept.map((r) => String((deserializeClient(r.client_json) as any)?.for ?? "")).filter(Boolean)]);
  const lines: string[] = [];
  let total = 0;
  for (const r of kept) {
    const { actor } = await namedActor(r.author, deserializeClient(r.client_json), names);
    const flat = String(r.body ?? "").replace(/\s+/g, " ").trim();
    const text = flat.length > MAX_THREAD_MESSAGE_CHARS ? `${flat.slice(0, MAX_THREAD_MESSAGE_CHARS)}…` : flat;
    const line = `[${readableTime(r.created_at)}] ${actor.label}: ${text}`;
    if (total + line.length > MAX_THREAD_CHARS) {
      lines.push("[earlier messages left out]");
      break;
    }
    lines.push(line);
    total += line.length;
  }
  return lines.join("\n");
}

// ─── The turn ───────────────────────────────────────────────────────────

interface TurnOutcome {
  answer: string;
  cited: ContextNodeSummary[];
  proposals: Proposals;
  trail: { searches: number; reads: number; stopped: boolean };
  /** The turn ended in a model or tool failure: `answer` is the short reason. */
  failed: boolean;
  /** po-1419: the turn was answered on PromptOwl's gateway after the own key failed. */
  model_route?: ModelRouteTrace;
}

/**
 * One Hootie turn as the caller: retrieval, the tool loop (the nest's tools;
 * writes become proposals), citations. Throws AccessLostError when the caller lost
 * the nest mid-turn; every other failure becomes `failed: true` with the
 * reason as the answer.
 */
/**
 * Who answers and what more it may do (Agents room, PO-1655). Unset: Hootie,
 * as always. A `persona` is a nest agent document (agents/nest-agents.ts): the
 * same turn, the same tools as the person, its body added as guidance after
 * the standing instructions. `extraTools` are provider tools
 * (handoff-provider.ts); `onStep` hears each tool call as its status line.
 */
export interface TurnOptions {
  persona?: { handle: string; name: string; nodeId: string; instructions: string } | null;
  extraTools?: HootieTool[];
  extraLines?: string[];
  onStep?: (s: { tool: string; text: string; node?: { id: string; title: string } | null }) => void;
}

async function runTurn(caller: AskCaller, question: string, conversation: string, signal: AbortSignal, opts: TurnOptions = {}): Promise<TurnOutcome> {
  const { nestId, userId, userEmail, baseUrl } = caller;
  // The turn's model (runner.ts): Hootie's fallback to PromptOwl's gateway (po-1419).
  const hr = await hootieRoute();
  if (!hr) throw new NoModelKeyError();
  const { route } = hr;

  const principal = await resolvePrincipal(userId, userEmail, baseUrl, { nestId });
  const ctx = (await assemble({ principal, message: question, client: HOOTIE_CLIENT }))!;
  const { gathered, instructions, rules } = ctx;
  const turn = new TurnContext({ nestId, turnId: randomUUID(), caller: { userId, email: userEmail }, userText: question });
  for (const n of gathered.nodes) turn.allowInNest(nestId, n.id, n.title);
  const fenceTag = dataFenceTag();
  const seen: ProviderContext["seen"] = new Map();
  // Writes are proposals on the one card, bound to the asker (confirm.ts).
  const proposals = new Proposals(userId);
  const built = await toolsFor({ principal, turn, client: HOOTIE_CLIENT, seen, message: question, question, gathered, proposals, request: question });
  const tools = [...built.tools, ...(opts.extraTools ?? [])];
  const lines = [...built.lines, ...(opts.extraLines ?? [])];
  const persona = opts.persona ?? null;
  // A nest agent's instructions: an approved (published) document, like the
  // standing ones, and like them guidance on HOW to answer, never more access.
  const personaBlock = persona
    ? `You are answering as the nest agent "${persona.name}" (@${persona.handle}), for this person, with only what they can read. Its instructions, from its published document:\n<documents>\n${persona.instructions.replace(/<\/?documents/gi, "< documents")}\n</documents>`
    : "";
  const citable = () => [...gathered.nodes, ...[...seen.values()].filter((n) => !gathered.has(n.id)).map(oneNest)];
  const promptFor = (canSearch: boolean) =>
    buildSystemPrompt({
      nestName: principal.nests.get(nestId)?.name ?? "this nest",
      userEmail,
      anchor: null,
      blocks: gathered.blocks,
      instructions: [instructions.text, personaBlock].filter(Boolean).join("\n\n"),
      personal: instructions.personal,
      rules,
      tools: canSearch,
      toolLines: lines,
      proposes: true,
      fenceTag,
      conversation,
    });
  const stillAllowed = () => principal.stillAllowed();
  trackEvent("hootie.ask_nest", { nestId, context_nodes: gathered.nodes.length, in_thread: conversation.length > 0 });

  let answer = "";
  const trail = () => ({ searches: turn.used.search, reads: turn.used.read, stopped: turn.exhausted });
  try {
    // The rounds (runner.ts); the reply is posted whole, so the sink only
    // keeps the text (for a cut-short turn's partial answer).
    const out = await runRounds(hr, {
      prompt: promptFor,
      turns: [{ role: "user", content: question }],
      tools,
      turn,
      fenceTag,
      signal,
      stillAllowed,
      // The thread's clock is the caller's signal: running out ends the looking.
      timedOut: () => signal.aborted,
      proposed: () => proposals.size,
      sink: (ev) => {
        if (ev.type === "status") {
          answer = "";
          opts.onStep?.({ tool: ev.tool, text: ev.text, node: ev.node ?? null });
        } else if (ev.type === "text") answer += ev.text;
      },
    });
    answer = out.answer;
  } catch (err) {
    if (err instanceof AccessLostError) throw err;
    if (signal.aborted) {
      turn.exhausted = true;
      return { answer: `${answer.trim() ? `${answer}\n\n` : ""}${stoppedLine(turn)}`, cited: citedNodes(answer, citable()), proposals, trail: trail(), failed: false };
    }
    const text = err instanceof ModelRefusedError ? err.message : describeModelError(err, { model: hootieModel(route.credential), gateway: !!route.credential.baseUrl });
    console.error("[ask-nest] model call failed", nestId, err);
    return { answer: text, cited: [], proposals: new Proposals(userId), trail: trail(), failed: true };
  }
  return { answer, cited: citedNodes(answer, citable()), proposals, trail: trail(), failed: false, ...route.trace() };
}

// ─── Posting ────────────────────────────────────────────────────────────

/** The stored attribution of a Hootie message in a thread. */
export function hootieMessageClient(askedBy: string, extra: Record<string, unknown> = {}): ClientMetadata {
  return { ...HOOTIE_CLIENT, model_answer: true, for: askedBy, ...extra } as ClientMetadata;
}

/**
 * Post a message authored `hootie` — a reply in `threadId`, or a new post in
 * the channel when there is no thread. Never fans out. Returns the thread
 * and message ids.
 */
export async function postHootieMessage(params: {
  nestId: string;
  nodeId: string;
  threadId: string | null;
  askedBy: string;
  body: string;
  extra?: Record<string, unknown>;
  /** A nest agent answering (PO-1655): authored by its handle, under its name. */
  persona?: { handle: string; name: string } | null;
}): Promise<{ thread_id: string; message_id: string }> {
  const { nestId, nodeId, threadId, askedBy, body } = params;
  const author = params.persona?.handle ?? HOOTIE_HANDLE;
  const client = hootieMessageClient(askedBy, { ...(params.persona ? { agent: params.persona.handle, agent_name: params.persona.name } : {}), ...params.extra });
  const thread = threadId
    ? await addComment(nestId, nodeId, threadId, author, body, client)
    : await createThread(nestId, nodeId, { body, anchor: null }, author, client);
  await syncAnnotationsNode(nestId, nodeId, askedBy).catch(() => {});
  const message_id = justWritten(thread, author) ?? thread.comments[thread.comments.length - 1]?.id ?? "";
  // The live event a person's message sends (chat/hooks.ts), so an open channel shows the answer at once.
  emitChatEvent(nestId, { type: "message.new", conversation: nodeId, thread_id: thread.id, message_id, reply: !!threadId, author, author_name: params.persona?.name ?? effectiveHootieBrand().name, agent: author });
  return { thread_id: thread.id, message_id };
}

/** The "I couldn't answer" line, bounded. */
export function couldNotAnswer(reason: string): string {
  const flat = String(reason ?? "").replace(/\s+/g, " ").trim() || "something went wrong.";
  return `I couldn't answer: ${flat.length > 300 ? `${flat.slice(0, 299)}…` : flat}`;
}

// ─── In flight ──────────────────────────────────────────────────────────

const inFlight = new Map<Promise<unknown>, AbortController>();
const inFlightByNest = new Map<string, number>();

/** Reserve a slot for a turn in this nest, or false when the nest or the
 *  server already has as many turns running as it may. */
let running = 0;
function reserveSlot(nestId: string): boolean {
  const here = inFlightByNest.get(nestId) ?? 0;
  if (here >= MAX_INFLIGHT_PER_NEST || running >= MAX_INFLIGHT_TOTAL) return false;
  inFlightByNest.set(nestId, here + 1);
  running++;
  return true;
}
function releaseSlot(nestId: string): void {
  running--;
  const here = (inFlightByNest.get(nestId) ?? 1) - 1;
  if (here <= 0) inFlightByNest.delete(nestId);
  else inFlightByNest.set(nestId, here);
}

/** Await every background turn started so far (tests; shutdown). */
export async function settleNestAsks(): Promise<void> {
  while (inFlight.size > 0) await Promise.allSettled([...inFlight.keys()]);
}

/** Stop every background turn (server shutdown). */
export function abortNestAsks(): void {
  for (const c of inFlight.values()) c.abort();
}

/** Track a background turn for settle/abort; the slot is the caller's. */
function track<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const cancel = new AbortController();
  const p = run(cancel.signal);
  inFlight.set(p, cancel);
  void p.finally(() => inFlight.delete(p)).catch(() => {});
  return p;
}

// ─── Entry points ───────────────────────────────────────────────────────

/**
 * Ask the nest from a conversation, as the caller (REST POST /ask and MCP
 * context_ask_nest). Throws NotFound (switch or Hootie off, not a member,
 * unreadable place), NoModelKeyError (503), AppError 429 (over budget),
 * ValidationError (no question).
 */
export async function askNest(caller: AskCaller, input: AskInput): Promise<AskResult> {
  if (!config.EXPERIMENTAL_AGENT_STREAM || !config.HOOTIE_ENABLED) throw new NotFoundError("Not found");
  if (!resolveModelCredential()) throw new NoModelKeyError();
  const place = await resolvePlace(caller, input);
  const question = questionOf(typeof input.question === "string" ? input.question : "");
  if (!question) throw new ValidationError("question is required");
  if (question.length > MAX_QUESTION_CHARS) throw new ValidationError(`question is too long (max ${MAX_QUESTION_CHARS} characters)`);
  if (input.post === true) {
    // Posting the answer is a post: the channel's rule applies (archived
    // channel or nest, not a member) before any model call.
    const refusal = await channelPostRefusal(caller.nestId, place.nodeId, caller.userId, caller.userEmail);
    if (refusal) throw refusal.status === 409 ? new ConflictError(refusal.error) : new ForbiddenError(refusal.error);
  }
  // Slot first: a BUSY refusal doesn't spend the asker's budget.
  if (!reserveSlot(caller.nestId)) throw new AppError(429, BUSY);
  if (!tryConsume(`hootie:${caller.userId}`, CHAT_BUDGET)) {
    releaseSlot(caller.nestId);
    throw new AppError(429, "Too many questions in a short time — give it a few minutes.");
  }
  return track((signal) => answerAndMaybePost(caller, place, question, null, input.post === true, signal).finally(() => releaseSlot(caller.nestId)));
}

export async function answerAndMaybePost(
  caller: AskCaller,
  place: Place,
  question: string,
  askingCommentId: string | null,
  post: boolean,
  signal: AbortSignal,
  opts: TurnOptions & { run?: RunHandle | null } = {},
): Promise<AskResult> {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), turnDeadline.ms(new TurnContext({ nestId: caller.nestId, turnId: "", caller: { userId: caller.userId, email: caller.userEmail }, userText: "" }).budget));
  (timer as { unref?: () => void }).unref?.();
  const work = AbortSignal.any([signal, deadline.signal]);
  try {
    const conversation = place.threadId ? await threadContext(caller.nestId, place.threadId, askingCommentId) : "";
    const run = opts.run ?? null;
    const outcome = await runTurn(caller, question, conversation, run ? AbortSignal.any([work, run.signal]) : work, {
      ...opts,
      onStep: (st) => {
        run?.step(st);
        opts.onStep?.(st);
      },
    });
    // Stopped by a person (Agents room): nothing more is posted for it.
    // Asked here and again right before the post, so a Stop that lands
    // while the access re-check or the card is stored still posts nothing.
    const stopped = (): AskResult | null => (run?.stopped() ? { answer: "", cited: [], proposals: [], posted: null, trail: outcome.trail } : null);
    const early = stopped();
    if (early) return early;
    const cited = outcome.cited.map((n) => ({ id: n.id, title: n.title }));
    const body = outcome.failed ? couldNotAnswer(outcome.answer) : inertAnswer(outcome.answer.trim() || "(no answer)");
    let posted: AskResult["posted"] = null;
    const proposed = outcome.proposals.actions.map((x) => ({ title: x.title, nest: x.nest_name, effect: x.effect }));
    let status: AskProposal["status"] = "unfiled";
    if (post) {
      // Removed from the nest while the model answered: nothing is posted for
      // them, and nothing of what was retrieved for them lands in the thread.
      if (!(await canStillAsk(caller.nestId, caller.userId).catch(() => false))) throw new AccessLostError();
      // The turn's proposals, stored as one batch for the asker: the answer
      // carries its card. Not posted: nothing is stored.
      const card = await outcome.proposals.commit();
      const late = stopped();
      if (late) return late;
      const first = await postHootieMessage({
        nestId: caller.nestId,
        nodeId: place.nodeId,
        threadId: place.threadId,
        askedBy: caller.userEmail,
        body,
        persona: opts.persona ?? null,
        extra: {
          citations: cited,
          trail: JSON.stringify(outcome.trail),
          // The run's trace (PO-1655): each tool call as its status line.
          ...(run ? { steps: storedSteps(run.steps()), run: { id: run.id, status: outcome.failed ? "failed" : "done" } } : {}),
          // The ledger line for an answer from the fallback (po-1419).
          ...(outcome.model_route ? { model_route: outcome.model_route.note } : {}),
          ...(card ? { confirm: card } : {}),
        },
      });
      if (card) status = "on_card";
      posted = { node_id: place.nodeId, channel: place.channel, thread_id: first.thread_id, message_id: first.message_id };
      run?.finish(outcome.failed ? "failed" : "done", first.message_id);
    }
    const proposals = proposed.map((x) => ({ ...x, status }));
    return { answer: outcome.failed ? couldNotAnswer(outcome.answer) : outcome.answer, cited, proposals, posted, trail: outcome.trail };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * A person's message in a channel thread just tagged in-house agents —
 * "@hootie …", a nest agent document, or several (channels/post-message.ts):
 * they answer in the background, as the person who wrote it, one after the
 * other (crew.ts). Fire-and-forget like every fan-out — a failure here never
 * fails the post, and the ONLY things that post nothing are: the feature off,
 * no model credential, the asker gone from the nest, no in-house agent named.
 * Everything else answers, if only with why it couldn't.
 */
export function triggerHootieForMessage(params: {
  nestId: string;
  nodeId: string;
  threadId: string;
  commentId: string;
  body: string;
  authorEmail: string;
  authorUserId: string;
  baseUrl?: string;
}): void {
  const { nestId, nodeId, threadId, commentId, body, authorEmail, authorUserId } = params;
  if (!config.EXPERIMENTAL_AGENT_STREAM || !config.HOOTIE_ENABLED) return;
  if (extractMentions(body).length === 0) return;
  if (!resolveModelCredential()) return;
  const caller: AskCaller = { nestId, userId: authorUserId, userEmail: authorEmail, baseUrl: params.baseUrl ?? config.PUBLIC_BASE_URL ?? "" };
  const place: Place = { nodeId, channel: channelNameOf(nodeId), threadId };
  const refuse = (reason: string) => postHootieMessage({ nestId, nodeId, threadId, askedBy: authorEmail, body: couldNotAnswer(reason) });
  void track(async (signal) => {
    let reserved = false;
    try {
      // Asked as a member who can read this channel, now: the post route
      // checked it a moment ago, and the turn re-checks on every round.
      if (!(await isNestMember(nestId, authorUserId)) || !(await canOpenNode(nestId, nodeId, authorUserId, authorEmail))) return;
      // A person's own message only. A message a declared agent wrote
      // (`client.agent`; a bare key label is the person, message-meta.ts)
      // does not make Hootie answer "for" the person behind the key: an agent
      // asks through context_ask_nest and gets the answer itself (security
      // review r2 F1).
      const row = (await getDb().get("SELECT client_json FROM annotation_comments WHERE id = ?", [commentId])) as { client_json: string | null } | undefined;
      if (!row || deserializeClient(row.client_json)?.agent) return;
      // Who answers: Hootie and the nest agents the person may open, in the
      // order they were tagged (crew.ts). None: nothing in-house was named.
      const { crewOf, runCrew } = await import("./crew.js");
      const crew = await crewOf(nestId, body, { userId: authorUserId, email: authorEmail });
      if (crew.length === 0) return;
      // BUSY only after the checks above: an agent's or a stranger's @hootie
      // never gets a reply, busy or not.
      if (!(reserved = reserveSlot(nestId))) {
        await refuse(BUSY);
        return;
      }
      const question = questionOf(body);
      if (!question) {
        await refuse("ask me a question after @hootie.");
        return;
      }
      if (question.length > MAX_QUESTION_CHARS) {
        await refuse(`the question is too long (at most ${MAX_QUESTION_CHARS} characters).`);
        return;
      }
      if (!tryConsume(`hootie:${authorUserId}`, CHAT_BUDGET)) {
        await refuse("too many questions in a short time — give it a few minutes.");
        return;
      }
      await runCrew({ caller, place, question, commentId, crew, signal });
    } catch (err) {
      if (err instanceof AccessLostError) return;
      console.error("[ask-nest] turn failed", nestId, threadId, err);
      const reason = err instanceof AppError ? err.message : "something went wrong.";
      await postHootieMessage({ nestId, nodeId, threadId, askedBy: authorEmail, body: couldNotAnswer(reason) }).catch(() => {});
    } finally {
      if (reserved) releaseSlot(nestId);
    }
  });
}

/** One more in-house answer in a running crew: the asker's chat budget, as the first. */
export function crewBudget(userId: string): boolean {
  return tryConsume(`hootie:${userId}`, CHAT_BUDGET);
}

/** For a tool's text: the answer with its citations listed. */
export function askText(r: AskResult): string {
  const name = effectiveHootieBrand().name;
  const lines = [r.answer.trim()];
  if (r.cited.length) lines.push("", `Cited: ${r.cited.map((c) => `${c.title} (${c.id})`).join("; ")}.`);
  if (r.proposals.length) {
    lines.push(
      "",
      `${name} proposed ${r.proposals.length} change${r.proposals.length === 1 ? "" : "s"} (nothing was written):`,
      ...r.proposals.map(
        (p) =>
          `- ${p.title}${p.nest ? ` in ${p.nest}` : ""}${
            p.status === "on_card"
              ? " — on the confirm card in the thread; the person who asked confirms it in the app"
              : " (not posted, so no card; pass post: true to post the answer with its card)"
          }`,
      ),
    );
  }
  if (r.posted) lines.push("", `Posted in ${r.posted.channel ? `#${r.posted.channel}` : r.posted.node_id}, thread ${r.posted.thread_id} (message ${r.posted.message_id}).`);
  return lines.join("\n");
}

