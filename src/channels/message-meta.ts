/**
 * What a channel or thread message carries beyond its text (PO-1189/PO-1190):
 * the author's display name, which `@names` in it resolved, and who wrote it
 * when an agent did.
 *
 * Three small rules live here so REST, MCP, My Work and promote agree:
 *
 *   - Names. `resolveActorLabel` (actor-label.ts, the identity seam) answers
 *     in emails; `namedActor` swaps in the person's display name without
 *     changing the seam's label format.
 *
 *   - A key label is not an agent (AC-AX-12). The transport derives
 *     `client.agent` from the API key's label when the caller says nothing
 *     (shared/client-metadata.ts), which made every personal key read as
 *     "<label>, on behalf of <person>". A MESSAGE row now keeps `agent` only
 *     when the caller declared it (the call's own `client.agent`, or the MCP
 *     handshake's client name); a label that came from the key alone is
 *     stored beside it as `key_label`. API keys carry no "this is an agent"
 *     mark today, so declaring is the only way to show as one.
 *
 *   - Who an `@name` is. A person (the nest roster, then the directory, by
 *     the same rule mention-notify uses), a known agent (a handle with a
 *     wake-up target, or one that has posted in this nest's channels as a
 *     declared agent), or nobody.
 */
import { randomUUID } from "node:crypto";
import { getDb } from "../db/client.js";
import { ValidationError } from "../shared/errors.js";
import type { MessageNonce } from "../annotations/types.js";
import { listNestPeople, findDirectoryPerson, type NestPerson } from "../nests/people-service.js";
import { extractMentions, resolveMention } from "../shared/mentions.js";
import { deserializeClient, parseClientMetadata, type ClientMetadata } from "../shared/client-metadata.js";
import { resolveActorLabel, type ActorLabel } from "./actor-label.js";
import { HOOTIE_HANDLE, isReservedHandle, SERVER_CLIENT_KEYS } from "../agents/reserved.js";
import { hootieAnswersInChannels, isHootieAlias } from "../agents/hootie-in-channels.js";
import { effectiveHootieBrand } from "../hootie/brand.js";
import { isBroadcastName } from "./broadcast.js";
import { hiredAgentHandles } from "../agents/principals.js";

// ─── Display names ──────────────────────────────────────────────────────

/** Lowercased email → display name, for the emails that have one. */
export async function displayNames(emails: Iterable<string>): Promise<Map<string, string>> {
  const wanted = [...new Set([...emails].map((e) => String(e ?? "").toLowerCase()).filter(Boolean))];
  const out = new Map<string, string>();
  for (let i = 0; i < wanted.length; i += 200) {
    const chunk = wanted.slice(i, i + 200);
    const rows = (await getDb().all(
      `SELECT LOWER(email) AS email, name FROM users WHERE LOWER(email) IN (${chunk.map(() => "?").join(", ")})`,
      chunk,
    )) as Array<{ email: string; name: string | null }>;
    for (const r of rows) if (r.name?.trim()) out.set(r.email, r.name.trim());
  }
  return out;
}

/** The actor for a message, with the person shown by display name. */
export async function namedActor(
  email: string,
  client: ClientMetadata | undefined,
  names: Map<string, string>,
): Promise<{ actor: ActorLabel; name: string }> {
  // Hootie's answer in a thread (C7, src/agents/ask-nest.ts): authored by the
  // agent, attributed to nobody's write — the person it answered FOR is named,
  // not credited. Only the server sets `model_answer` (messageClient strips it
  // from every caller-supplied client).
  if ((client as Record<string, unknown> | undefined)?.model_answer === true) {
    const asker = String((client as Record<string, unknown>).for ?? "");
    const askerName = names.get(asker.toLowerCase()) ?? asker;
    // The nest agent answering an @mention of it (PO-1550 follow-up): the
    // same answer, under its persona's current name.
    if ((client as Record<string, unknown>).nest_agent === true) {
      const agentName = names.get(String(email ?? "").toLowerCase()) ?? "Nest agent";
      return { actor: { human: askerName, agent: agentName, label: `${agentName}, for ${askerName}` }, name: agentName };
    }
    // A nest agent document answering in-house (Agents room, PO-1655): its own
    // name, never Hootie's. Only the server writes `agent_name` (SERVER_CLIENT_KEYS).
    const own = (client as Record<string, unknown>).agent_name;
    const handle = normHandle((client as Record<string, unknown>).agent);
    if (typeof own === "string" && own && handle && handle !== HOOTIE_HANDLE) {
      return { actor: { human: askerName, agent: handle, label: `${own}, for ${askerName}` }, name: own };
    }
    const brand = effectiveHootieBrand().name;
    return {
      actor: { human: askerName, agent: HOOTIE_HANDLE, label: `${brand}, for ${askerName}` },
      name: brand,
    };
  }
  // The nest agent (PO-1549): its persona's CURRENT name, always marked as an
  // agent. Only the server sets `nest_agent` (SERVER_CLIENT_KEYS).
  if ((client as Record<string, unknown> | undefined)?.nest_agent === true) {
    const agentName = names.get(String(email ?? "").toLowerCase()) ?? "Nest agent";
    return { actor: { human: agentName, agent: agentName, label: `${agentName} (agent)` }, name: agentName };
  }
  const actor = await resolveActorLabel({ email, client });
  const name = names.get(String(email ?? "").toLowerCase()) ?? email;
  // Only when the seam answered with the email: an identity layer that already
  // names the person keeps its own answer.
  if (name === email || actor.human !== email) return { actor, name };
  // A function, so "$&" in a display name is text and not a pattern.
  return { actor: { ...actor, human: name, label: actor.label.replace(email, () => name) }, name };
}

// ─── Who wrote it ───────────────────────────────────────────────────────

export function normHandle(raw: unknown): string {
  return String(raw ?? "").trim().replace(/^@/, "").toLowerCase();
}

/**
 * The attribution a message row stores: `agent` only when the caller declared
 * one; a label that is merely the API key's is kept as `key_label`.
 *
 * `merged` is what the transport resolved (attributeRequest / the MCP tool
 * context), `supplied` the call's own raw `client`, `keyLabel` the key's label.
 */
export function messageClient(
  merged: ClientMetadata | undefined,
  supplied: unknown,
  keyLabel: string | null | undefined,
): ClientMetadata | undefined {
  merged = callerSafeClient(merged);
  if (!merged?.agent || !keyLabel) return merged;
  let declared: string | undefined;
  try {
    declared = parseClientMetadata(supplied)?.agent;
  } catch {
    declared = undefined;
  }
  if (declared) return merged;
  if (!String(keyLabel).startsWith(merged.agent)) return merged; // the handshake's name, or the server's own
  const { agent, ...rest } = merged;
  return { ...rest, key_label: agent } as ClientMetadata;
}

/** The longest nonce a client may give a message; a UUID is 36. */
const NONCE_MAX_LENGTH = 200;

/**
 * Split a call's raw `client` into the nonce its author's client gave the
 * message and the rest, which is the attribution (PO-2133). The nonce is
 * between the author and the server, so it never reaches what is stored,
 * traced or shown as attribution.
 */
export function takeNonce(client: unknown, userId: string): { client: unknown; name?: MessageNonce } {
  if (!client || typeof client !== "object" || !("nonce" in client)) return { client };
  const { nonce, ...rest } = client;
  if (nonce === undefined || nonce === null) return { client: rest };
  // A NUL or half a surrogate pair is no text a database gives back as it was.
  if (typeof nonce !== "string" || !nonce || nonce.length > NONCE_MAX_LENGTH || /[\0\p{Cs}]/u.test(nonce)) {
    throw new ValidationError(`client.nonce must be text of 1 to ${NONCE_MAX_LENGTH} characters`);
  }
  return { client: rest, name: { userId, nonce, commentId: randomUUID() } };
}

/**
 * What a CALLER may put in a message's stored attribution (C7, PO-1198): no
 * key the server reserves for its own marks (`model_answer`, `proposal`,
 * `handoff`, … — src/agents/reserved.ts), and no reserved agent handle. A
 * person declaring `client.agent: "hootie"` is stored as themselves; a
 * client carrying `model_answer: true` is stored without it. Nothing is
 * refused: the message is theirs, only the claim is dropped.
 */
export function callerSafeClient(client: ClientMetadata | undefined): ClientMetadata | undefined {
  if (!client) return client;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(client as Record<string, unknown>)) {
    if (SERVER_CLIENT_KEYS.has(k)) continue;
    if (k === "agent" && isReservedHandle(v)) continue;
    out[k] = v;
  }
  return Object.keys(out).length ? (out as ClientMetadata) : undefined;
}

/** The handles a message's writer answers to: the declared agent and the key
 *  label, lowercased. Empty for a person in the browser. */
export function writerHandles(client: ClientMetadata | undefined | null): string[] {
  const c = (client ?? {}) as Record<string, unknown>;
  return [...new Set([normHandle(c.agent), normHandle(c.key_label)].filter(Boolean))];
}

export function writerHandlesOf(clientJson: string | null | undefined): string[] {
  return writerHandles(deserializeClient(clientJson));
}

// ─── Known agents ───────────────────────────────────────────────────────

const AGENT_HANDLE_RE = /^[a-z0-9][a-z0-9._-]{0,62}$/;
/** Most channel messages scanned for declared agent labels (newest first). */
const SEEN_SCAN = 2000;
const MAX_KNOWN_AGENTS = 100;

export interface KnownAgent {
  handle: string;
  /** An @mention of it sends a wake-up POST. False: it finds the mention in
   *  its own `context_my_work`. */
  wakeable: boolean;
  /** The nest agent (cold start, PO-1550): its display name, and the handles
   *  of names it had before, which still point to it (EX-20). */
  name?: string;
  aliases?: string[];
  nest_agent?: true;
  /** "nest": answers in-house: Hootie, or a published agent document (Agents
   *  room, PO-1655; agents/nest-agents.ts). Absent: an outside agent. */
  kind?: "nest";
}

/**
 * The agent handles this nest knows: every handle with a wake-up target, plus
 * every declared agent label seen on a message in the nest's channels. Never
 * a target, never a key label.
 */
export async function knownAgents(nestId: string, only?: Set<string>, viewer?: { userId: string; email: string }): Promise<KnownAgent[]> {
  const db = getDb();
  const hooks = (await db.all("SELECT handle FROM agent_webhooks WHERE nest_id = ? ORDER BY handle", [nestId])) as Array<{
    handle: string;
  }>;
  // Handles with a target first, then declared labels newest first, so a
  // burst of made-up labels (anyone who can post can declare one) can't push
  // a real handle out of the list.
  // Hired key agents (C10) — each has its own identity now (agents/principals.ts).
  const handles = new Set<string>([...hooks.map((h) => normHandle(h.handle)), ...(await hiredAgentHandles(nestId)).map(normHandle)]);
  // `only`: the names a body actually uses — skip the label scan once all are hooks.
  if (!only || [...only].some((h) => !handles.has(h))) {
    const seen = (await db.all(
      `SELECT c.client_json FROM annotation_comments c
         JOIN annotation_threads t ON t.id = c.thread_id
        WHERE t.nest_id = ? AND t.node_id LIKE 'nodes/channels/%' AND c.client_json LIKE '%"agent"%'
        ORDER BY c.created_at DESC
        LIMIT ${SEEN_SCAN}`,
      [nestId],
    )) as Array<{ client_json: string | null }>;
    for (const r of seen) {
      const h = normHandle(deserializeClient(r.client_json)?.agent);
      if (AGENT_HANDLE_RE.test(h)) handles.add(h);
    }
  }
  // A reserved handle is never an agent (C7): Hootie answers through ask-nest.
  for (const h of [...handles]) if (isReservedHandle(h)) handles.delete(h);
  const { agentWakeTarget } = await import("../stream/agent-wake.js");
  // The nest agent (PO-1550): its current handle, with its old ones as aliases.
  const { getNestAgent, nestAgentHandles } = await import("./nest-agent.js");
  const nestAgent = await getNestAgent(nestId).catch(() => null);
  const own = nestAgent ? nestAgentHandles(nestAgent) : null;
  if (own) for (const h of [own.handle, ...own.previous]) handles.delete(h);
  const list = [...handles].filter((h) => h && (!only || only.has(h))).slice(0, MAX_KNOWN_AGENTS).sort();
  // Nest agents (published agent documents) answer in-house. With a viewer,
  // only the ones they may open. A handle with a runner (a webhook or a hired
  // key) stays the runner's; a label seen on a message (a nest agent's own
  // answers carry its handle) does not make a document an outside agent.
  const { nestAgentDocs, readableNestAgents } = await import("../agents/nest-agents.js");
  const everyDoc = await nestAgentDocs(nestId);
  const allDocs = new Set(everyDoc.map((d) => d.handle));
  const runners = new Set([...hooks.map((h) => normHandle(h.handle)), ...(await hiredAgentHandles(nestId)).map(normHandle)]);
  const outside = await Promise.all(
    list.filter((h) => runners.has(h) || !allDocs.has(h)).map(async (handle) => ({ handle, wakeable: (await agentWakeTarget(nestId, handle)) !== null })),
  );
  const docs = viewer ? await readableNestAgents(nestId, viewer.userId, viewer.email, everyDoc) : everyDoc;
  const taken = new Set([...outside.map((a) => a.handle), ...(own ? [own.handle, ...own.previous] : [])]);
  const nest = docs
    .filter((d) => !taken.has(d.handle) && (!only || only.has(d.handle)))
    .slice(0, MAX_KNOWN_AGENTS)
    .map((d): KnownAgent => ({ handle: d.handle, wakeable: true, kind: "nest" }));
  const out: KnownAgent[] = [...outside, ...nest];
  if (own && nestAgent && (!only || [own.handle, ...own.previous].some((h) => only.has(h)))) {
    // Woken by a mention where it answers one (PO-1550 follow-up): a question
    // to it runs the same turn as @hootie, posted as the agent.
    const { hootieAnswersInChannels } = await import("../agents/hootie-in-channels.js");
    const wakeable = nestAgent.enabled && hootieAnswersInChannels();
    out.unshift({ handle: own.handle, wakeable, name: nestAgent.persona.name, aliases: own.previous, nest_agent: true });
  }
  return out;
}

// ─── Mentions in a body ─────────────────────────────────────────────────

/** Most @names resolved per message (the rest are simply not classified). */
const MAX_NAMES_PER_BODY = 50;

export type MentionRef =
  | { name: string; kind: "person"; display_name: string }
  | { name: string; kind: "agent"; wakeable: boolean }
  /** `@channel` / `@here` in a channel: everyone added to the nest (PO-1196). */
  | { name: string; kind: "everyone" }
  | { name: string; kind: "nobody" };

export interface ResolvedMention {
  name: string;
  person?: NestPerson;
  agent?: KnownAgent;
  everyone?: true;
}

/**
 * Resolve every `@name` in each body, in order of appearance. Loads the
 * roster once, and the known agents only when some name is not a person;
 * bodies with no mention cost nothing. With `broadcast` (a channel message),
 * `@channel` and `@here` are everyone, ahead of a person who happens to be
 * called that.
 */
export async function resolveBodyMentions(
  nestId: string,
  bodies: string[],
  opts: { broadcast?: boolean; viewer?: { userId: string; email: string } } = {},
): Promise<ResolvedMention[][]> {
  // Each name costs a lookup; nobody tags this many people in one message.
  const names = bodies.map((b) => extractMentions(b || "").slice(0, MAX_NAMES_PER_BODY));
  if (names.every((n) => n.length === 0)) return names.map(() => []);
  const roster = await listNestPeople(nestId);
  const people = new Map<string, NestPerson | undefined>();
  for (const name of new Set(names.flat().map((n) => n.toLowerCase()))) {
    people.set(name, resolveMention(roster, name) ?? (await findDirectoryPerson(name)));
  }
  let agents: Map<string, KnownAgent> | undefined;
  const out: ResolvedMention[][] = [];
  for (const list of names) {
    const row: ResolvedMention[] = [];
    for (const name of list) {
      if (opts.broadcast && isBroadcastName(name)) {
        row.push({ name, everyone: true });
        continue;
      }
      const person = people.get(name.toLowerCase());
      if (person) {
        row.push({ name, person });
        continue;
      }
      // `@hootie` / `@nest` where Hootie answers in channels (PO-1650): the
      // nest's assistant, never "matched nobody". It answers in-house, like a
      // nest agent (agents/crew.ts, the wake path), under its one handle. Not
      // a known agent: no one can claim the handle, and the agent lists stay
      // as they are (C7).
      if (isHootieAlias(name) && hootieAnswersInChannels()) {
        row.push({ name, agent: { handle: HOOTIE_HANDLE, wakeable: true, kind: "nest" } });
        continue;
      }
      agents ??= new Map(
        (await knownAgents(nestId, new Set(names.flat().filter((n) => !people.get(n.toLowerCase())).map(normHandle)), opts.viewer)).flatMap(
          (a) => [[a.handle, a] as const, ...(a.aliases ?? []).map((h) => [h, a] as const)],
        ),
      );
      const agent = agents.get(normHandle(name));
      row.push(agent ? { name, agent } : { name });
    }
    out.push(row);
  }
  return out;
}

export function toMentionRef(m: ResolvedMention): MentionRef {
  if (m.everyone) return { name: m.name, kind: "everyone" };
  if (m.person) return { name: m.name, kind: "person", display_name: m.person.name?.trim() || m.person.email };
  if (m.agent) return { name: m.name, kind: "agent", wakeable: m.agent.wakeable };
  return { name: m.name, kind: "nobody" };
}

/** `mentions` for each body, as a timeline shows them. */
export async function bodyMentions(nestId: string, bodies: string[], opts: { broadcast?: boolean } = {}): Promise<MentionRef[][]> {
  return (await resolveBodyMentions(nestId, bodies, opts)).map((row) => row.map(toMentionRef));
}
