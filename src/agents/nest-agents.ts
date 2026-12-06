/**
 * Nest agents (Agents room, PO-1655): a published `agent` document under
 * `nodes/agents/` is an agent people can @mention in chat. Its handle is the
 * document's last path segment (`nodes/agents/fernhill-deal-desk` →
 * `@fernhill-deal-desk`), its instructions are the document's body. An
 * `agent` document tagged `subagent` anywhere in the nest counts too: the
 * same documents Hootie's task tool picks its subagent types from.
 *
 * It has no runner of its own: when someone tags it, it runs in-house (crew.ts)
 * as a subagent of that person — the same loop and read tools as Hootie, its
 * body as extra guidance (fenced like any document), writes only as review
 * proposals. These are the "subagent types are documents" of the Hootie brief:
 * Hootie's task tool picks its types from the same list.
 *
 * An agent document with an external runner (a webhook under the same handle)
 * is that runner's: tagging it wakes the runner, as today, and nothing runs here.
 *
 * Visibility: the list is filtered per person with the node rule
 * (canOpenNode), so a restricted agent document is not named to someone who
 * can't open it. The caller-agnostic list (mention resolution) only says which
 * handles are agents.
 */
import { engineCache } from "../nodes/engine.js";
import { canOpenNode } from "../governance/mention-notify.js";
import { normHandle } from "../channels/message-meta.js";
import { isReservedHandle } from "./reserved.js";

export const NEST_AGENT_FOLDER = "nodes/agents/";
const HANDLE_RE = /^[a-z0-9][a-z0-9._-]{0,62}$/;
/** Instructions handed to a run, at most (characters). */
export const MAX_INSTRUCTIONS = 4000;

export interface NestAgentDoc {
  handle: string;
  node_id: string;
  title: string;
  description: string | null;
  instructions: string;
}

function asDoc(d: { id: string; frontmatter?: Record<string, unknown> | null; body?: string }): NestAgentDoc | null {
  const fm = (d.frontmatter ?? {}) as Record<string, unknown>;
  const tags = Array.isArray(fm.tags) ? fm.tags.map((t) => String(t).replace(/^#/, "").toLowerCase()) : [];
  // Under nodes/agents/, or tagged `subagent` (the task tool's subagent types, hootie-apps).
  if (!(d.id.startsWith(NEST_AGENT_FOLDER) || tags.includes("subagent")) || fm.type !== "agent" || fm.status !== "published") return null;
  const handle = normHandle(d.id.split("/").pop());
  if (!HANDLE_RE.test(handle) || isReservedHandle(handle)) return null;
  const body = String(d.body ?? "").trim();
  return {
    handle,
    node_id: d.id,
    title: typeof fm.title === "string" && fm.title.trim() ? fm.title.trim() : handle,
    description: typeof fm.description === "string" && fm.description.trim() ? fm.description.trim().slice(0, 300) : null,
    instructions: body.length > MAX_INSTRUCTIONS ? `${body.slice(0, MAX_INSTRUCTIONS)}…` : body,
  };
}

/** Every published agent document in the nest (caller-agnostic: handles only leave through the filtered list). */
export async function nestAgentDocs(nestId: string): Promise<NestAgentDoc[]> {
  try {
    const { storage } = await engineCache.get(nestId);
    const docs = (await storage.discoverDocuments()) as unknown as Array<{ id: string; frontmatter?: Record<string, unknown> | null; body?: string }>;
    return docs.map(asDoc).filter((d): d is NestAgentDoc => !!d).sort((a, b) => a.handle.localeCompare(b.handle));
  } catch {
    return [];
  }
}

/** The agent documents this person may open. */
export async function readableNestAgents(nestId: string, userId: string, email: string): Promise<NestAgentDoc[]> {
  const out: NestAgentDoc[] = [];
  for (const d of await nestAgentDocs(nestId)) if (await canOpenNode(nestId, d.node_id, userId, email).catch(() => false)) out.push(d);
  return out;
}

/** One agent document by handle, if this person may open it. */
export async function nestAgentFor(nestId: string, handle: string, viewer: { userId: string; email: string }): Promise<NestAgentDoc | null> {
  const h = normHandle(handle);
  const d = (await nestAgentDocs(nestId)).find((x) => x.handle === h);
  if (!d) return null;
  return (await canOpenNode(nestId, d.node_id, viewer.userId, viewer.email).catch(() => false)) ? d : null;
}
