/**
 * The nest agent (epic cold-start-in-channels, PO-1549): the one agent a nest
 * has in its channels. It writes a new channel's first message and, when it
 * is on in a channel, it is the channel watcher (memory/watcher.ts).
 *
 * Nothing new runs here. The nest agent IS a metacognition agent
 * (metacognition/store.ts) at a fixed node id, so its persona, its scope, its
 * caps, its run ledger and its proposals-only writes are the ones the watcher
 * already uses. It is made the first time a nest needs it, owned by the
 * nest's owner (the run gate checks the owner's write access).
 *
 * Its name: "<nest name> agent" until an owner or admin names it (story 2,
 * PO-1550). The persona is a service identity, so every message it wrote
 * shows its current name.
 */
import { getDb } from "../db/client.js";
import { CAPS, type MetacognitionConfig } from "../metacognition/config.js";
import { getAgent, upsertAgent, type MetacognitionAgent } from "../metacognition/store.js";
import { withNodeWriteLock } from "../shared/node-write-lock.js";

/** One agent-config read-modify-write at a time per nest, so a rename and a watch toggle never drop each other. In-process, like node writes. */
export function withAgentConfigLock<T>(nestId: string, fn: () => Promise<T>): Promise<T> {
  return withNodeWriteLock(`agent-config::${nestId}`, fn);
}

/** The nest agent's metacognition node id. One per nest. */
export const NEST_AGENT_NODE = "nodes/agents/nest-agent";
/** The folder a new document it suggests goes to. */
export const NEST_AGENT_FOLDER = "decisions";
/** The longest name it may carry (story 2, EX-18). */
export const MAX_AGENT_NAME = 40;

export async function nestNameOf(nestId: string): Promise<string> {
  const row = (await getDb().get("SELECT name FROM nests WHERE id = ?", [nestId])) as { name: string | null } | undefined;
  return String(row?.name ?? "").trim() || "Nest";
}

/** "Fernhill agent": what the agent is called until someone names it. */
export function defaultAgentName(nestName: string): string {
  const base = nestName.trim() || "Nest";
  const suffix = " agent";
  return base.length + suffix.length <= MAX_AGENT_NAME ? `${base}${suffix}` : `${base.slice(0, MAX_AGENT_NAME - suffix.length).trimEnd()}${suffix}`;
}

export function isNestAgentNode(nodeId: string | null | undefined): boolean {
  return nodeId === NEST_AGENT_NODE;
}

export async function getNestAgent(nestId: string): Promise<MetacognitionAgent | null> {
  return getAgent(nestId, NEST_AGENT_NODE);
}

function defaultConfig(name: string): MetacognitionConfig {
  return {
    persona: { name, avatar: null },
    // Reads the whole nest; proposes wherever it reads. Every proposal is a
    // draft under review, decided by a person (rule 2).
    scope: { read: [], propose: ["*"] },
    caps: {
      max_steps: CAPS.max_steps.default,
      max_tokens: CAPS.max_tokens.default,
      max_seconds: CAPS.max_seconds.default,
      max_proposals: 3,
      max_comments: 0,
    },
    feeds: [],
    mcp_servers: [],
    model: null,
    notify: { recipients: [], channels: [], max_per_run: CAPS.max_notifications.default },
  };
}

/** The nest agent, made now if the nest has none yet. Its owner is the nest's owner. */
export async function ensureNestAgent(nestId: string): Promise<MetacognitionAgent> {
  const existing = await getNestAgent(nestId);
  if (existing) return existing;
  const owner = (await getDb().get("SELECT u.email FROM nests n JOIN users u ON u.id = n.user_id WHERE n.id = ?", [nestId])) as
    | { email: string }
    | undefined;
  try {
    return await upsertAgent({
      nestId,
      nodeId: NEST_AGENT_NODE,
      config: defaultConfig(defaultAgentName(await nestNameOf(nestId))),
      enabled: true,
      savedBy: owner?.email ?? "",
    });
  } catch (err) {
    // Two first channels at once: the other call made it.
    const made = await getNestAgent(nestId);
    if (made) return made;
    throw err;
  }
}

/** Is this login the nest agent's persona (its messages, its drafts)? */
export async function isNestAgentEmail(nestId: string, email: string | null | undefined): Promise<boolean> {
  if (!email) return false;
  const agent = await getNestAgent(nestId);
  return !!agent && agent.persona.email.toLowerCase() === email.toLowerCase();
}

// ─── Naming (story 2, PO-1550, EX-13 to EX-23) ──────────────────────────

/** One rename, kept so history says who it was (EX-14). */
export interface NestAgentNameChange {
  name: string;
  previous: string;
  by: string;
  at: string;
}

/** Stored on the agent's config (`naming`). */
export interface NestAgentNaming {
  /** True once an owner or admin named it; false = still called after the nest. */
  named: boolean;
  history: NestAgentNameChange[];
}

export interface NestAgentView {
  name: string;
  /** "<nest name> agent": what it is called until it is named. */
  default_name: string;
  named: boolean;
  /** The @handle a message uses: its name in lowercase words and dashes. */
  handle: string;
  /** Handles of names it had before: an old @mention still points to it (EX-20). */
  previous_handles: string[];
  history: NestAgentNameChange[];
  /** May this caller rename it (owner or admin, never an agent). */
  can_rename: boolean;
}

/** "Fernhill agent" → "fernhill-agent"; "Ledger <b>" → "ledger-b". */
export function nestAgentHandle(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^[-._]+|[-._]+$/g, "")
      .slice(0, 63) || "nest-agent"
  );
}

export function namingOf(agent: MetacognitionAgent | null): NestAgentNaming {
  const n = (agent?.config as { naming?: Partial<NestAgentNaming> } | undefined)?.naming;
  return { named: n?.named === true, history: Array.isArray(n?.history) ? n!.history : [] };
}

/** Every handle the nest agent answers to: its current one first, then old ones. */
export function nestAgentHandles(agent: MetacognitionAgent): { handle: string; previous: string[] } {
  const handle = nestAgentHandle(agent.persona.name);
  const previous = [...new Set(namingOf(agent).history.map((h) => nestAgentHandle(h.previous)))].filter((h) => h !== handle);
  return { handle, previous };
}

export function nestAgentView(agent: MetacognitionAgent, nestName: string, canRename: boolean): NestAgentView {
  const { handle, previous } = nestAgentHandles(agent);
  const naming = namingOf(agent);
  return {
    name: agent.persona.name,
    default_name: defaultAgentName(nestName),
    named: naming.named,
    handle,
    previous_handles: previous,
    history: naming.history,
    can_rename: canRename,
  };
}
