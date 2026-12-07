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
 * The model can look further with read tools (tools.ts) — search, open a
 * document, list, read a board, the review queue, fields, relations — each
 * the MCP operation an agent would call, run as the caller and logged as
 * Hootie's read, within the turn's budget and allowlist (turn.ts).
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
import { randomUUID } from "node:crypto";
import { Hono, type Context } from "hono";
import { streamSSE } from "hono/streaming";
import type { AuthEnv } from "../auth/middleware.js";
import { isChannelNode } from "../channels/channel-service.js";
import { config } from "../config.js";
import { resolveModelCredential, hootieModel, resolveGatewayModel, credentialLabel, ownModelRoute } from "../shared/model-credential.js";
import { ModelRoute, type ModelRouteTrace } from "../shared/model-route.js";
import { hasEntitlement } from "../auth/entitlements.js";
import type { ContextNodeSummary } from "../nodes/context-service.js";
import { citedNodes } from "./citations.js";
import { gatheredKey, type GatheredNode } from "./retrieval.js";
import { assemble, broaden, isWeakRetrieval, mayNameSomeone, HOOTIE_CLIENT } from "./context.js";
import type { ProviderContext } from "./providers/index.js";
import { confirmRoute } from "./confirm-routes.js";
import { registerExecutor } from "./confirm.js";
import { previewFrom } from "./instructions.js";
import { isServerAdminUserId } from "../shared/access.js";
import type { RegistryContext } from "./mcp-provider.js";

import { runAgent, dataFenceTag, AccessLostError } from "./agent.js";
import { resolvePrincipal } from "./principal.js";
import { notASession } from "./session-only.js";
import { CHAT_BUDGET, EFFORT_PRESETS, TurnContext, nestNodeKey, stoppedLine, turnDeadline } from "./turn.js";
import { isNodeIdShaped } from "../shared/node-id.js";
import { inertAnswer } from "./inert.js";
import { resolveCallerEmail } from "../governance/access-guard.js";
import { createThread, syncAnnotationsNode } from "../annotations/service.js";
import { canOpenNode, notifyCommentMentions } from "../governance/mention-notify.js";
import { extractMentions } from "../shared/mentions.js";
import { requestBaseUrl } from "../shared/base-url.js";
import { tryConsume } from "../shared/rate-limit.js";
import { trackEvent } from "../telemetry/tracker.js";
import {
  describeModelError,
  type ModelTurn,
  ModelRefusedError,
  ToolsRejectedError,
} from "./model.js";
import { effectiveHootieBrand } from "./brand.js";
import { buildSystemPrompt } from "./prompt.js";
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
}

hootieRoutes.post("/chat", (c) => chat(c, c.req.param("nestId")!));
homeHootieRoutes.post("/chat", (c) => chat(c, null));
homeHootieRoutes.post("/confirm", confirmRoute);
// Home's @ picker: the people this person can mention across their nests.
homeHootieRoutes.get("/people", async (c) => (await import("./people.js")).peopleRoute(c));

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
  const baseCredential = resolveModelCredential();
  if (!baseCredential) {
    return c.json(
      {
        error: hasEntitlement("byok")
          ? "Hootie needs a model key. A server admin can add one, or a model gateway, under Settings → Hootie."
          : "Hootie runs on PromptOwl models, which arrive with this server's next licence check. If it persists, ask your administrator.",
        reason: "no_api_key",
      },
      503,
    );
  }
  // Stored as a plain name; on PromptOwl's gateway the team prefix goes on here.
  const picked = hootieModel(baseCredential);
  const gatewayModel = await resolveGatewayModel(baseCredential, picked);
  // With byok, a provider the admin added their own key for runs on that key.
  // Only on PromptOwl's gateway: the server's own gateway keeps every call.
  const own = baseCredential.source === "promptowl" ? ownModelRoute(gatewayModel) : null;
  const credential = own?.credential ?? baseCredential;
  const callModel = own?.model ?? gatewayModel;
  console.log(`[hootie] model=${picked} call=${callModel} ${credentialLabel(credential)}`);
  // The turn's route: an own key that fails for billing, auth, rate limit or
  // an outage is asked again on PromptOwl's gateway (po-1419). An own-provider
  // call falls back to the team model it was renamed from.
  const route = new ModelRoute(credential, callModel, own ? { fallbackModel: gatewayModel } : {});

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
  const baseUrl = requestBaseUrl(c.req.url);
  // Who asks and where, resolved once for the turn (principal.ts). The
  // browser session that asked must still be alive: a sign-out mid-turn
  // ends the answer, as it ends the chat stream.
  const principal = await resolvePrincipal(userId, userEmail, baseUrl, { nestId, sessionAlive: await sessionGuard(c, userId) });
  const home = nestId ? null : principal;

  // ── Context, as the caller (context.ts) ──
  const ctx = await assemble({ principal, message, nodeId, preview });
  if (!ctx) return c.json({ error: "Node not found" }, 404);
  const { gathered, anchor, first, question, instructions, rules } = ctx;
  // The turn: what the model may name (the server's own results, nothing
  // else) and what it may spend. Home looks across nests: the thorough
  // preset's reads.
  const turn = new TurnContext({
    nestId,
    turnId: randomUUID(),
    caller: { userId, email: userEmail },
    userText: message,
    ...(home ? { budget: EFFORT_PRESETS.thorough } : {}),
  });
  const allowGathered = () => {
    for (const n of gathered.nodes) {
      if (n.nest_id) turn.allowInNest(n.nest_id, n.id, n.title);
      else turn.allowNode(n.id, n.title);
    }
  };
  allowGathered();

  // Tool results are fenced under a tag no document can know (security r1 F6).
  const fenceTag = dataFenceTag();
  // What tool calls hand this person, so an answer can cite it; what the
  // first retrieval handed them is known to the cards too.
  const seen = new Map<string, GatheredNode>();
  for (const n of gathered.nodes) if (n.nest_id) seen.set(nestNodeKey(n.nest_id, n.id), n);
  const people = home ? await import("./people.js") : null;
  const colleagues = home && people ? people.colleaguesOf(home) : undefined;
  // Writes never run in the turn: each becomes a proposal, and the turn's
  // proposals reach the person as one card (confirm.ts).
  const { Proposals, propose } = await import("./confirm.js");
  const proposals = home ? new Proposals(userId) : null;
  const providers = await import("./providers/index.js");
  const { tools, lines } = await providers.toolsFor({
    principal,
    turn,
    client: HOOTIE_CLIENT,
    seen: seen as ProviderContext["seen"],
    names: new Map(),
    ...(proposals ? { proposals } : {}),
    ...(colleagues ? { people: colleagues } : {}),
    // This message and the one before it: "yes, share it" answers a
    // question about sharing.
    request: [...history.filter((t) => t.role === "user").slice(-1).map((t) => t.content), message].join("\n"),
    message,
    question,
    gathered,
    // Helpers run as child turns of this one, on its model route (task-provider.ts).
    ...(home
      ? { helper: { run: (p) => runAgent({ apiKey: credential.apiKey, model: callModel, baseUrl: credential.baseUrl, route, ...p, fenceTag, stillAllowed: () => principal.stillAllowed() }) } satisfies ProviderContext["helper"] }
      : {}),
  });
  // The colleagues the message names, resolved before the first round so
  // finding Dana costs no search — only when it may name someone.
  const named = people && colleagues && mayNameSomeone(message) ? people.namedLines(people.namedIn(message, await colleagues()), extractMentions(message).length > 0) : [];
  const promptFor = (canSearch: boolean) =>
    buildSystemPrompt({
      nestName: principal.nests.get(nestId ?? "")?.name ?? "this nest",
      userEmail,
      anchor,
      blocks: gathered.blocks,
      instructions: instructions.text,
      personal: instructions.personal,
      rules,
      tools: canSearch,
      toolLines: lines,
      proposes: !!proposals,
      notes: named,
      fenceTag,
      ...(home ? { across: home.ranked().map((n) => n.name) } : {}),
    });
  /** Everything this caller was handed this turn — what an answer may cite. */
  const citable = () => [...gathered.nodes, ...[...seen.values()].filter((n) => !gathered.has(gatheredKey(n)))];
  const turns: ModelTurn[] = [...history, { role: "user", content: message }];
  const mentionNames = extractMentions(message);

  trackEvent("hootie.chat", {
    nestId: nestId ?? "home",
    anchored: !!anchor,
    context_nodes: gathered.nodes.length,
    history_turns: history.length,
    mentions: mentionNames.length,
  });

  // Asked again before every model round, tool run and broadening pass
  // (principal.ts): fails closed — no access, the same empty `done`, never
  // reported as a model error. On Home there is no one nest to lose: every
  // tool call re-checks its own nest as it runs, as an MCP call does.
  const stillAllowed = () => principal.stillAllowed();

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
    // in-flight model round or the broadened re-answer, and the turn still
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
    let broadened = false;
    let answerOnly: "tools_refused" | "rejected_call" | null = null;
    const status = async (tool: string, text: string, node?: { id: string; title: string }) => {
      // Whatever was written before a search is superseded by what follows.
      answer = "";
      await stream.writeSSE({ event: "status", data: JSON.stringify({ tool, text, ...(node ? { node } : {}) }) });
    };
    const respond = async (canSearch: boolean) => {
      for await (const ev of runAgent({
        apiKey: credential.apiKey,
        model: callModel,
        baseUrl: credential.baseUrl,
        route,
        ...promptFor(canSearch),
        turns,
        tools: canSearch ? tools : [],
        turn,
        fenceTag,
        signal: work,
        stillAllowed,
      })) {
        if (work.aborted) return;
        if (ev.type === "status") {
          await status(ev.tool, ev.text, ev.node);
        } else if (ev.type === "card") {
          await stream.writeSSE({ event: "card", data: JSON.stringify(ev.card) });
        } else {
          answer += ev.text;
          await stream.writeSSE({ event: "delta", data: JSON.stringify({ text: ev.text }) });
        }
      }
    };
    try {
      try {
        await respond(true);
        if (turn.rejectedCall) answerOnly = "rejected_call";
        // Searched before saying no (§3.2, AC-H1-05): a thin first pass the
        // model answered without looking further, and without citing
        // anything, gets the deterministic broadening before the answer
        // stands. Re-answered only when it found something new. Not for a
        // question about an open document: that document is the context.
        if (
          !work.aborted &&
          nestId &&
          !anchor &&
          question &&
          isWeakRetrieval(first) &&
          turn.used.search + turn.used.read === 0 &&
          citedNodes(answer, citable()).length === 0
        ) {
          const before = gathered.nodes.length;
          await broaden({ principal, question, first, gathered });
          broadened = true;
          allowGathered();
          if (cancel.signal.aborted) return;
          if (gathered.nodes.length > before && !work.aborted) {
            await status("broaden", "First pass was thin. Searched again more broadly");
            await respond(false);
          }
        }
      } catch (err) {
        if (!(err instanceof ToolsRejectedError)) throw err;
        // This model (or its gateway) won't take tools: look further
        // ourselves when the first retrieval was weak, then answer without.
        answerOnly = "tools_refused";
        if (cancel.signal.aborted) return;
        if (nestId && question && isWeakRetrieval(first) && !work.aborted) {
          if (!(await stillAllowed())) throw new AccessLostError();
          await status("broaden", "Searching the nest more broadly");
          await broaden({ principal, question, first, gathered });
          broadened = true;
          allowGathered();
        }
        if (cancel.signal.aborted) return;
        if (!work.aborted) {
          answer = "";
          await respond(false);
        }
      }
      if (timedOut()) turn.exhausted = true;
      // A call refused for budget or time ended the looking: say so (§3.12).
      if (turn.exhausted && !cancel.signal.aborted) {
        const line = `${answer.trim() ? "\n\n" : ""}${stoppedLine(turn)}`;
        answer += line;
        await stream.writeSSE({ event: "delta", data: JSON.stringify({ text: line }) });
      }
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
      } else {
        const text =
          err instanceof ModelRefusedError
            ? err.message
            : describeModelError(err, { model: hootieModel(route.credential), gateway: !!route.credential.baseUrl });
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

    await stream.writeSSE({
      event: "done",
      data: JSON.stringify({
        answer,
        cited,
        // Answer-only: no tools this turn (the model connection refused
        // them) or no more after a refused call. The panel bannered the first.
        answer_only: answerOnly,
        // What Hootie looked at beyond the first retrieval.
        trail: { searches: turn.used.search, reads: turn.used.read, broadened },
        // po-1419: answered on PromptOwl's gateway because the own key
        // failed. A quiet note in the answer's meta, not an error.
        model_fallback: route.fallback ? fallbackMeta(route.fallback) : null,
      }),
    });
    } finally {
      clearTimeout(timer);
    }
  });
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
