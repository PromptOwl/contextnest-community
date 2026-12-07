/**
 * Agent wake-up on @mention (PO-1181, agent team stream S3).
 *
 * There is no scheduled LLM polling, so an agent learns it was tagged from an
 * event: when a person's message @mentions an agent handle that has a webhook
 * target, this server sends that target ONE signed POST
 *
 *   { event: "agent.mention", delivery_id, nest: {id, name}, channel,
 *     node_id, thread_id, message_id, mentioned, at,
 *     author, excerpt?, read: { tool, arguments } }
 *
 * through the notify webhook path (notify/webhook.ts postWebhook — message log,
 * fire-and-forget, short timeout). `author` is the writer's label, and `read`
 * is the exact MCP call that fetches the thread (context_channel_read for a
 * channel, context_comments for a document), so a runner needs no guessing.
 * `excerpt` is the first 280 characters of the mentioning message, and rides
 * ONLY when the target is this nest's own (the admin-set map below): whoever
 * holds that runner's nest key could read the thread anyway. A target that
 * came from anywhere else (an identity-layer resolver) gets no text; the
 * agent reads the thread with its own credential, so the nest's access rules
 * decide what it sees, not this POST (PO-1190, AC-AX-07).
 *
 * A failed POST is retried up to WAKE_RETRY_BACKOFF_MS.length times with
 * backoff, the same body and the same Idempotency-Key each time (a fresh
 * signature, so the replay window holds), and how it ended is kept on the
 * delivery row for the webhooks panel (AC-AX-08). Retries live in this
 * process: a restart drops the ones in flight, and the agent still finds the
 * mention in its `context_my_work`.
 *
 * DM an agent (epic recipes-and-the-central-harness): in a 1:1 conversation
 * with an agent (C2, `#conversation:dm`), a person's message is addressed to
 * that agent without an @mention, and goes out as `event: "agent.dm"` — the
 * same body, signature, Idempotency-Key, retries, delivery row, fences and
 * `read` call (context_conversation_read). An explicit @mention in a dm is
 * still `agent.mention`. In a GROUP conversation only an explicit @mention
 * wakes an agent member (no wake storms). A message an agent wrote — a
 * declared `client.agent`, or a key labelled with an agent handle — never
 * sends `agent.dm`, whoever the agent is.
 *
 * Which messages: exactly the ones the @mention index records
 * (mentions/mention-index.ts) — a person posting through the REST comment
 * routes or MCP `context_comment`. Text a model wrote (Hootie's answers, a
 * metacognition agent's comments) and server-composed replies (promote) never
 * reach here, the same rule mention-notify and My Work keep, so an agent's
 * echo can't wake another agent in someone's name. Only handles that resolved
 * to NO person are candidates (the index stores those with a NULL user).
 *
 * Guards:
 *   - Idempotency: one `agent_wake_deliveries` row per (message, handle),
 *     keyed by a hash of both, inserted before the POST. A retry (the same
 *     message dispatched again) finds the row and sends nothing; the key also
 *     rides as `Idempotency-Key` so a runner can dedupe on its side.
 *   - Loop guard: a message written by agent X (its `client.agent` label)
 *     never wakes X, so an agent quoting its own handle doesn't call itself.
 *   - Amplification fence: at most WAKE_PER_THREAD_LIMIT wakes per handle per
 *     thread per window, and WAKE_PER_HANDLE_LIMIT per handle per nest per
 *     hour — two agents tagging each other back and forth stop, they don't
 *     spin. Every message is still capped at MAX_MENTION_RECIPIENTS names by
 *     the index.
 *   - SSRF: the target must pass the connector fence (public https) at use
 *     time too, and the POST goes through the connect-time guarded fetch, so
 *     a DNS answer pointing inside is refused where the socket opens.
 *   - Signature: `X-ContextNest-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256
 *     of "<t>.<body>">` with the target's secret. A receiver checks it with
 *     `verifyAgentWakeSignature` (or the same three lines) and rejects a stale
 *     `t` to stop replays.
 *
 * Identity seam: `setAgentWebhookResolver`. Today a handle's target comes from
 * the nest-level admin-only map (agent-webhooks.ts); the agent-principal work
 * installs a resolver that reads it off the agent instead. Same shape as the
 * S2 seam (mentions/agent-mentions.ts).
 */
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { getDb } from "../db/client.js";
import { config } from "../config.js";
import { deserializeClient } from "../shared/client-metadata.js";
import { resolveActorLabel } from "../channels/actor-label.js";
import { isChannelNode, readChannelDoc, tagsOf } from "../channels/channel-node.js";
import { agentMembers, CONVERSATION_TAG, isConversationId } from "../chat/containers.js";
import { normalizeTag } from "../governance/tag-index-service.js";
import { extractMentions } from "../shared/mentions.js";
import { postWebhook, resolveNestName, type WebhookFetch } from "../notify/webhook.js";
import { senderFor } from "../notify/outbound-log.js";
import { guardedFetch } from "../metacognition/net.js";
import { justWritten, MENTION_EXCERPT_MAX } from "../mentions/mention-index.js";
import { isAllowedAgentWebhookUrl, isInternalAgentWebhookUrl, storedAgentWebhook } from "./agent-webhooks.js";
import { isReservedHandle } from "../agents/reserved.js";
import { principalFromRow } from "../agents/principals.js";
import { displayNames, namedActor, normHandle, writerHandles } from "../channels/message-meta.js";

export const AGENT_WAKE_EVENT = "agent.mention";
/** A person's message in a 1:1 conversation with the agent: addressed to it
 *  without an @mention (DM an agent, epic recipes-and-the-central-harness). */
export const AGENT_DM_EVENT = "agent.dm";
/** The webhooks panel's "send test event" (PO-1189, AC-UX-16). */
export const AGENT_TEST_EVENT = "agent.test";
/** Waits before the 1st, 2nd and 3rd retry of a failed wake-up. */
export const WAKE_RETRY_BACKOFF_MS: readonly number[] = [2_000, 10_000, 30_000];
/** Wakes of one handle from one thread inside WAKE_THREAD_WINDOW_MS. */
export const WAKE_PER_THREAD_LIMIT = 10;
export const WAKE_THREAD_WINDOW_MS = 10 * 60_000;
/** Wakes of one handle across a nest inside WAKE_HANDLE_WINDOW_MS. */
export const WAKE_PER_HANDLE_LIMIT = 200;
export const WAKE_HANDLE_WINDOW_MS = 60 * 60_000;
/** How old a signature timestamp may be before a receiver should refuse it. */
export const SIGNATURE_TOLERANCE_SECONDS = 300;

// ─── Seams ──────────────────────────────────────────────────────────────

export interface AgentWebhookTarget {
  url: string;
  secret: string;
}

/** The target an @mention of `handle` in `nestId` is POSTed to, or null. */
export type AgentWebhookResolver = (nestId: string, handle: string) => Promise<AgentWebhookTarget | null>;

const defaultResolver: AgentWebhookResolver = (nestId, handle) => storedAgentWebhook(nestId, handle);
let resolver: AgentWebhookResolver = defaultResolver;

/** Install the identity layer's resolver; null restores the nest map. */
export function setAgentWebhookResolver(fn: AgentWebhookResolver | null): void {
  resolver = fn ?? defaultResolver;
}

// The transport. Proxy-free and checked at connect time: a public name that
// resolves to a private address never gets a socket (metacognition/net.ts).
const defaultFetch: WebhookFetch = guardedFetch({ maxBytes: 64 * 1024, timeoutMs: 3000, allowPrivate: false });
// An operator-allowed internal runner (AGENT_WEBHOOK_INTERNAL_HOSTS) resolves
// to a private address by design; only a URL whose host is on that list is
// ever handed to this transport (transportFor).
const internalFetch: WebhookFetch = guardedFetch({ maxBytes: 64 * 1024, timeoutMs: 3000, allowPrivate: true });
let override: WebhookFetch | null = null;

/** Replace the transport (tests); null restores the guarded fetch. */
export function setAgentWakeFetch(fn: WebhookFetch | null): void {
  override = fn;
}

/** Whether this URL may take the transport that reaches private addresses. */
export function usesInternalTransport(url: string): boolean {
  return isInternalAgentWebhookUrl(url);
}

function transportFor(url: string): WebhookFetch {
  if (override) return override;
  return usesInternalTransport(url) ? internalFetch : defaultFetch;
}

let backoff: readonly number[] = WAKE_RETRY_BACKOFF_MS;

/** Replace the retry waits (tests); null restores WAKE_RETRY_BACKOFF_MS. */
export function setAgentWakeBackoff(ms: readonly number[] | null): void {
  backoff = ms ?? WAKE_RETRY_BACKOFF_MS;
}

/**
 * The target an @mention of `handle` would be POSTed to, after the public-URL
 * fence, or null: no target, a failing resolver, or one that is not a public
 * https address (the save-time rule again at use time, so a resolver or an
 * old row can't hand back a private target).
 */
export async function agentWakeTarget(nestId: string, handle: string): Promise<AgentWebhookTarget | null> {
  // A reserved handle (hootie, nest, …) has no runner, whatever a row from
  // before the rule says (team chat C7, src/agents/reserved.ts).
  if (isReservedHandle(handle)) return null;
  const target = await resolver(nestId, handle).catch((err) => {
    console.error("[agent-wake] resolver failed", nestId, handle, err);
    return null;
  });
  if (!target?.url || !target.secret) return null;
  if (!isAllowedAgentWebhookUrl(target.url)) return null;
  return target;
}

// ─── Signing ────────────────────────────────────────────────────────────

function hmac(secret: string, t: string, body: string): string {
  return createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");
}

/** The `X-ContextNest-Signature` value for this body. */
export function signAgentWake(secret: string, body: string, nowMs = Date.now()): string {
  const t = String(Math.floor(nowMs / 1000));
  return `t=${t},v1=${hmac(secret, t, body)}`;
}

/**
 * Check a wake-up POST: the HMAC matches and its timestamp is within
 * `toleranceSeconds` of now (replay window). Constant-time compare. The
 * reference a runner can copy.
 */
export function verifyAgentWakeSignature(
  secret: string,
  header: string | null | undefined,
  body: string,
  opts: { nowMs?: number; toleranceSeconds?: number } = {},
): boolean {
  const m = /^t=(\d{1,12}),v1=([0-9a-f]{64})$/.exec(String(header ?? "").trim());
  if (!m || !secret) return false;
  const age = Math.abs((opts.nowMs ?? Date.now()) / 1000 - Number(m[1]));
  if (age > (opts.toleranceSeconds ?? SIGNATURE_TOLERANCE_SECONDS)) return false;
  const want = Buffer.from(hmac(secret, m[1], body), "hex");
  const got = Buffer.from(m[2], "hex");
  return want.length === got.length && timingSafeEqual(want, got);
}

// ─── Dispatch ───────────────────────────────────────────────────────────

/** Stable per (message, handle): the same message dispatched twice maps to
 *  the same key, so the second insert finds the first. */
export function wakeIdempotencyKey(nestId: string, commentId: string, handle: string): string {
  return createHash("sha256").update(`agent-wake:v1:${nestId}:${commentId}:${handle}`).digest("hex").slice(0, 40);
}

// ponytail: count-then-insert isn't atomic, so parallel posts can overshoot the
// limits by a few. Soft fence; use a conditional INSERT … SELECT if it must be exact.
async function overLimit(nestId: string, threadId: string, handle: string): Promise<boolean> {
  const db = getDb();
  const now = Date.now();
  // Wake-ups only (a mention or a dm): the panel's test events have their own
  // limit and must not use up an agent's allowance.
  const perThread = (await db.get(
    "SELECT CAST(COUNT(*) AS INTEGER) AS n FROM agent_wake_deliveries WHERE thread_id = ? AND handle = ? AND created_at >= ? AND event IN ('agent.mention', 'agent.dm', 'agent.relay')",
    [threadId, handle, new Date(now - WAKE_THREAD_WINDOW_MS).toISOString()],
  )) as { n: number | string } | undefined;
  if (Number(perThread?.n ?? 0) >= WAKE_PER_THREAD_LIMIT) return true;
  const perHandle = (await db.get(
    "SELECT CAST(COUNT(*) AS INTEGER) AS n FROM agent_wake_deliveries WHERE nest_id = ? AND handle = ? AND created_at >= ? AND event IN ('agent.mention', 'agent.dm', 'agent.relay')",
    [nestId, handle, new Date(now - WAKE_HANDLE_WINDOW_MS).toISOString()],
  )) as { n: number | string } | undefined;
  return Number(perHandle?.n ?? 0) >= WAKE_PER_HANDLE_LIMIT;
}

// ─── In-house relays (Agents room, PO-1655) ────────────────────────────

/** An in-house agent taking its turn in a crew task (agents/crew.ts). */
export const AGENT_RELAY_EVENT = "agent.relay";

/**
 * May `handle` take another turn in this thread now? The same fence as a
 * wake-up — per thread per window, per handle per nest per hour — and relays
 * count against it, so in-house agents handing work around stop where outside
 * agents tagging each other stop ("paused: back-and-forth limit").
 */
export async function relayHeld(nestId: string, threadId: string, handle: string): Promise<boolean> {
  return overLimit(nestId, threadId, normHandle(handle));
}

/** Record one relay turn (counted by the fence above). Nothing is POSTed. */
export async function recordRelay(p: { nestId: string; nodeId: string; threadId: string; commentId: string; handle: string }): Promise<void> {
  const key = createHash("sha256").update(`agent-relay:v1:${p.nestId}:${p.commentId}:${normHandle(p.handle)}:${randomUUID()}`).digest("hex").slice(0, 40);
  await getDb()
    .run(
      `INSERT INTO agent_wake_deliveries
         (idempotency_key, nest_id, handle, node_id, thread_id, comment_id, status, created_at, attempts, finished_at, event)
       VALUES (?, ?, ?, ?, ?, ?, 'sent', ?, 0, ?, ?)`,
      [key, p.nestId, normHandle(p.handle), p.nodeId, p.threadId, p.commentId, new Date().toISOString(), new Date().toISOString(), AGENT_RELAY_EVENT],
    )
    .catch((err) => console.warn("[agent-wake] relay not recorded", err?.message ?? err));
}

// ─── Delivery ───────────────────────────────────────────────────────────

const SEALED_REASON = "this nest sends nothing outside";
const NOT_PUBLIC_REASON = "not a public address or a named internal host";

/** What a delivery ended as, in the words the webhooks panel shows. */
export interface DeliveryView {
  /** When it reached this status (ISO 8601). */
  at: string;
  status: "ok" | "failed" | "pending";
  /** Why it failed, short and free of anything the target said. */
  reason: string | null;
  attempts: number;
  event: string;
}

/**
 * A failure in a few fixed words. The raw error can carry what a resolver or
 * the network said about the target; the panel only needs the category, and
 * a fixed vocabulary keeps the test endpoint from being a probe of the
 * network behind this server.
 */
export function deliveryReason(error: string | null | undefined): string | null {
  if (!error) return null;
  const http = /responded (\d{3})/.exec(error);
  if (http) return `HTTP ${http[1]}`;
  // The two reasons this module sets itself, from the URL as saved and before
  // any lookup. What a NAME resolves to is never reported: "resolves to a
  // private address" and "did not resolve" both read "could not connect", or
  // the test button would map the network behind this server.
  if (error === SEALED_REASON || error === NOT_PUBLIC_REASON) return error;
  if (/timed out|abort/i.test(error)) return "timed out";
  return "could not connect";
}

function toDeliveryView(r: { status: string; error: string | null; attempts: number | string | null; finished_at: string | null; created_at: string; event: string | null }): DeliveryView {
  return {
    at: r.finished_at ?? r.created_at,
    status: r.status === "sent" ? "ok" : r.status === "failed" ? "failed" : "pending",
    reason: r.status === "failed" ? deliveryReason(r.error ?? "failed") : null,
    attempts: Number(r.attempts ?? 1),
    event: r.event ?? AGENT_WAKE_EVENT,
  };
}

/** Each handle's most recent delivery in this nest (wake-ups and tests). */
export async function lastDeliveries(nestId: string): Promise<Map<string, DeliveryView>> {
  const rows = (await getDb().all(
    `SELECT d.handle, d.status, d.error, d.attempts, d.finished_at, d.created_at, d.event
       FROM agent_wake_deliveries d
      WHERE d.nest_id = ?
        AND d.created_at = (SELECT MAX(x.created_at) FROM agent_wake_deliveries x WHERE x.nest_id = d.nest_id AND x.handle = d.handle)`,
    [nestId],
  )) as Array<{ handle: string; status: string; error: string | null; attempts: number; finished_at: string | null; created_at: string; event: string | null }>;
  return new Map(rows.map((r) => [r.handle, toDeliveryView(r)]));
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    // A pending retry must not keep the process (or a test run) alive.
    (t as { unref?: () => void }).unref?.();
  });

/**
 * POST one reserved delivery and record how it ended. `retries` are the waits
 * before each further attempt; every attempt sends the same body under the
 * same Idempotency-Key, signed afresh.
 */
async function deliver(params: {
  key: string;
  nestId: string;
  nodeId: string | null;
  handle: string;
  target: AgentWebhookTarget;
  event: string;
  deliveryId: string;
  body: string;
  sender: string;
  retries: readonly number[];
}): Promise<DeliveryView> {
  const { key, nestId, nodeId, handle, target, event, deliveryId, body, retries } = params;
  const db = getDb();
  let attempts = 0;
  let last: { ok: boolean; error?: string } = { ok: false, error: "failed" };
  for (;;) {
    attempts++;
    const headers = {
      "User-Agent": "ContextNest-AgentWake/1",
      "X-ContextNest-Event": event,
      "X-ContextNest-Delivery": deliveryId,
      "Idempotency-Key": key,
      "X-ContextNest-Signature": signAgentWake(target.secret, body),
    };
    last = await postWebhook(
      target.url,
      null,
      `agent-wake:${handle}`,
      { nestId, ...(nodeId ? { nodeId } : {}), channel: "webhook", ...senderFor(params.sender) },
      { rawBody: body, headers, fetchImpl: (u, init) => transportFor(String(u))(u, init) },
    ).catch((err) => ({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    // A 4xx other than 408/429 is the runner refusing the event: retrying won't change it.
    const status = Number(/responded (\d{3})/.exec(last.error ?? "")?.[1] ?? 0);
    const permanent = status >= 400 && status < 500 && status !== 408 && status !== 429;
    if (last.ok || permanent || attempts > retries.length) break;
    await db
      .run("UPDATE agent_wake_deliveries SET attempts = ?, error = ? WHERE idempotency_key = ?", [attempts, (last.error ?? "failed").slice(0, 500), key])
      .catch(() => {});
    await sleep(retries[attempts - 1]);
  }
  const finishedAt = new Date().toISOString();
  const error = last.ok ? null : (last.error ?? "failed").slice(0, 500);
  await db
    .run("UPDATE agent_wake_deliveries SET status = ?, error = ?, attempts = ?, finished_at = ? WHERE idempotency_key = ?", [
      last.ok ? "sent" : "failed",
      error,
      attempts,
      finishedAt,
      key,
    ])
    .catch(() => {});
  return { at: finishedAt, status: last.ok ? "ok" : "failed", reason: deliveryReason(error), attempts, event };
}

function excerptOf(body: string): string {
  const flat = String(body ?? "").replace(/\s+/g, " ").trim();
  return flat.length > MENTION_EXCERPT_MAX ? `${flat.slice(0, MENTION_EXCERPT_MAX)}…` : flat;
}

/** A conversation's kind and agent members (its tags), or null when it is
 *  not one this nest has. */
async function dmShape(nestId: string, nodeId: string): Promise<{ kind: "dm" | "group"; agents: string[] } | null> {
  const doc = await readChannelDoc(nestId, nodeId);
  if (!doc) return null;
  const tags = tagsOf(doc).map((t: unknown) => normalizeTag(String(t)));
  if (!tags.includes(CONVERSATION_TAG)) return null;
  return { kind: tags.includes(`${CONVERSATION_TAG}:group`) ? "group" : "dm", agents: (await agentMembers(nestId, nodeId, doc)).map(normHandle) };
}

/** Did an agent write this message? A declared `client.agent`, a key
 *  labelled with the handle of an agent in the conversation or of one with a
 *  wake target, or a hired agent's key under any label (a user's labels are
 *  unique, so writer + label names the key). A person's own key is not an agent. */
async function isAgentAuthored(nestId: string, client: ReturnType<typeof deserializeClient>, members: string[], writerId: string | undefined): Promise<boolean> {
  const c = (client ?? {}) as Record<string, unknown>;
  if (normHandle(c.agent)) return true;
  const label = normHandle(c.key_label);
  if (!label) return false;
  if (members.includes(label)) return true;
  if (await storedAgentWebhook(nestId, label).catch(() => null)) return true;
  if (!writerId) return false;
  return !!(await getDb().get(
    "SELECT 1 AS ok FROM hired_agents h JOIN api_keys k ON k.id = h.ref WHERE h.nest_id = ? AND h.kind = 'key' AND k.user_id = ? AND LOWER(TRIM(k.label)) = ?",
    [nestId, writerId, label],
  ));
}

/** What happened for one tagged handle: a POST went out, it has no target
 *  (it reads its mentions from context_my_work), the rate fence held it
 *  back, or nothing was sent (the writer itself, an agent's message, a duplicate). */
export type WakeOutcome = "sent" | "no_webhook" | "rate_limited" | "skipped";

/**
 * Wake every agent the message `commentId` @mentions that has a target.
 * Resolves once each delivery is reserved; the POSTs themselves run in the
 * background (fire-and-forget, like every notify delivery). Never throws: a
 * wake-up failure must never fail the post that caused it. Returns, per
 * tagged handle that named no person, what was done about it.
 */
export async function wakeMentionedAgents(params: {
  nestId: string;
  nodeId: string;
  threadId: string;
  commentId: string;
}): Promise<Map<string, WakeOutcome>> {
  const { nestId, nodeId, threadId, commentId } = params;
  const outcomes = new Map<string, WakeOutcome>();
  try {
    const db = getDb();
    // The message must be the one named, in this thread, on this node, in
    // this nest — a mismatched call wakes nobody.
    const msg = (await db.get(
      `SELECT c.author, c.body, c.client_json
         FROM annotation_comments c
         JOIN annotation_threads t ON t.id = c.thread_id
        WHERE c.id = ? AND c.thread_id = ? AND t.nest_id = ? AND t.node_id = ?`,
      [commentId, threadId, nestId, nodeId],
    )) as { author: string; body: string; client_json: string | null } | undefined;
    if (!msg) return outcomes;

    const rows = (await db.all(
      "SELECT DISTINCT handle FROM comment_mentions WHERE comment_id = ? AND nest_id = ? AND mentioned_user_id IS NULL",
      [commentId, nestId],
    )) as Array<{ handle: string }>;
    const client = deserializeClient(msg.client_json);
    // A key-posted dm message may name the dm's agent as its writer (no row, see below).
    if (rows.length === 0 && !(isConversationId(nodeId) && writerHandles(client).length)) return outcomes;

    // A sealed personal nest sends nothing anywhere (dispatch.ts, R3-H1b).
    const { sealedNest } = await import("../surfaces/sealed.js");
    const sealed = await sealedNest(nestId);
    // Only a person added to the nest wakes an agent. Commenting is read-tier,
    // so a visitor to a public nest can write "@grok do this" on a published
    // page; that must not put instructions in front of the nest's runner.
    const writer = (await db.get("SELECT id, email, name, is_service FROM users WHERE LOWER(email) = LOWER(?)", [msg.author])) as
      | { id: string; email: string; name: string | null; is_service: number | null }
      | undefined;
    const { isNestMember } = await import("../channels/channel-service.js");
    const trusted = !!writer && (await isNestMember(nestId, writer.id));

    // Loop guard: the agent that wrote the message is not woken by it —
    // whether it declared itself (resolveActorLabel) or only its key's label
    // names it.
    const actor = await resolveActorLabel({ email: msg.author, client });
    const self = new Set([normHandle(actor.agent), ...writerHandles(client)].filter(Boolean));
    // A hired agent writing under its own identity (agents/principals.ts):
    // its handle is the writer, whatever it declared.
    const writerAgent = principalFromRow(writer);
    if (writerAgent) self.add(writerAgent.handle);

    // A conversation (C2): in a 1:1 with an agent, a person's message is
    // addressed to that agent without an @mention (`agent.dm`); in a group
    // only an explicit @mention wakes (no wake storms). Which handles the
    // text itself names decides mention vs dm.
    const dm = isConversationId(nodeId) ? await dmShape(nestId, nodeId) : null;
    const named = new Set(extractMentions(msg.body ?? "").map(normHandle));
    // Agent-authored messages never wake an agent over a dm: a declared agent,
    // or a key labelled with an agent handle (a member of this conversation,
    // or one with a wake target).
    const agentAuthored = dm ? !!writerAgent || (await isAgentAuthored(nestId, client, dm.agents, writer?.id)) : false;
    // The dm's agent its writer's own handle names gets no mention row
    // (indexAgentMembers): record why it wasn't woken instead of nothing.
    if (dm?.kind === "dm") for (const h of dm.agents) if (self.has(h)) outcomes.set(h, "skipped");

    let channel: string | null | undefined;
    let nestName: string | undefined;
    let author: string | undefined;
    for (const { handle: raw } of rows) {
      const handle = normHandle(raw);
      if (!handle) continue;
      // Not named in the text: only a dm's own agent is addressed, and only
      // by a person. Anything else is no wake at all (not even an outcome).
      const dmAgent = dm?.kind === "dm" && dm.agents.includes(handle);
      const event = named.has(handle) ? AGENT_WAKE_EVENT : dmAgent && !agentAuthored ? AGENT_DM_EVENT : null;
      if (!event) {
        // The dm's agent, held back because an agent wrote this: say so, not silence.
        if (dmAgent) outcomes.set(handle, "skipped");
        continue;
      }
      if (sealed || !trusted || self.has(handle)) {
        outcomes.set(handle, "skipped");
        continue;
      }
      const target = await agentWakeTarget(nestId, handle);
      if (!target) {
        outcomes.set(handle, "no_webhook");
        continue;
      }
      if (await overLimit(nestId, threadId, handle)) {
        console.warn(`[agent-wake] rate limit: @${handle} in thread ${threadId}`);
        outcomes.set(handle, "rate_limited");
        continue;
      }
      const key = wakeIdempotencyKey(nestId, commentId, handle);
      const reserved = await db.run(
        `INSERT INTO agent_wake_deliveries
           (idempotency_key, nest_id, handle, node_id, thread_id, comment_id, status, created_at, attempts, event)
         VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, 0, ?)
         ON CONFLICT (idempotency_key) DO NOTHING`,
        [key, nestId, handle, nodeId, threadId, commentId, new Date().toISOString(), event],
      );
      if (!reserved.changes) {
        outcomes.set(handle, "skipped"); // already sent (or being sent): a retry
        continue;
      }

      if (channel === undefined) {
        channel = config.EXPERIMENTAL_AGENT_STREAM && (await isChannelNode(nestId, nodeId)) ? nodeId.split("/").pop()! : null;
      }
      nestName ??= await resolveNestName(nestId);
      author ??= (await namedActor(msg.author, client, await displayNames([msg.author]))).actor.label;
      // Text only to this nest's own target (see the header).
      const own = await storedAgentWebhook(nestId, handle).catch(() => null);
      const sameNest = !!own && own.url === target.url;
      const deliveryId = randomUUID();
      const body = JSON.stringify({
        event,
        delivery_id: deliveryId,
        nest: { id: nestId, name: nestName },
        channel,
        // A direct or group conversation (C2): read it with context_conversation_read.
        conversation: isConversationId(nodeId) ? nodeId : null,
        node_id: nodeId,
        thread_id: threadId,
        message_id: commentId,
        mentioned: handle,
        at: new Date().toISOString(),
        author,
        // The label is a display name plus a self-declared agent; the login
        // behind it is what a runner can rely on. With the excerpt, to this
        // nest's own target only.
        ...(sameNest ? { author_email: msg.author, excerpt: excerptOf(msg.body) } : {}),
        read: channel
          ? { tool: "context_channel_read", arguments: { channel, thread: threadId } }
          : isConversationId(nodeId)
            ? { tool: "context_conversation_read", arguments: { conversation: nodeId, thread: threadId } }
            : { tool: "context_comments", arguments: { id: nodeId, thread: threadId } },
      });
      outcomes.set(handle, "sent");
      void deliver({
        key,
        nestId,
        nodeId,
        handle,
        target,
        event,
        deliveryId,
        body,
        sender: msg.author,
        retries: backoff,
      }).catch(() => {});
    }
  } catch (err) {
    console.error("[agent-wake] dispatch failed", nestId, nodeId, threadId, err);
  }
  return outcomes;
}

/**
 * The panel's "send test event": ONE signed POST of `{ event: "agent.test",
 * … }` to the handle's target, awaited, never retried, and recorded like any
 * delivery so the row shows it. The response body is never read back to the
 * caller. Null when the handle has no target at all. The caller has already
 * been checked as a nest admin and rate limited (agent-webhook-routes.ts).
 */
export async function sendAgentTestEvent(nestId: string, handle: string, actorEmail: string): Promise<DeliveryView | null> {
  const raw = await resolver(nestId, handle).catch(() => null);
  if (!raw?.url || !raw.secret) return null;
  const db = getDb();
  const deliveryId = randomUUID();
  const key = createHash("sha256").update(`agent-test:v1:${nestId}:${handle}:${deliveryId}`).digest("hex").slice(0, 40);
  const now = new Date().toISOString();
  const record = (status: "pending" | "failed", error: string | null) =>
    db.run(
      `INSERT INTO agent_wake_deliveries
         (idempotency_key, nest_id, handle, node_id, thread_id, comment_id, status, error, created_at, attempts, finished_at, event)
       VALUES (?, ?, ?, '', '', '', ?, ?, ?, ?, ?, ?)`,
      [key, nestId, handle, status, error, now, status === "failed" ? 1 : 0, status === "failed" ? now : null, AGENT_TEST_EVENT],
    );
  const { sealedNest } = await import("../surfaces/sealed.js");
  // The same fences a real wake-up passes: nothing leaves a sealed nest, and
  // nothing goes to an address that is not public.
  const refused = (await sealedNest(nestId))
    ? SEALED_REASON
    : !isAllowedAgentWebhookUrl(raw.url)
      ? NOT_PUBLIC_REASON
      : null;
  if (refused) {
    await record("failed", refused);
    return { at: now, status: "failed", reason: refused, attempts: 1, event: AGENT_TEST_EVENT };
  }
  await record("pending", null);
  const body = JSON.stringify({
    event: AGENT_TEST_EVENT,
    delivery_id: deliveryId,
    nest: { id: nestId, name: await resolveNestName(nestId) },
    mentioned: handle,
    at: now,
  });
  return deliver({ key, nestId, nodeId: null, handle, target: raw, event: AGENT_TEST_EVENT, deliveryId, body, sender: actorEmail, retries: [] });
}

/** Wake for the message a post or reply just wrote (see indexPostedMessage). */
export async function wakeForPostedMessage(params: {
  nestId: string;
  nodeId: string;
  thread: { id: string; comments: Array<{ id: string; author: string }> };
  authorEmail: string;
}): Promise<Map<string, WakeOutcome>> {
  const commentId = justWritten(params.thread, params.authorEmail);
  if (!commentId) return new Map();
  return wakeMentionedAgents({ nestId: params.nestId, nodeId: params.nodeId, threadId: params.thread.id, commentId });
}

// ─── Decision wake (chat as orchestration) ──────────────────────────────

/** An approve card an agent filed (agents/agent-proposals.ts) was decided. */
export const AGENT_DECIDED_EVENT = "agent.proposal.decided";

/** What a decision did: woke the proposing agent, found no agent card for
 *  this review, or sent nothing (self-decided, sealed, no target, duplicate). */
export type DecidedOutcome = "sent" | "none" | "skipped";

/**
 * After a review is approved or rejected (review-service approve / reject,
 * REST and MCP alike): when the review is an agent's approve card, send that
 * agent ONE signed POST
 *
 *   { event: "agent.proposal.decided", delivery_id, nest, channel,
 *     conversation, node_id, thread_id, message_id (the card), mentioned, at,
 *     proposal: { review_id, node_id, version, status, decided_by },
 *     read: { tool, arguments } }
 *
 * through the same delivery path, signature, retries and delivery row as a
 * mention. The card is found by its review id inside the plan's source
 * thread (the draft's `metadata.source_thread` — no new table), and only a
 * card that carries `proposed_by` (an agent filed it) wakes anyone: Hootie's
 * cards and an ordinary review never do.
 *
 * Guards: an agent that decides its own card is not a person's decision and
 * wakes nobody (the gate is for people); a sealed nest sends nothing; the
 * target passes the same fence as a mention at use time; one delivery per
 * (review, handle), so a decision dispatched twice sends once. Never throws.
 */
/** A card's mark names the proposer's key by this tag, so thread readers never see a key id. */
export function proposalKeyTag(keyId: string): string {
  return createHash("sha256").update(`agent-proposal-key:v1:${keyId}`).digest("hex").slice(0, 32);
}

/** The thread a plan was filed from (its metadata.source_thread), or null. */
async function planThread(nestId: string, nodeId: string): Promise<string | null> {
  const { engineCache } = await import("../nodes/engine.js");
  const { storage } = await engineCache.get(nestId);
  const doc = await storage.readDocument(nodeId).catch(() => null);
  const st = (doc?.frontmatter?.metadata as { source_thread?: { thread_id?: unknown } } | undefined)?.source_thread;
  return typeof st?.thread_id === "string" && st.thread_id ? st.thread_id : null;
}

export async function wakeOnProposalDecided(params: {
  nestId: string;
  nodeId: string;
  reviewId: string;
  status: "approved" | "rejected";
  decidedBy: string;
  /** The key the decision came on: null for a session, undefined when unknown. */
  deciderKeyId?: string | null;
}): Promise<DecidedOutcome> {
  const { nestId, nodeId, reviewId, status, decidedBy, deciderKeyId } = params;
  try {
    if (!config.EXPERIMENTAL_AGENT_STREAM || !reviewId) return "none";
    const db = getDb();
    const review = (await db.get("SELECT id, node_id, version, requested_by FROM review_requests WHERE id = ? AND nest_id = ?", [reviewId, nestId])) as
      | { id: string; node_id: string; version: number; requested_by: string }
      | undefined;
    if (!review || review.node_id !== nodeId) return "none";
    // The card is in the thread the plan came from, so only that thread's
    // messages are read: most approvals have no such thread and stop here.
    const source = await planThread(nestId, nodeId);
    if (!source) return "none";
    const rows = (await db.all(
      `SELECT c.id, c.thread_id, c.author, c.client_json, t.node_id AS thread_node
         FROM annotation_comments c
         JOIN annotation_threads t ON t.id = c.thread_id
        WHERE t.id = ? AND t.nest_id = ? AND c.client_json LIKE ?`,
      [source, nestId, `%"review_id":"${reviewId.replace(/[^0-9A-Za-z-]/g, "")}"%`],
    )) as Array<{ id: string; thread_id: string; author: string; client_json: string | null; thread_node: string }>;
    let card: { id: string; thread_id: string; author: string; thread_node: string; handle: string; key: string | null } | null = null;
    for (const r of rows) {
      const p = (deserializeClient(r.client_json) as Record<string, any> | undefined)?.proposal;
      if (p && p.review_id === reviewId && typeof p.proposed_by === "string" && p.proposed_by) {
        const key = typeof p.proposed_key === "string" ? p.proposed_key : null;
        card = { id: r.id, thread_id: r.thread_id, author: r.author, thread_node: r.thread_node, handle: normHandle(p.proposed_by), key };
        break;
      }
    }
    if (!card || !card.handle) return "none";
    // The gate is a person's: the agent deciding its own card wakes nobody. A
    // hired key shares its hirer's login, so when both keys are known compare keys, not emails.
    const by = String(decidedBy ?? "").toLowerCase();
    const self =
      card.key && deciderKeyId !== undefined
        ? !!deciderKeyId && proposalKeyTag(deciderKeyId) === card.key
        : by === String(card.author).toLowerCase() || by === String(review.requested_by).toLowerCase();
    if (self) return "skipped";
    const { sealedNest } = await import("../surfaces/sealed.js");
    if (await sealedNest(nestId)) return "skipped";
    const target = await agentWakeTarget(nestId, card.handle);
    if (!target) return "skipped";

    const key = createHash("sha256").update(`agent-decided:v1:${nestId}:${reviewId}:${card.handle}`).digest("hex").slice(0, 40);
    const reserved = await db.run(
      `INSERT INTO agent_wake_deliveries
         (idempotency_key, nest_id, handle, node_id, thread_id, comment_id, status, created_at, attempts, event)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, 0, ?)
       ON CONFLICT (idempotency_key) DO NOTHING`,
      [key, nestId, card.handle, card.thread_node, card.thread_id, card.id, new Date().toISOString(), AGENT_DECIDED_EVENT],
    );
    if (!reserved.changes) return "skipped";

    const channel = (await isChannelNode(nestId, card.thread_node)) ? card.thread_node.split("/").pop()! : null;
    // A card filed in a direct or group conversation (an agent woken by a DM).
    const conversation = !channel && isConversationId(card.thread_node) ? card.thread_node : null;
    const deliveryId = randomUUID();
    const body = JSON.stringify({
      event: AGENT_DECIDED_EVENT,
      delivery_id: deliveryId,
      nest: { id: nestId, name: await resolveNestName(nestId) },
      channel,
      conversation,
      node_id: card.thread_node,
      thread_id: card.thread_id,
      message_id: card.id,
      mentioned: card.handle,
      at: new Date().toISOString(),
      proposal: { review_id: reviewId, node_id: nodeId, version: Number(review.version), status, decided_by: decidedBy },
      read: channel
        ? { tool: "context_channel_read", arguments: { channel, thread: card.thread_id } }
        : conversation
          ? { tool: "context_conversation_read", arguments: { conversation, thread: card.thread_id } }
          : { tool: "context_comments", arguments: { id: card.thread_node, thread: card.thread_id } },
    });
    void deliver({
      key,
      nestId,
      nodeId: card.thread_node,
      handle: card.handle,
      target,
      event: AGENT_DECIDED_EVENT,
      deliveryId,
      body,
      sender: decidedBy,
      retries: backoff,
    }).catch(() => {});
    return "sent";
  } catch (err) {
    console.error("[agent-wake] decision wake failed", nestId, nodeId, err instanceof Error ? err.message : err);
    return "skipped";
  }
}
