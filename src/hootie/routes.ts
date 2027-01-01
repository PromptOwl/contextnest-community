/**
 * Hootie in the nest — POST /nests/:nestId/chat.
 *
 * The assistant that lives inside the nest UI. It is /context plus a model
 * call: retrieval runs through `resolveContext` AS THE CALLER, so the answer
 * can only draw on what this person may read — the per-user gate hosted
 * Hootie can't apply (it retrieves with one shared key). The route streams
 * the answer as server-sent events so the panel renders it as it lands.
 *
 * Two retrievals feed one prompt: the open document (with its neighbours)
 * when the panel is on one, and whatever the question itself matches. Both
 * are the ordinary /context path — nothing here decides what's readable.
 *
 * "@name" in a message is how you pull a colleague in. The exchange is posted
 * as a comment on the anchor document (the open one, else the first the
 * answer cites) under the asker's name, and the comment-mention path notifies
 * them — inbox row, email, channel — exactly as a hand-written comment would.
 * Nothing is posted when nobody is named.
 *
 * The model can look further with the tools Home has (providers/index.ts),
 * scoped to this one nest: each the MCP operation an agent would call, run
 * as the caller and logged as Hootie's read, within the turn's budget and
 * allowlist (turn.ts).
 *
 * Only a signed-in person can ask: every API key — read-only, scoped,
 * system, agent — is refused with 403 before anything runs, so no agent can
 * drive Hootie to act with a person's name on it.
 *
 * Read-tier (see isReadQuery in app.ts): if you can read the nest you can
 * ask about it. The feature gate is HOOTIE_ENABLED; the credential comes from
 * resolveModelCredential (own key with the byok feature, else PromptOwl's
 * gateway). Off → 404 (the route doesn't exist); none → 503 with a reason.
 */
import { sessionGuard } from "../auth/sessions.js";
import { Hono, type Context } from "hono";
import { streamSSE } from "hono/streaming";
import type { AuthEnv } from "../auth/middleware.js";
import { isChannelNode } from "../channels/channel-service.js";
import { isCommentGuest } from "../annotations/public-comments.js";
import { config } from "../config.js";
import type { ModelRouteTrace } from "../shared/model-route.js";
import { citedNodes } from "./citations.js";
import type { GatheredNode } from "./retrieval.js";
import { prepareTurn } from "./prepare.js";
import { confirmRoute } from "./confirm-routes.js";
import { Proposals, propose, registerExecutor } from "./confirm.js";
import { previewFrom } from "./instructions.js";
import { shapedCard } from "./shaped.js";
import { isServerAdminUserId } from "../shared/access.js";

import { AccessLostError } from "./agent.js";
import { failureText, hootieRoute, NoModelKeyError, runTurn } from "./runner.js";
import { OutOfCreditsError, outOfCreditsBody } from "../shared/out-of-credits.js";
import { notASession } from "./session-only.js";
import { CHAT_BUDGET, stoppedLine, turnDeadline } from "./turn.js";
import { isNodeIdShaped } from "../shared/node-id.js";
import { nextSteps, parseRef, refNote } from "./next-steps.js";
import { inertAnswer } from "./inert.js";
import { resolveCallerEmail } from "../governance/access-guard.js";
import { createThread, syncAnnotationsNode } from "../annotations/service.js";
import { canOpenNode, notifyCommentMentions } from "../governance/mention-notify.js";
import { extractMentions } from "../shared/mentions.js";
import { requestBaseUrl } from "../shared/base-url.js";
import { tryConsume } from "../shared/rate-limit.js";
import { trackEvent } from "../telemetry/tracker.js";
import type { ModelTurn } from "./model.js";
import { effectiveHootieBrand } from "./brand.js";
import { recordOutbound } from "../notify/outbound-log.js";

/** A nest's Hootie: POST /nests/:nestId/chat. */
export const hootieRoutes = new Hono<AuthEnv>();
/** Home's Hootie, across every nest the person can read: POST /hootie/chat. */
export const homeHootieRoutes = new Hono<AuthEnv>();

/** Longest message and history we'll send; a chat panel, not a bulk API. */
const MAX_MESSAGE_CHARS = 4000;
const MAX_HISTORY_TURNS = 20;
const MAX_HISTORY_CHARS = 8000;
/** Raw history entries examined at all — merging can only shrink a run of
 *  turns, so nothing older than this could reach the model anyway. */
const MAX_HISTORY_RAW = MAX_HISTORY_TURNS * 4;

interface ChatBody {
  message?: unknown;
  node_id?: unknown;
  history?: unknown;
  /** "Try it" (PO-1656): a draft layer to answer with instead of the live one. */
  preview?: unknown;
  /** Home: the document a step (a chip, Reassign) is about (next-steps.ts). */
  ref?: unknown;
  /** Memory's "Set up with Hootie": the starter rule the person picked. */
  memory_starter?: unknown;
}

/** What a nest's panel may propose: a capture, an edit (a review_by date),
 *  a Memory rule. Everything else is Home's (and the mention comment). */
const NEST_PANEL_WRITES: ReadonlySet<string> = new Set(["context_create", "context_update", "context_memory_rules"]);

hootieRoutes.post("/chat", (c) => chat(c, c.req.param("nestId")!));
homeHootieRoutes.post("/chat", (c) => chat(c, null));
homeHootieRoutes.post("/confirm", confirmRoute);
// Home's @ picker: the people this person can mention across their nests.
homeHootieRoutes.get("/people", async (c) => (await import("./people.js")).peopleRoute(c));
// Test servers only (HOOTIE_SCRIPTED_MODEL): a server admin stores the
// scripted model's turns for a message. 404 everywhere else.
homeHootieRoutes.post("/script", async (c) => {
  const { scriptedModelOn, parseScript, setScript } = await import("./scripted-model.js");
  if (!scriptedModelOn()) return c.json({ error: "Not found" }, 404);
  if (!(await isServerAdminUserId(c.get("userId")).catch(() => false))) return c.json({ error: "Only a server admin can script the test model." }, 403);
  const script = parseScript(await c.req.json().catch(() => null));
  if (!script) return c.json({ error: "Send {message, rounds: [{text?, calls?: [{name, input}]}]}" }, 400);
  setScript(script.message, script.rounds);
  return c.json({ ok: true });
});

/**
 * One Hootie turn. `nestId` is the nest a nest's Hootie asks about; null is
 * Home, where the turn spans every nest the person can read (principal.ts) and
 * the tools are the product's own MCP reads (mcp-provider.ts, plate-provider.ts).
 * Everything else — the session-only gate, the budget, the loop, the
 * deadline, citations, the stream — is the same code for both.
 */
async function chat(c: Context<AuthEnv>, nestId: string | null) {
  if (!config.HOOTIE_ENABLED) return c.json({ error: "Not found" }, 404);
  // A signed-in person only (AC-H1-07). A cookie session is the one
  // credential that sets apiKeyId to null; a key sets its id, and an OAuth
  // grant or MCP ticket arrives on an Authorization header with neither.
  // Refused before the model credential, the body or any retrieval.
  if (notASession(c.get("apiKeyId"), c.req.header("Authorization"))) {
    return c.json(
      { error: "Hootie answers people signed in to the nest, not API keys.", reason: "session_required" },
      403,
    );
  }
  // The turn's model (runner.ts): an own key that fails for billing, auth,
  // rate limit or an outage is asked again on PromptOwl's gateway (po-1419).
  const hr = await hootieRoute();
  if (!hr) {
    const none = new NoModelKeyError();
    return c.json({ error: none.message, reason: none.reason }, 503);
  }
  const { route } = hr;

  let body: ChatBody;
  try {
    body = await c.req.json<ChatBody>();
  } catch {
    return c.json({ error: "Invalid JSON body" }, 400);
  }
  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (!message) return c.json({ error: "message is required" }, 400);
  if (message.length > MAX_MESSAGE_CHARS) {
    return c.json(
      { error: `message is too long (max ${MAX_MESSAGE_CHARS} characters)` },
      400,
    );
  }
  const nodeId =
    typeof body.node_id === "string" && body.node_id.trim()
      ? body.node_id.trim()
      : null;
  // The id is interpolated into a selector ([[nodes/…]]) below, so it must
  // BE an id before it goes anywhere near the grammar: slash-joined slug
  // segments under nodes/. Anything else — traversal, a `]]` or `|` aimed at
  // the selector parser — is simply not a document: the same 404 as a
  // missing one, and nothing reaches the engine.
  // On Home there is no nest for an open document to be in.
  if (nodeId !== null && (!nestId || !isNodeIdShaped(nodeId))) {
    return c.json({ error: "Node not found" }, 404);
  }
  // A step's document (PO-1706): Home's, by id. Anything else is not a
  // document, as above.
  const ref = parseRef(body.ref);
  if (ref === null || (ref && nestId)) return c.json({ error: "Node not found" }, 404);
  const history = normalizeHistory(body.history);
  if (history === null) {
    return c.json(
      { error: "history must be a list of {role: user|assistant, content}" },
      400,
    );
  }

  const userId = c.get("userId");
  // A draft only its editor may try: the organization's is an admin's.
  const preview = previewFrom(body.preview);
  if (preview === undefined) return c.json({ error: "preview must be { layer: organization or person, text }" }, 400);
  if (preview?.layer === "organization" && !(await isServerAdminUserId(userId))) {
    return c.json({ error: "Only a server admin can try the organization's instructions." }, 403);
  }
  if (!tryConsume(`hootie:${userId}`, CHAT_BUDGET)) {
    return c.json(
      { error: "Too many questions in a short time — give it a few minutes." },
      429,
    );
  }
  const userEmail = await resolveCallerEmail(userId);
  // The turn, put together the one way every surface does it (prepare.ts).
  // The browser session that asked must still be alive: a sign-out mid-turn
  // ends the answer, as it ends the chat stream.
  const prepared = await prepareTurn({
    userId,
    email: userEmail,
    baseUrl: requestBaseUrl(c.req.url),
    nestId,
    message,
    route: hr,
    sessionAlive: await sessionGuard(c, userId),
    nodeId,
    preview,
    // Every write is a proposal on the card. A nest's panel proposes a capture,
    // an edit and a Memory rule (NEST_PANEL_WRITES), and the mention comment.
    proposes: true,
    ...(nestId ? { writes: NEST_PANEL_WRITES } : {}),
    // A step's document (PO-1706): the turn reads it first, and the prompt says so.
    subject: ref ? { nestId: ref.nest_id, nodeId: ref.node_id } : null,
    extraNotes: [...(ref ? [refNote(ref)] : []), ...(nestId ? await starterNote(nestId, body.memory_starter) : [])],
    // This message and the one before it: "yes, share it" answers a
    // question about sharing.
    request: [...history.filter((t) => t.role === "user").slice(-1).map((t) => t.content), message].join("\n"),
  });
  if (!prepared) return c.json({ error: "Node not found" }, 404);
  const { principal, assembled, turn, fenceTag, proposals, tools, prompt, citable, stillAllowed } = prepared;
  const { gathered, anchor } = assembled;
  const home = nestId ? null : principal;
  const { people, colleagues } = prepared;
  const turns: ModelTurn[] = [...history, { role: "user", content: message }];
  const mentionNames = extractMentions(message);

  trackEvent("hootie.chat", {
    nestId: nestId ?? "home",
    anchored: !!anchor,
    context_nodes: gathered.nodes.length,
    history_turns: history.length,
    mentions: mentionNames.length,
  });

  return streamSSE(c, async (stream) => {
    // A client that hangs up mid-answer (panel closed, nest switched, a new
    // question fired) must stop the model too — every chat is a paid call,
    // and nobody is listening. Both hang-up signals feed one controller: the
    // SSE stream's own abort and the request's.
    const cancel = new AbortController();
    const hangUp = () => cancel.abort();
    stream.onAbort(hangUp);
    c.req.raw.signal.addEventListener("abort", hangUp, { once: true });
    // The turn's wall clock is a real deadline (security r1 F8): it stops an
    // in-flight model round, and the turn still
    // ends with what it has and the stopped-looking line.
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), turnDeadline.ms(turn.budget));
    const work = AbortSignal.any([cancel.signal, deadline.signal]);
    const timedOut = () => deadline.signal.aborted && !cancel.signal.aborted;
    try {

    await stream.writeSSE({
      event: "meta",
      data: JSON.stringify({ nodes: [...gathered.nodes], anchor }),
    });
    let answer = "";
    let answerOnly: "tools_refused" | "rejected_call" | null = null;
    const status = async (tool: string, text: string, node?: { id: string; title: string }) => {
      // Whatever was written before a search is superseded by what follows.
      answer = "";
      await stream.writeSSE({ event: "status", data: JSON.stringify({ tool, text, ...(node ? { node } : {}) }) });
    };
    try {
      // The rounds (runner.ts): the stream is the sink.
      // Asked again before every model round and tool run (principal.ts):
      // fails closed — no access, the same empty `done`, never reported as a
      // model error. On Home every tool call re-checks its own nest as it runs.
      const out = await runTurn(hr, {
        prompt,
        turns,
        tools,
        turn,
        fenceTag,
        signal: work,
        stillAllowed,
        timedOut,
        sink: async (ev) => {
          if (cancel.signal.aborted) return;
          if (ev.type === "status") await status(ev.tool, ev.text, ev.node);
          else if (ev.type === "card") await stream.writeSSE({ event: "card", data: JSON.stringify(ev.card) });
          else {
            answer += ev.text;
            await stream.writeSSE({ event: "delta", data: JSON.stringify({ text: ev.text }) });
          }
        },
        // This model (or its gateway) won't take tools: it answers without them.
        refused: async () => {
          answerOnly = "tools_refused";
          answer = "";
        },
      });
      if (cancel.signal.aborted) return;
      answer = out.answer;
      if (!out.toolsRefused && turn.rejectedCall) answerOnly = "rejected_call";
    } catch (err) {
      // Our own cancellation surfaces as an abort error from the SDK: nothing
      // to report, and nobody to report it to.
      if (cancel.signal.aborted) return;
      if (err instanceof AccessLostError) {
        // Removed from the nest mid-question: end the turn with the terminal
        // event and nothing else — no answer, no citations, no mention post.
        await stream.writeSSE({
          event: "done",
          data: JSON.stringify({ answer: "", cited: [] }),
        });
        return;
      }
      if (timedOut()) {
        // The deadline cut a round short: end with what arrived.
        turn.exhausted = true;
        const line = `${answer.trim() ? "\n\n" : ""}${stoppedLine(turn)}`;
        answer += line;
        await stream.writeSSE({ event: "delta", data: JSON.stringify({ text: line }) });
      } else if (err instanceof OutOfCreditsError) {
        // Not a fault (PO-1865): admins get the top-up link, everyone else one neutral line.
        await stream.writeSSE({ event: "error", data: JSON.stringify(await outOfCreditsBody(userId)) });
        return;
      } else {
        const text = failureText(err, route);
        console.error("[hootie] model call failed", nestId, err);
        await stream.writeSSE({ event: "error", data: JSON.stringify({ error: text }) });
        return;
      }
    }

    if (cancel.signal.aborted) return;
    // Only what was retrieved or read for this caller can be cited: a
    // [[link]] to anything else stays text (see citations.ts for how a link
    // matches).
    const cited = citedNodes(answer, citable());

    // In a nest, an @mention asks to loop someone in: the exchange as a
    // comment on the open document (else the first one cited), proposed on
    // the card like any other write. Never into a channel (PO-1179). On Home
    // a tag is part of the request (people.ts namedLines).
    const mentionAnchor: GatheredNode | null = anchor ?? cited[0] ?? null;
    // Trying a draft posts nothing and proposes nothing (PO-1656 EX-8).
    const card = preview ? null : (proposals ?? (nestId && mentionNames.length > 0 ? new Proposals(userId) : null));
    if (card && nestId && mentionNames.length > 0 && mentionAnchor && !(await isChannelNode(nestId, mentionAnchor.id))) {
      const body = mentionComment(message, answer);
      propose({ proposals: card, turn }, {
        tool: "context_comment",
        args: { body },
        nest: principal.nests.get(nestId) ?? null,
        title: `Comment on ${mentionAnchor.title}`,
        effect: "add",
        fields: [{ key: "body", label: "Comment", value: body, editable: true, long: true }],
        recipients: mentionNames.map((m) => `@${m}`),
        run: "mention",
        ref: { node_id: mentionAnchor.id, message },
      });
    }

    // What the turn proposed to change, as one card — only while the
    // person still has the session that asked.
    const confirmCard = card && (await stillAllowed()) ? await card.commit() : null;
    if (confirmCard) await stream.writeSSE({ event: "card", data: JSON.stringify(confirmCard) });
    // Home: up to three follow-ups as chips (next-steps.ts, PO-1654).
    const next = home && people && colleagues
      ? nextSteps({ cited, named: people.namedIn(message, await colleagues()), scope: home, tools: new Set(tools.map((t) => t.name)), proposed: !!confirmCard })
      : [];
    // What shaped the answer (PO-1657): built from the turn record, sent
    // with `done`; the panel draws it with the card renderer, closed.
    const nestName = nestId ? (principal.nests.get(nestId)?.name ?? null) : null;
    const shaped = await shapedCard({ turn, cited, nestId, nestName, anchorId: anchor?.id ?? null, nestNameOf: (id) => home?.ranked().find((n) => n.id === id)?.name ?? null });

    await stream.writeSSE({
      event: "done",
      data: JSON.stringify({
        answer,
        cited,
        ...(next.length ? { next } : {}),
        // Answer-only: no tools this turn (the model connection refused
        // them) or no more after a refused call. The panel bannered the first.
        answer_only: answerOnly,
        // What Hootie looked at beyond the first retrieval.
        trail: { searches: turn.used.search, reads: turn.used.read },
        // po-1419: answered on PromptOwl's gateway because the own key
        // failed. A quiet note in the answer's meta, not an error.
        model_fallback: route.fallback ? fallbackMeta(route.fallback) : null,
        shaped,
      }),
    });
    } finally {
      clearTimeout(timer);
    }
  });
}

/** The starter the person picked on Memory, as a note for the model: propose it as it is. */
async function starterNote(nestId: string, id: unknown): Promise<string[]> {
  if (typeof id !== "string" || !id) return [];
  const { STARTERS } = await import("../memory/service.js");
  const s = STARTERS.find((x) => x.id === id);
  return s ? [`The person picked the Memory starter "${s.name}". Propose it with context_memory_rules (action "create", kind "forget", name "${s.name}", config ${JSON.stringify(s.config)}) and say what it will do.`] : [];
}

/**
 * Validate the client's conversation so far. Null means malformed; an empty
 * list is fine. Bounded in turns AND characters so a hostile client can't pad
 * a request with a novel — and trimmed from the front, so the most recent
 * turns are what survive.
 */
function normalizeHistory(raw: unknown): ModelTurn[] | null {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) return null;
  // Only the tail can survive the caps below, so only the tail is looked at:
  // the work done on a request is bounded by what it can use, not by what
  // the client chose to send (the global body cap bounds the rest).
  const tail = raw.length > MAX_HISTORY_RAW ? raw.slice(-MAX_HISTORY_RAW) : raw;
  const turns: ModelTurn[] = [];
  for (const t of tail) {
    if (!t || typeof t !== "object") return null;
    const role = (t as any).role;
    const content = (t as any).content;
    if ((role !== "user" && role !== "assistant") || typeof content !== "string")
      return null;
    const text = content.trim();
    if (!text) continue;
    turns.push({ role, content: text });
  }
  // The Messages API wants strict user/assistant alternation. A client can
  // send anything (this is a public route, not only the panel): adjacent
  // same-role turns are MERGED rather than dropped — nothing the person
  // said disappears — and the sequence must start with the user and end
  // with the assistant, since the new question is appended as the user.
  const merged: ModelTurn[] = [];
  for (const t of turns) {
    const last = merged[merged.length - 1];
    if (last && last.role === t.role) last.content += "\n\n" + t.content;
    else merged.push({ ...t });
  }
  let kept = merged.slice(-MAX_HISTORY_TURNS);
  let chars = kept.reduce((n, t) => n + t.content.length, 0);
  while (kept.length > 0 && chars > MAX_HISTORY_CHARS) {
    chars -= kept[0].content.length;
    kept = kept.slice(1);
  }
  while (kept.length > 0 && kept[0].role !== "user") kept = kept.slice(1);
  while (kept.length > 0 && kept[kept.length - 1].role !== "assistant")
    kept = kept.slice(0, -1);
  return kept;
}

/** The exchange, as the comment a mention proposes: the asker's question
 *  and the answer, made inert. */
function mentionComment(message: string, answer: string): string {
  const name = effectiveHootieBrand().name;
  return [`**Asked ${name}:** ${message}`, "", `**${name} answered:**`, inertAnswer(answer.trim())].join("\n");
}

/**
 * Confirm posts it, in the asker's name: Hootie is the medium, not the
 * author. Recipients come from the ASKER's text (`ref.message`), never the
 * comment: a name the model wrote — echoed out of a document, or planted in
 * one — must not page a colleague in the asker's name.
 */
const NODE_GONE = "Not done: that document is no longer one you can open.";
registerExecutor("mention", async (args, at) => {
  const nestId = at.nestId!;
  const nodeId = String(at.ref.node_id);
  const body = String(args.body);
  const name = effectiveHootieBrand().name;
  // The document, asked again right before posting: the card may have
  // waited while a share was taken away or the page became a channel.
  if (!(await canOpenNode(nestId, nodeId, at.who.userId, at.who.email).catch(() => false)) || (await isChannelNode(nestId, nodeId))) {
    return { text: NODE_GONE, isError: true };
  }
  if (await isCommentGuest(nestId, nodeId, at.who.userId)) {
    return { text: "Not done: you read this nest as a public reader, so I can't comment for you.", isError: true };
  }
  await createThread(nestId, nodeId, { body, anchor: null, snapshotVersion: null }, at.who.email);
  // The words are the model's: logged as a persona message.
  await recordOutbound({
    channel: "comment",
    senderKind: "persona",
    senderId: `${name} (for ${at.who.email})`,
    recipients: [`document:${nodeId}`],
    subject: `${name} answer on ${nodeId}`,
    body,
    status: "sent",
    nestId,
    nodeId,
  });
  const notified = await notifyCommentMentions({ nestId, nodeId, body: String(at.ref.message), actorEmail: at.who.email, baseUrl: at.who.baseUrl });
  await syncAnnotationsNode(nestId, nodeId, at.who.email);
  return notified ? `Posted; ${notified} notified.` : "Posted.";
});

/** What the panel shows under an answer that came from the fallback (po-1419). */
const FALLBACK_WHY: Record<ModelRouteTrace["fallback"], string> = {
  model_billing: "the server's model key is out of credit",
  model_auth: "the server's model key was refused",
  model_rate_limited: "the server's model key is rate-limited",
  model_timeout: "the server's model gateway timed out",
  model_error: "the server's model gateway is unavailable",
};
export function fallbackMeta(f: ModelRouteTrace): { reason: ModelRouteTrace["fallback"]; note: string } {
  return { reason: f.fallback, note: `Answered via PromptOwl's gateway (${FALLBACK_WHY[f.fallback]}).` };
}
