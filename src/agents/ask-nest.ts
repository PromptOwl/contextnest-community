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
import { teamCredential } from "../shared/team-credential.js";
import { config } from "../config.js";
import { getDb } from "../db/client.js";
import { resolveModelCredential } from "../shared/model-credential.js";
import type { ModelRouteTrace } from "../shared/model-route.js";
import { failureText, hootieRoute, runTurn as runRounds, NoModelKeyError } from "../hootie/runner.js";
import { OutOfCreditsError } from "../shared/out-of-credits.js";
import type { ContextNodeSummary } from "../nodes/context-service.js";
import { canOpenNode } from "../governance/mention-notify.js";
import { addComment, createThread, syncAnnotationsNode } from "../annotations/service.js";
import { extractMentions, stripMentions } from "../shared/mentions.js";
import { tryConsume } from "../shared/rate-limit.js";
import { AppError, ConflictError, ForbiddenError, NotFoundError, ValidationError } from "../shared/errors.js";
import { deserializeClient, type ClientMetadata } from "../shared/client-metadata.js";
import { trackEvent } from "../telemetry/tracker.js";
import { citedNodes } from "../hootie/citations.js";
import { AccessLostError } from "../hootie/agent.js";
import { canStillAsk } from "../hootie/access.js";
import { prepareTurn } from "../hootie/prepare.js";
import { HOOTIE_CLIENT } from "../hootie/context.js";
import type { HelperAgent } from "../hootie/helper-agent.js";
import type { Crew } from "./handoff-provider.js";
import { CHAT_BUDGET, DEFAULT_EFFORT, EFFORT_PRESETS, stoppedLine, turnDeadline } from "../hootie/turn.js";
import { inertAnswer } from "../hootie/inert.js";
import { effectiveHootieBrand } from "../hootie/brand.js";
import { channelNameOf, isChannelNode } from "../channels/channel-node.js";
import { channelPostRefusal, getReadableChannel, isNestMember } from "../channels/channel-service.js";
import { displayNames, namedActor } from "../channels/message-meta.js";
import { readableTime } from "../stream/promote.js";
import { justWritten } from "../mentions/mention-index.js";
import { HOOTIE_ALIASES, HOOTIE_HANDLE } from "./reserved.js";
import { hootieAnswersInChannels } from "./hootie-in-channels.js";
import { shapedCard } from "../hootie/shaped.js";
import type { ShapedCard } from "../hootie/cards.js";
import { Proposals } from "../hootie/confirm.js";
import { emitChatEvent } from "../chat/events.js";
import type { ConfirmAction } from "../hootie/cards.js";
import { storedSteps, type RunHandle } from "./runs.js";
import { ThreadAnswer, markAnswered, wasAnswered } from "./thread-answer.js";
import { countedUserOf, dropAsk, finishAsk, reserveAsk } from "./ask-caps.js";
import { docLink } from "../governance/title-resolver.js";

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
/** The burst refusal an emailed question gets (PRD §5.4). */
export const EMAIL_BURST = "You've asked a lot of questions in a short time. Try again in a few minutes.";
const BUSY = "Hootie is busy with other questions right now — try again in a moment.";

export interface AskCaller {
  nestId: string;
  userId: string;
  userEmail: string;
  baseUrl: string;
  /** The credential may contribute (MCP ctx.contributorCredential); unset = a signed-in person. */
  contributor?: boolean;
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
  /** Placeless only: earlier questions and answers the asker had with the
   *  nest (an email thread, PRD §5.3.8), fenced as quoted text. */
  conversation?: string;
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
  /** What shaped the answer (PO-1657). */
  shaped?: ShapedCard;
  /** PromptOwl's gateway is out of the owner's credits (PO-1865): `answer` is the neutral line. */
  out_of_credits?: true | "team";
  /** Asked without a place: nothing could be written (askText says so). */
  read_only?: boolean;
  /** The turn failed: `answer` is the "I couldn't answer" line. */
  failed?: boolean;
}

// ─── Addressing ─────────────────────────────────────────────────────────

/**
 * The nest agent, when this message asks it a question by one of its handles
 * (its name now or an old one): it answers like Hootie, as itself. A
 * "@<agent> remember this" is the listener's ask (memory/watcher.ts), not a
 * question; a stopped agent answers nothing, and neither does one a member
 * turned off in this channel (its off notice says it is not reading here).
 */
async function nestAgentAsked(nestId: string, channel: string | null, body: string): Promise<Speaker | null> {
  const { getNestAgent, nestAgentHandles } = await import("../channels/nest-agent.js");
  const agent = await getNestAgent(nestId).catch(() => null);
  if (!agent?.enabled) return null;
  if (agent.config.channels?.some((c) => c.channel === channel && !c.enabled)) return null;
  const h = nestAgentHandles(agent);
  const handles = new Set([h.handle, ...h.previous]);
  if (!extractMentions(body).some((n) => handles.has(n.toLowerCase()))) return null;
  const { askIn } = await import("../memory/watcher.js");
  if (askIn(body, agent.persona.name, [...handles])) return null;
  return { email: agent.persona.email, name: agent.persona.name };
}

/** Will a message posted in this channel start a nest-agent answer? (The post's `wake: "sent"`.) */
export async function nestAgentWillAnswer(nestId: string, channel: string | null, body: string): Promise<boolean> {
  return hootieAnswersInChannels() && !mentionsHootie(body) && !!(await nestAgentAsked(nestId, channel, body));
}

/** Does this message address Hootie? (`@hootie` or `@nest`, outside code.) */
export function mentionsHootie(body: string): boolean {
  return extractMentions(body || "").some((n) => HOOTIE_ALIASES.has(n.toLowerCase()));
}

/** Will Hootie answer this channel message? It addresses Hootie, and it is not
 *  "@nest remember this" / "@hootie remember": that is the listener's ask
 *  (memory/watcher.ts), not a question (rollup 8, #684 with #721). */
export async function hootieWillAnswer(body: string): Promise<boolean> {
  if (!mentionsHootie(body)) return false;
  const { askIn } = await import("../memory/watcher.js");
  return !askIn(body, "");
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
  /** Who answers there: Hootie (unset), or the nest agent when the message
   *  @mentioned it (PO-1550 follow-up) — the same turn, posted as the agent. */
  speaker?: Speaker;
}

/** The nest agent answering in a thread: its persona login and name. */
export interface Speaker {
  email: string;
  name: string;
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
  /** The failure was PromptOwl's gateway out of credits (PO-1865). */
  outOfCredits?: true | "team";
  /** The channel's audience couldn't read enough: `answer` is the decline, posted as is. */
  declined?: boolean;
  /** po-1419: the turn was answered on PromptOwl's gateway after the own key failed. */
  model_route?: ModelRouteTrace;
  /** What shaped the answer (PO-1657), from the turn record. */
  shaped?: ShapedCard;
}

/**
 * May Hootie propose writes from this conversation? Not from a private
 * channel or a one-on-one that keeps its own nest (PO-1555 EX-12, PO-1556):
 * every write tool acts on this nest, and would carry the conversation's
 * words out of the nest its members agreed to. There it answers and says
 * what it would change; a person saves into the channel's nest themselves.
 */
export async function writesAllowedIn(nestId: string, nodeId: string): Promise<boolean> {
  const { chatNestForContainer } = await import("../chat/chat-nests.js");
  return !(await chatNestForContainer(nestId, nodeId).catch(() => null));
}

/**
 * Who answers and what more it may do (Agents room, PO-1655). Unset: Hootie,
 * as always. A `persona` is a nest agent (agents/nest-agents.ts): the same
 * turn, the same tools as the person, its instructions added as guidance
 * after the standing ones. `crew` gives a crew's lead its hand_off;
 * `onStep` hears each tool call as its status line.
 */
interface TurnOptions {
  persona?: (HelperAgent & { instructions: string }) | null;
  crew?: Crew;
  /** The channel the answer is posted in (audience.ts): set by answerAndMaybePost. */
  postsIn?: string | null;
  /** May the turn propose writes (writesAllowedIn)? Default yes. */
  writes?: boolean;
  onStep?: (s: { tool: string; text: string; node?: { id: string; title: string } | null }) => void;
  /** Each piece of the answer as the model writes it (the thread's live reply, PO-1661). */
  onText?: (text: string) => void;
}

/**
 * One Hootie turn as the caller: retrieval, the tool loop (the nest's tools;
 * writes become proposals), citations. Throws AccessLostError when the caller lost
 * the nest mid-turn; every other failure becomes `failed: true` with the
 * reason as the answer.
 */
async function runTurn(caller: AskCaller, question: string, conversation: string, signal: AbortSignal, opts: TurnOptions = {}): Promise<TurnOutcome> {
  const { nestId, userId, userEmail, baseUrl } = caller;
  // The turn's model (runner.ts): Hootie's fallback to PromptOwl's gateway (po-1419).
  const hr = await hootieRoute(userId);
  if (!hr) throw new NoModelKeyError();
  const { route } = hr;
  // Writes are proposals on the one card, bound to the asker (confirm.ts).
  const t = (await prepareTurn({ userId, email: userEmail, baseUrl, nestId, message: question, route: hr, contributor: caller.contributor, proposes: opts.writes !== false, conversation, persona: opts.persona, crew: opts.crew, postsIn: opts.postsIn, shared: true }))!;
  const { turn, citable } = t;
  const proposals = t.proposals ?? new Proposals(userId);
  trackEvent("hootie.ask_nest", { nestId, context_nodes: t.assembled.gathered.nodes.length, in_thread: conversation.length > 0 });

  let answer = "";
  const trail = () => ({ searches: turn.used.search, reads: turn.used.read, stopped: turn.exhausted });
  try {
    // The rounds (runner.ts); the reply is posted whole, so the sink only
    // keeps the text (for a cut-short turn's partial answer).
    const out = await runRounds(hr, {
      prompt: t.prompt,
      turns: [{ role: "user", content: question }],
      tools: t.tools,
      turn,
      fenceTag: t.fenceTag,
      signal,
      stillAllowed: t.stillAllowed,
      // The thread's clock is the caller's signal: running out ends the looking.
      timedOut: () => signal.aborted,
      sink: (ev) => {
        if (ev.type === "status") {
          answer = "";
          opts.onStep?.({ tool: ev.tool, text: ev.text, node: ev.node ?? null });
        } else if (ev.type === "text") {
          answer += ev.text;
          opts.onText?.(ev.text);
        }
      },
    });
    answer = out.answer;
  } catch (err) {
    if (err instanceof AccessLostError) throw err;
    if (signal.aborted) {
      turn.exhausted = true;
      return { answer: `${answer.trim() ? `${answer}\n\n` : ""}${stoppedLine(turn)}`, cited: citedNodes(answer, citable()), proposals, trail: trail(), failed: false };
    }
    const text = failureText(err, route);
    if (err instanceof OutOfCreditsError) return { answer: text, cited: [], proposals: new Proposals(userId), trail: trail(), failed: true, outOfCredits: err.hostedTeam ? "team" : true };
    console.error("[ask-nest] model call failed", nestId, err);
    return { answer: text, cited: [], proposals: new Proposals(userId), trail: trail(), failed: true };
  }
  const cited = citedNodes(answer, citable());
  // Posted in a channel, and it needed what not everyone there can read: say so, and where to ask.
  const audience = t.principal.audience;
  if (audience?.declines(cited.length)) return { answer: audience.declineText(), cited: [], proposals, trail: trail(), failed: false, declined: true, ...route.trace() };
  const shaped = await shapedCard({ turn, cited, nestId, nestName: t.principal.nests.get(nestId)?.name ?? null });
  return { answer, cited, proposals, trail: trail(), failed: false, shaped, ...route.trace() };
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
  persona?: Pick<HelperAgent, "handle" | "title"> | null;
  /** The nest agent (PO-1550) answering instead of Hootie: authored by its
   *  persona, marked `nest_agent` (both server-only), still a model answer for the asker. */
  speaker?: Speaker;
}): Promise<{ thread_id: string; message_id: string }> {
  const { nestId, nodeId, threadId, askedBy, body, speaker } = params;
  const { author, client } = answerAuthor(askedBy, { speaker, persona: params.persona }, params.extra);
  const thread = threadId
    ? await addComment(nestId, nodeId, threadId, author, body, client)
    : await createThread(nestId, nodeId, { body, anchor: null }, author, client);
  await syncAnnotationsNode(nestId, nodeId, askedBy).catch(() => {});
  const messageId = justWritten(thread, author) ?? thread.comments[thread.comments.length - 1]?.id ?? "";
  // The live pointer an open chat screen pulls on (PO-1661): without it the
  // message waited for the screen's slow poll (about 60 s).
  emitChatEvent(nestId, {
    type: "message.new",
    conversation: nodeId,
    thread_id: thread.id,
    message_id: messageId,
    reply: !!threadId,
    author: author.toLowerCase(),
    author_name: answerAuthorName({ speaker, persona: params.persona }),
    agent: typeof (client as Record<string, unknown>).agent === "string" ? String((client as Record<string, unknown>).agent) : null,
  });
  return { thread_id: thread.id, message_id: messageId };
}

/** Who answers in a thread: Hootie, a nest agent document (persona, PO-1655),
 *  or the nest agent answering as itself (speaker, PO-1550). */
interface Answerer {
  speaker?: Speaker;
  persona?: Pick<HelperAgent, "handle" | "title"> | null;
}

/** Who an answer is authored as, and its stored attribution: Hootie; a nest
 *  agent document, by its handle under its name; or the nest agent as itself
 *  (marked `nest_agent`). All server-only keys. One place for the posted
 *  message and the streamed one (thread-answer.ts). */
function answerAuthor(askedBy: string, who: Answerer, extra: Record<string, unknown> = {}): { author: string; client: ClientMetadata } {
  if (who.speaker) return { author: who.speaker.email, client: { model_answer: true, for: askedBy, nest_agent: true, ...extra } as unknown as ClientMetadata };
  const author = who.persona?.handle ?? HOOTIE_HANDLE;
  return { author, client: hootieMessageClient(askedBy, { ...(who.persona ? { agent: author, agent_name: who.persona.title } : {}), ...extra }) };
}

function answerAuthorName(who: Answerer): string {
  return who.speaker?.name ?? who.persona?.title ?? effectiveHootieBrand().name;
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

/** Channels off: the text a place gets (the MCP tools' own switch text). */
export const CHANNELS_OFF = "Channels are an experimental feature that is not enabled on this server (EXPERIMENTAL_AGENT_STREAM).";
/** A post needs somewhere to go. */
export const POST_NEEDS_PLACE = "Say where to post: pass `channel` or `thread`.";

const given = (v: unknown) => v !== undefined && v !== null && v !== "";

/**
 * Ask the nest, as the caller (REST POST /ask and MCP context_ask_nest).
 *
 * With a place (`channel` or `thread`, team chat only): answered in that
 * conversation, optionally posted there. Without one (Email a nest §5.8): a
 * member asks the nest itself; read-only by construction (no write tools, so
 * no proposals), never posted, and counted in the durable daily caps
 * (ask-caps.ts) before a slot is reserved.
 *
 * Throws NotFound (Hootie off, not a member, unreadable place, channels off
 * for a place), NoModelKeyError (503), AppError 429 (a cap, busy, over
 * budget), ValidationError (no question, post without a place).
 */
export async function askNest(caller: AskCaller & { surface?: "mcp" | "rest" | "email" }, input: AskInput): Promise<AskResult> {
  if (!config.HOOTIE_ENABLED) throw new NotFoundError("Not found");
  const placed = given(input.thread) || given(input.channel);
  if (!placed && input.post === true) throw new ValidationError(POST_NEEDS_PLACE);
  if (placed && !config.EXPERIMENTAL_AGENT_STREAM) throw new NotFoundError(CHANNELS_OFF);
  let place: Place | null = null;
  if (placed) place = await resolvePlace(caller, input);
  else if (!(await isNestMember(caller.nestId, caller.userId))) throw new NotFoundError("Not found");
  const question = questionOf(typeof input.question === "string" ? input.question : "");
  if (!question) throw new ValidationError("question is required");
  if (question.length > MAX_QUESTION_CHARS) throw new ValidationError(`question is too long (max ${MAX_QUESTION_CHARS} characters)`);
  if (!resolveModelCredential() && !(await teamCredential({ userId: caller.userId }))) throw new NoModelKeyError();
  if (place && input.post === true) {
    // Posting the answer is a post: the channel's rule applies (archived
    // channel or nest, not a member) before any model call.
    const refusal = await channelPostRefusal(caller.nestId, place.nodeId, caller.userId, caller.userEmail);
    if (refusal) throw refusal.status === 409 ? new ConflictError(refusal.error) : new ForbiddenError(refusal.error);
  }
  // Placeless: the durable caps first (reserved atomically), then the slot (§5.8 order).
  let askId: string | null = null;
  if (!place) {
    const counted = await countedUserOf(caller.userId);
    const r = await reserveAsk({ surface: caller.surface ?? "rest", userId: caller.userId, countedUserId: counted, nestId: caller.nestId });
    if ("refusal" in r) throw new AppError(429, r.refusal);
    askId = r.id;
  }
  // Slot first: a BUSY refusal doesn't spend the asker's budget.
  const refuse = async (message: string) => {
    if (askId) await dropAsk(askId);
    throw new AppError(429, message);
  };
  if (!reserveSlot(caller.nestId)) return refuse(BUSY);
  if (!tryConsume(`hootie:${caller.userId}`, CHAT_BUDGET)) {
    releaseSlot(caller.nestId);
    return refuse(caller.surface === "email" ? EMAIL_BURST : "Too many questions in a short time — give it a few minutes.");
  }
  if (place) {
    const at = place;
    return creditsOrThrow(caller, await track((signal) => answerAndMaybePost(caller, at, question, null, input.post === true, signal).finally(() => releaseSlot(caller.nestId))));
  }
  const reserved = askId!;
  const result = await track(async (signal) => {
    let status = "failed";
    try {
      const r = await answerPlaceless(caller, question, signal, typeof input.conversation === "string" ? input.conversation : "");
      status = r.failed ? "failed" : "answered";
      return r;
    } finally {
      releaseSlot(caller.nestId);
      await finishAsk(reserved, status);
    }
  });
  return creditsOrThrow(caller, result);
}

/**
 * REST answers 402 and MCP OUT_OF_CREDITS, with the caller's own text (PO-1865).
 * An emailed question gets the neutral line as a failed answer instead.
 */
function creditsOrThrow(caller: { surface?: string }, result: AskResult): AskResult {
  if (result.out_of_credits && caller.surface !== "email") throw new OutOfCreditsError(undefined, result.out_of_credits === "team");
  return result;
}

/** A placeless turn: no conversation, nowhere to post, no write tools. */
async function answerPlaceless(caller: AskCaller, question: string, signal: AbortSignal, conversation = ""): Promise<AskResult> {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), turnDeadline.ms(EFFORT_PRESETS[DEFAULT_EFFORT]));
  (timer as { unref?: () => void }).unref?.();
  try {
    const outcome = await runTurn(caller, question, conversation, AbortSignal.any([signal, deadline.signal]), { writes: false, postsIn: null });
    return {
      answer: outcome.failed ? couldNotAnswer(outcome.answer) : outcome.answer,
      cited: outcome.cited.map((n) => ({ id: n.id, title: n.title })),
      proposals: [],
      posted: null,
      trail: outcome.trail,
      read_only: true,
      ...(outcome.failed ? { failed: true } : {}),
      ...(outcome.outOfCredits ? { out_of_credits: outcome.outOfCredits } : {}),
      ...(outcome.shaped ? { shaped: outcome.shaped } : {}),
    };
  } finally {
    clearTimeout(timer);
  }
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
  const timer = setTimeout(() => deadline.abort(), turnDeadline.ms(EFFORT_PRESETS[DEFAULT_EFFORT]));
  (timer as { unref?: () => void }).unref?.();
  const work = AbortSignal.any([signal, deadline.signal]);
  // Posting: the reply is in the thread at once, and the answer streams into
  // it (thread-answer.ts, PO-1661).
  let live: ThreadAnswer | null = null;
  try {
    // The thread as people wrote it, read BEFORE the working reply goes in:
    // the model is never handed Hootie's own "Looking in the nest…" (PO-1702).
    const conversation = place.threadId ? await threadContext(caller.nestId, place.threadId, askingCommentId) : "";
    if (post) {
      const who: Answerer = { speaker: place.speaker, persona: opts.persona };
      const { author, client } = answerAuthor(caller.userEmail, who);
      live = await ThreadAnswer.open({
        nestId: caller.nestId,
        nodeId: place.nodeId,
        threadId: place.threadId,
        author,
        client: client as Record<string, unknown>,
        askedBy: caller.userEmail,
        authorName: answerAuthorName(who),
      });
    }
    const stream = live;
    const run = opts.run ?? null;
    const outcome = await runTurn(caller, question, conversation, run ? AbortSignal.any([work, run.signal]) : work, {
      ...opts,
      // Posted in the channel: only what everyone there can read (PO-1757).
      postsIn: post ? place.nodeId : null,
      // Not from a private channel that keeps its own nest (PO-1555 EX-12).
      writes: await writesAllowedIn(caller.nestId, place.nodeId),
      onStep: (st) => {
        // A tool is about to run: the round's text so far was not the answer.
        stream?.status();
        run?.step(st);
        opts.onStep?.(st);
      },
      // The answer streams into the posted reply (PO-1661).
      onText: stream ? (text) => stream.text(text) : opts.onText,
    });
    // Stopped by a person (Agents room): nothing more is posted for it, and
    // the working reply is taken back out. Asked here and again right before
    // the answer settles, so a Stop that lands while the access re-check or
    // the card is stored still leaves nothing.
    const stopped = async (): Promise<AskResult | null> => {
      if (!run?.stopped()) return null;
      if (live) await live.remove().catch(() => {});
      live = null;
      return { answer: "", cited: [], proposals: [], posted: null, trail: outcome.trail };
    };
    const early = await stopped();
    if (early) return early;
    const cited = outcome.cited.map((n) => ({ id: n.id, title: n.title }));
    const body = outcome.failed ? couldNotAnswer(outcome.answer) : outcome.declined ? outcome.answer : inertAnswer(outcome.answer.trim() || "(no answer)");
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
      const late = await stopped();
      if (late) return late;
      const first = await live!.settle(body, {
        citations: cited,
        trail: JSON.stringify(outcome.trail),
        // What shaped the answer (PO-1657): the asker's turn record.
        // Stored on a message others read: never the asker's own layer.
        ...(outcome.shaped ? { shaped: { ...outcome.shaped, layers: outcome.shaped.layers.filter((l) => l.layer !== "person") } } : {}),
        // The run's trace (PO-1655): each tool call as its status line.
        ...(run ? { steps: storedSteps(run.steps()), run: { id: run.id, status: outcome.failed ? "failed" : "done" } } : {}),
        // The ledger line for an answer from the fallback (po-1419).
        ...(outcome.model_route ? { model_route: outcome.model_route.note } : {}),
        ...(card ? { confirm: card } : {}),
      });
      live = null;
      if (card) status = "on_card";
      posted = { node_id: place.nodeId, channel: place.channel, thread_id: first.thread_id, message_id: first.message_id };
      run?.finish(outcome.failed ? "failed" : "done", first.message_id);
    }
    const proposals = proposed.map((x) => ({ ...x, status }));
    return { answer: outcome.failed ? couldNotAnswer(outcome.answer) : outcome.answer, cited, proposals, posted, trail: outcome.trail, ...(outcome.shaped ? { shaped: outcome.shaped } : {}), ...(outcome.outOfCredits ? { out_of_credits: outcome.outOfCredits } : {}) };
  } catch (err) {
    // The working reply never stays "Looking in the nest…": removed when the
    // asker lost the nest (nothing retrieved for them stays), else it says why.
    if (live) {
      if (err instanceof AccessLostError) await live.remove().catch(() => {});
      else {
        const reason = err instanceof AppError ? err.message : "something went wrong.";
        await live.settle(couldNotAnswer(reason)).catch(() => {});
        markAnswered(err);
      }
    }
    throw err;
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
  if (!hootieAnswersInChannels()) return;
  if (extractMentions(body).length === 0) return;
  const caller: AskCaller = { nestId, userId: authorUserId, userEmail: authorEmail, baseUrl: params.baseUrl ?? config.PUBLIC_BASE_URL ?? "" };
  const place: Place = { nodeId, channel: channelNameOf(nodeId), threadId };
  const refuse = (reason: string) => postHootieMessage({ nestId, nodeId, threadId, askedBy: authorEmail, body: couldNotAnswer(reason), ...(place.speaker ? { speaker: place.speaker } : {}) });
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
      // "@hootie remember …" is the memory watcher's, not a question (hootieWillAnswer).
      const hootieAnswers = await hootieWillAnswer(body);
      const crew = (await crewOf(nestId, body, { userId: authorUserId, email: authorEmail })).filter((m) => m.kind !== "hootie" || hootieAnswers);
      if (crew.length === 0) {
        // Else the nest agent (PO-1550 follow-up), when the message asks it something by its handle.
        const speaker = await nestAgentAsked(nestId, place.channel, body);
        if (!speaker) return;
        place.speaker = speaker;
      }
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
      if (place.speaker) await answerAndMaybePost(caller, place, question, commentId, true, signal);
      else await runCrew({ caller, place, question, commentId, crew, signal });
    } catch (err) {
      if (err instanceof AccessLostError) return;
      console.error("[ask-nest] turn failed", nestId, threadId, err);
      if (wasAnswered(err)) return;
      const reason = err instanceof AppError ? err.message : "something went wrong.";
      await postHootieMessage({ nestId, nodeId, threadId, askedBy: authorEmail, body: couldNotAnswer(reason), ...(place.speaker ? { speaker: place.speaker } : {}) }).catch(() => {});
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
export function askText(r: AskResult, nest?: { nestId: string; baseUrl?: string }): string {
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
  if (r.read_only && nest) {
    const open = docLink(nest.nestId, undefined, nest.baseUrl);
    lines.push("", `Read-only: nothing in the nest was changed.${open ? ` To make changes, open the nest: ${open}` : ""}`);
  }
  return lines.join("\n");
}

