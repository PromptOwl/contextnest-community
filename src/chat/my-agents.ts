/**
 * My agents (One chat 8, PO-1539): what the agents that write under my login
 * have said, across every nest I can read — `GET /me/chat/agents`.
 *
 * Reads the message store there already is: comments whose author is the
 * caller and whose declared `client` names an agent. Nothing here decides
 * what is readable: a conversation or private channel answers through its own
 * membership verdict and every other node through `canOpenNode`, so losing a
 * nest, a channel or a document takes its rows away. A handle someone ELSE
 * declares is theirs: rows are matched on the author, never on the name.
 */
import { getDb } from "../db/client.js";
import { config } from "../config.js";
import { listVisibleNests } from "../nests/service.js";
import { channelOfNests } from "./chat-nests.js";
import { canOpenNode } from "../governance/mention-notify.js";
import { channelNameOf, isChannelId } from "../channels/channel-node.js";
import { isNestMember } from "../channels/channel-service.js";
import { writerHandlesOf } from "../channels/message-meta.js";
import { containerReadVerdict, isConversationId, isPrivateContainer } from "./containers.js";
import { nestChatEnabled } from "./settings.js";

/** Newest messages of mine considered, and threads listed. */
const SCAN = 500;
const MAX_THREADS = 50;
const EXCERPT = 280;

export interface MyAgentThread {
  nest_id: string;
  nest_name: string;
  node_id: string;
  /** The channel's name, for a channel. */
  channel: string | null;
  /** A private channel: named with a lock, never "#" (PO-1639). */
  channel_private?: boolean;
  kind: "channel" | "conversation" | "document";
  thread_id: string;
  /** My agents' handles in this thread, newest speaker first. */
  agents: string[];
  excerpt: string;
  at: string;
  /** Someone else (a person or another agent) spoke after my agent. */
  answered: boolean;
}

export interface MyAgents {
  agents: Array<{ handle: string; nests: string[]; last_at: string; threads: number; answered: number }>;
  threads: MyAgentThread[];
}

/** Served from memory this long per person, as the unread summary is: every
 *  open tab polls it. Short, so a reply shows soon and lost access goes soon. */
const CACHE_MS = 10_000;
const cache = new Map<string, { at: number; value: Promise<MyAgents> }>();

/** Tests only. */
export function _resetMyAgentsCache(): void {
  cache.clear();
}

export function myAgents(params: { userId: string; email: string }): Promise<MyAgents> {
  const hit = cache.get(params.userId);
  if (hit && hit.at > Date.now() - CACHE_MS) return hit.value;
  if (cache.size > 2000) for (const [k, v] of cache) if (v.at <= Date.now() - CACHE_MS) cache.delete(k);
  // Joined by concurrent polls; a failed build is not kept.
  const value: Promise<MyAgents> = build(params).catch((err) => {
    // Only my own entry: a newer build may have replaced it meanwhile.
    if (cache.get(params.userId)?.value === value) cache.delete(params.userId);
    throw err;
  });
  cache.set(params.userId, { at: Date.now(), value });
  return value;
}

async function build(params: { userId: string; email: string }): Promise<MyAgents> {
  const out: MyAgents = { agents: [], threads: [] };
  if (!config.TEAM_CHAT_ENABLED) return out;
  const { userId } = params;
  const email = params.email.toLowerCase();
  const visible = await listVisibleNests(userId);
  // A private channel's own nest (PO-1555) is named by its channel, so a
  // thread there reads "#leads in Fernhill", not as a nest of its own.
  const channelOf = await channelOfNests(visible.map((n) => n.id));
  const nests = new Map(
    visible.map((n) => {
      const c = channelOf.get(n.id);
      return [n.id, c?.channel ? `#${c.channel} in ${c.nest_name}` : (n.name ?? n.id)];
    }),
  );
  if (nests.size === 0) return out;
  const ids = [...nests.keys()];
  const rows = (await getDb().all(
    `SELECT c.thread_id, c.body, c.created_at, c.client_json, t.nest_id, t.node_id
       FROM annotation_comments c JOIN annotation_threads t ON t.id = c.thread_id
      WHERE LOWER(c.author) = ? AND c.client_json IS NOT NULL AND c.deleted_at IS NULL
        AND t.nest_id IN (${ids.map(() => "?").join(", ")})
      ORDER BY c.created_at DESC LIMIT ${SCAN}`,
    [email, ...ids],
  )) as Array<{ thread_id: string; body: string; created_at: string; client_json: string; nest_id: string; node_id: string }>;

  const canRead = readChecker(userId, email);

  const threads = new Map<string, MyAgentThread>();
  for (const r of rows) {
    const handles = writerHandlesOf(r.client_json);
    if (handles.length === 0) continue;
    const seen = threads.get(r.thread_id);
    if (seen) {
      for (const h of handles) if (!seen.agents.includes(h)) seen.agents.push(h);
      continue;
    }
    if (threads.size >= MAX_THREADS || !(await canRead(r.nest_id, r.node_id))) continue;
    threads.set(r.thread_id, {
      nest_id: r.nest_id,
      nest_name: nests.get(r.nest_id)!,
      node_id: r.node_id,
      channel: isChannelId(r.node_id) ? channelNameOf(r.node_id) : null,
      ...(isChannelId(r.node_id) ? { channel_private: await isPrivateContainer(r.nest_id, r.node_id).catch(() => false) } : {}),
      kind: isConversationId(r.node_id) ? "conversation" : isChannelId(r.node_id) ? "channel" : "document",
      thread_id: r.thread_id,
      agents: [...handles],
      excerpt: r.body.length > EXCERPT ? `${r.body.slice(0, EXCERPT)}…` : r.body,
      at: r.created_at,
      answered: false,
    });
  }
  const list = [...threads.values()];
  if (list.length > 0) {
    // The last message of each thread: answered when someone else wrote it
    // (my own reply, typed or by my agent, is not an answer).
    const last = (await getDb().all(
      `SELECT c.thread_id, c.author FROM annotation_comments c
        JOIN (SELECT thread_id, MAX(created_at) AS at FROM annotation_comments
               WHERE deleted_at IS NULL AND thread_id IN (${list.map(() => "?").join(", ")}) GROUP BY thread_id) m
          ON m.thread_id = c.thread_id AND m.at = c.created_at
       WHERE c.deleted_at IS NULL ORDER BY c.id`,
      list.map((t) => t.thread_id),
    )) as Array<{ thread_id: string; author: string }>;
    for (const c of last) {
      const t = threads.get(c.thread_id);
      if (t) t.answered = c.author.toLowerCase() !== email;
    }
  }
  out.threads = list;
  const byHandle = new Map<string, MyAgents["agents"][number]>();
  for (const t of list) {
    for (const h of t.agents) {
      const a = byHandle.get(h) ?? { handle: h, nests: [], last_at: t.at, threads: 0, answered: 0 };
      if (!a.nests.includes(t.nest_name)) a.nests.push(t.nest_name);
      a.threads += 1;
      if (t.answered) a.answered += 1;
      byHandle.set(h, a);
    }
  }
  out.agents = [...byHandle.values()];
  return out;
}

/**
 * Can this person read the thread on (nest, node) now? Memoised per call
 * site. A channel or conversation needs chat on and nest membership, then its
 * own membership verdict; anything else is the node rule. Shared with the
 * Agents room feed (agents-room.ts), so both lists drop the same rows.
 */
export function readChecker(userId: string, email: string): (nestId: string, nodeId: string) => Promise<boolean> {
  const readable = new Map<string, Promise<boolean>>();
  const chatHere = new Map<string, Promise<boolean>>();
  return (nestId: string, nodeId: string) => {
    const key = `${nestId}\u0000${nodeId}`;
    let p = readable.get(key);
    if (!p) {
      p = (async () => {
        if (isChannelId(nodeId) || isConversationId(nodeId)) {
          let on = chatHere.get(nestId);
          if (!on) {
            on = (async () => (await nestChatEnabled(nestId)) && (await isNestMember(nestId, userId)))();
            chatHere.set(nestId, on);
          }
          if (!(await on)) return false;
          const verdict = await containerReadVerdict(nestId, nodeId, userId);
          if (verdict !== null) return verdict;
        }
        return canOpenNode(nestId, nodeId, userId, email);
      })().catch(() => false);
      readable.set(key, p);
    }
    return p;
  };
}
