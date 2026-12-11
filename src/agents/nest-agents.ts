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
 *
 * The list comes from `node_index` (the mirror every listing reads), never a
 * crawl of the nest: it is on the path of every chat message that tags a
 * name. Only the one agent that runs has its body read.
 */
import { engineCache } from "../nodes/engine.js";
import { getApprovedVersions } from "../governance/version-service.js";
import { approvedBodyOrNull } from "../nodes/readable-body.js";
import { ensureNodeIndex, readIndexedNodes } from "../nodes/node-index.js";
import { canOpenNode } from "../governance/mention-notify.js";
import { normHandle } from "../channels/message-meta.js";
import { isReservedHandle } from "./reserved.js";
import { helperAgent, type HelperAgent } from "../hootie/helper-agent.js";

export const NEST_AGENT_FOLDER = "nodes/agents/";
const HANDLE_RE = /^[a-z0-9][a-z0-9._-]{0,62}$/;
/** Instructions handed to a run, at most (characters). */
export const MAX_INSTRUCTIONS = 4000;

/** A nest agent: a helper with a document and a handle. */
export type NestAgent = HelperAgent & { id: string; handle: string };

function asAgent(nestId: string, d: { id: string; frontmatter?: object | null }): NestAgent | null {
  const fm = (d.frontmatter ?? {}) as Record<string, unknown>;
  const tags = Array.isArray(fm.tags) ? fm.tags.map((t) => String(t).replace(/^#/, "").toLowerCase()) : [];
  // Under nodes/agents/, or tagged `subagent` (the task tool's subagent types, hootie-apps).
  if (!(d.id.startsWith(NEST_AGENT_FOLDER) || tags.includes("subagent")) || fm.type !== "agent" || fm.status !== "published") return null;
  const handle = normHandle(d.id.split("/").pop());
  if (!HANDLE_RE.test(handle) || isReservedHandle(handle)) return null;
  return {
    ...helperAgent({
      nestId,
      id: d.id,
      title: typeof fm.title === "string" && fm.title.trim() ? fm.title.trim() : handle,
      description: typeof fm.description === "string" ? fm.description.trim().slice(0, 300) : null,
    }),
    id: d.id,
    handle,
  };
}

/** Every published agent document in the nest (caller-agnostic: handles only leave through the filtered list). */
export async function nestAgentDocs(nestId: string): Promise<NestAgent[]> {
  try {
    await ensureNodeIndex(nestId);
    const docs = await readIndexedNodes(nestId, { type: "agent", status: "published" });
    return docs
      .map((d) => asAgent(nestId, d))
      .filter((d): d is NestAgent => !!d)
      .sort((a, b) => a.handle.localeCompare(b.handle));
  } catch {
    return [];
  }
}

/** Of `docs` (default: every agent document), the ones this person may open. */
export async function readableNestAgents(nestId: string, userId: string, email: string, docs?: NestAgent[]): Promise<NestAgent[]> {
  const out: NestAgent[] = [];
  for (const d of docs ?? (await nestAgentDocs(nestId))) if (await canOpenNode(nestId, d.id, userId, email).catch(() => false)) out.push(d);
  return out;
}

/** One agent document by handle, with its instructions (its body), if this person may open it. */
export async function nestAgentFor(nestId: string, handle: string, viewer: { userId: string; email: string }): Promise<(NestAgent & { instructions: string }) | null> {
  const h = normHandle(handle);
  const d = (await nestAgentDocs(nestId)).find((x) => x.handle === h);
  if (!d || !(await canOpenNode(nestId, d.id, viewer.userId, viewer.email).catch(() => false))) return null;
  try {
    // Its instructions are what was approved, never a writer's draft on top
    // (rollup 7 red team, C9): the approved version when there is one, else
    // the working text only while it is itself published.
    const approved = (await getApprovedVersions(nestId)).has(d.id);
    let body: string;
    if (approved) {
      const text = await approvedBodyOrNull(nestId, d.id);
      if (text == null) return null;
      body = text.trim();
    } else {
      const { storage } = await engineCache.get(nestId);
      const doc = await storage.readDocument(d.id);
      if ((doc.frontmatter as { status?: unknown } | undefined)?.status !== "published") return null;
      body = String(doc.body ?? "").trim();
    }
    return { ...d, instructions: body.length > MAX_INSTRUCTIONS ? `${body.slice(0, MAX_INSTRUCTIONS)}…` : body };
  } catch {
    return null;
  }
}
