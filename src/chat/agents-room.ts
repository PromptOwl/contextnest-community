/**
 * The Agents room (PO-1655): where agents work with each other and people
 * watch, steer and invite them.
 *
 *   the room     each nest's `#agents-room` channel: an ordinary channel (posting,
 *                threads, members, access are the channel's), made with the
 *                ordinary channel create by someone who may create channels.
 *   the feed     agent threads — in the room or any channel, conversation or
 *                document thread an agent took part in — across every nest
 *                this person can read, or one: who asked, which agents, who
 *                handed to whom, how many steps, and the live runs (runs.ts).
 *                The same readability check as My agents (readChecker): a
 *                thread in a place they can't read is not counted, named or
 *                hinted at.

 * A query over what the server already stores (annotation comments and their
 * marks), plus the live runs; nothing is stored here.
 */
import { getDb } from "../db/client.js";
import { config } from "../config.js";
import { listVisibleNests } from "../nests/service.js";
import { canCreateInNest } from "../governance/stewardship-service.js";
import { deserializeClient } from "../shared/client-metadata.js";
import { channelNameOf, isChannelId, readChannelDoc } from "../channels/channel-node.js";
import { channelIdFor, isNestMember } from "../channels/channel-service.js";
import { displayNames, namedActor, normHandle } from "../channels/message-meta.js";
import { parseAgentPrincipalEmail } from "../agents/principals.js";
import { effectiveHootieBrand } from "../hootie/brand.js";
import { HOOTIE_HANDLE } from "../agents/reserved.js";
import { agentRuns, type AgentRunView } from "../agents/runs.js";
import { controlHealth, type NestHealth } from "./control-health.js";
import { readChecker } from "./my-agents.js";
import { isConversationId, privateFlags } from "./containers.js";
import { nestChatEnabled } from "./settings.js";

/** `agents` itself is reserved (nodes/channels/agents.md reads as an AGENTS.md). */
export const AGENTS_ROOM = "agents-room";
/** Newest agent messages scanned, and threads listed. */
const SCAN = 1000;
const MAX_THREADS = 40;
const EXCERPT = 280;

export interface RoomThread {
  nest_id: string;
  nest_name: string;
  node_id: string;
  channel: string | null;
  /** A private channel is named without "#" (channelLabel, PO-1639). */
  channel_private?: boolean;
  kind: "channel" | "conversation" | "document";
  thread_id: string;
  /** Who started the thread (a display name) and what they asked. */
  asked_by: string;
  task: string;
  /** The agents that spoke, first speaker first. */
  agents: Array<{ handle: string; name: string }>;
  /** Agent-to-agent handoffs in the thread, in order. */
  handoffs: Array<{ from: string; to: string; note: string | null; status: string }>;
  /** Tool calls the agents' posted answers recorded. */
  steps: number;
  /** Agents the back-and-forth limit held back. */
  paused: string[];
  /** Live or recent runs in the thread (runs.ts). */
  runs: AgentRunView[];
  status: "working" | "done" | "paused" | "stopped";
  last_at: string;
}

export interface RoomInfo {
  nest_id: string;
  nest_name: string;
  /** The room exists: open it as the channel `agents`. */
  exists: boolean;
  /** This person may make it (a nest writer). */
  can_create: boolean;
}

export interface AgentsRoomView {
  rooms: RoomInfo[];
  threads: RoomThread[];
  /** My own runs with no thread (Hootie's subagents on Home), newest first. */
  runs: AgentRunView[];
  /** The Control room, live (PO-1666): keep-current agents per nest; only nests I own or administer. */
  health: NestHealth[];
}

const excerpt = (s: string) => {
  const flat = String(s ?? "").replace(/\s+/g, " ").trim();
  return flat.length > EXCERPT ? `${flat.slice(0, EXCERPT)}…` : flat;
};

/** The room, the threads and the runs, across this person's nests or in one. */
export async function agentsRoom(params: { userId: string; email: string; nestId?: string | null }): Promise<AgentsRoomView> {
  const out: AgentsRoomView = { rooms: [], threads: [], runs: [], health: [] };
  if (!config.TEAM_CHAT_ENABLED) return out;
  const { userId } = params;
  const email = params.email.toLowerCase();
  const visible = await listVisibleNests(userId);
  const nests = new Map<string, string>();
  for (const n of visible) {
    if (params.nestId && n.id !== params.nestId) continue;
    if (!(await nestChatEnabled(n.id)) || !(await isNestMember(n.id, userId))) continue;
    nests.set(n.id, n.name ?? n.id);
  }
  // A nest that is not theirs (or has no chat) reads as no agent work: the same empty answer as a quiet nest.
  if (params.nestId && !nests.has(params.nestId)) return out;
  if (nests.size === 0) return out;

  for (const [id, name] of nests) {
    const health = await controlHealth(id, name, { userId, email });
    if (health?.agents.length) out.health.push(health);
    out.rooms.push({ nest_id: id, nest_name: name, exists: !!(await readChannelDoc(id, channelIdFor(AGENTS_ROOM))), can_create: await canCreateInNest(id, email).catch(() => false) });
  }

  const ids = [...nests.keys()];
  // A run is a thread: a thread an agent is working in (or was stopped in)
  // before it posted anything is in the feed too.
  const byNest = new Map<string, AgentRunView[]>();
  for (const id of ids) byNest.set(id, await agentRuns.list({ nestId: id, userId, userEmail: email }));
  const runThreads = [...new Set([...byNest.values()].flat().map((r) => r.thread_id).filter((t): t is string => !!t))].slice(0, MAX_THREADS);
  const rows = (await getDb().all(
    `SELECT c.id, c.thread_id, c.author, c.body, c.created_at, c.client_json, t.nest_id, t.node_id
       FROM annotation_comments c JOIN annotation_threads t ON t.id = c.thread_id
      WHERE c.deleted_at IS NULL AND (c.author = ? OR c.client_json LIKE '%"agent"%' OR c.client_json LIKE '%"wake_paused"%'${runThreads.length ? ` OR c.thread_id IN (${runThreads.map(() => "?").join(", ")})` : ""})
        AND t.nest_id IN (${ids.map(() => "?").join(", ")})
      ORDER BY c.created_at DESC LIMIT ${SCAN}`,
    [HOOTIE_HANDLE, ...runThreads, ...ids],
  )) as Array<{ id: string; thread_id: string; author: string; body: string; created_at: string; client_json: string | null; nest_id: string; node_id: string }>;

  const canRead = readChecker(userId, email);
  const threads = new Map<string, RoomThread & { _rows: typeof rows }>();
  for (const r of rows) {
    const t = threads.get(r.thread_id);
    if (t) {
      t._rows.push(r);
      continue;
    }
    if (threads.size >= MAX_THREADS || !(await canRead(r.nest_id, r.node_id))) continue;
    threads.set(r.thread_id, {
      nest_id: r.nest_id,
      nest_name: nests.get(r.nest_id)!,
      node_id: r.node_id,
      channel: isChannelId(r.node_id) ? channelNameOf(r.node_id) : null,
      kind: isConversationId(r.node_id) ? "conversation" : isChannelId(r.node_id) ? "channel" : "document",
      thread_id: r.thread_id,
      asked_by: "",
      task: "",
      agents: [],
      handoffs: [],
      steps: 0,
      paused: [],
      runs: [],
      status: "done",
      last_at: r.created_at,
      _rows: [r],
    });
  }
  if (threads.size === 0) {
    out.runs = agentRuns.helpers(userId).filter((r) => !r.nest_id || nests.has(r.nest_id));
    return out;
  }

  // Each thread's first message: who asked, and what.
  const list = [...threads.values()];
  const isPrivate = await privateFlags(list.filter((t) => t.channel).map((t) => `${t.nest_id}\u0000${t.node_id}`));
  for (const t of list) if (isPrivate.get(`${t.nest_id}\u0000${t.node_id}`)) t.channel_private = true;
  const firsts = (await getDb().all(
    `SELECT c.thread_id, c.author, c.body, c.client_json FROM annotation_comments c
      JOIN (SELECT thread_id, MIN(created_at) AS at FROM annotation_comments
             WHERE thread_id IN (${list.map(() => "?").join(", ")}) GROUP BY thread_id) m
        ON m.thread_id = c.thread_id AND m.at = c.created_at`,
    list.map((t) => t.thread_id),
  )) as Array<{ thread_id: string; author: string; body: string; client_json: string | null }>;
  const names = await displayNames([...firsts.map((f) => f.author), ...rows.map((r) => String((deserializeClient(r.client_json) as any)?.for ?? "")).filter(Boolean)]);
  for (const f of firsts) {
    const t = threads.get(f.thread_id);
    if (!t) continue;
    const { actor } = await namedActor(f.author, deserializeClient(f.client_json), names);
    t.asked_by = actor.label;
    t.task = excerpt(f.body);
  }

  for (const t of list) {
    for (const r of [...t._rows].reverse()) {
      const client = (deserializeClient(r.client_json) ?? {}) as Record<string, any>;
      // An agent spoke: Hootie, a declared agent, or a hired agent's own identity — never a person's key label.
      const handle = r.author === HOOTIE_HANDLE ? HOOTIE_HANDLE : normHandle(client.agent) || parseAgentPrincipalEmail(r.author)?.handle || "";
      if (handle && !t.agents.some((a) => a.handle === handle)) {
        const name = handle === HOOTIE_HANDLE ? effectiveHootieBrand().name : typeof client.agent_name === "string" ? client.agent_name : handle;
        t.agents.push({ handle, name });
      }
      if (Array.isArray(client.steps)) t.steps += client.steps.length;
      if (Array.isArray(client.wake_paused)) for (const h of client.wake_paused) if (typeof h === "string" && !t.paused.includes(h)) t.paused.push(h);
      const h = client.handoff;
      if (h && typeof h === "object" && h.to_kind === "agent") t.handoffs.push({ from: String(h.from ?? ""), to: String(h.to ?? ""), note: typeof h.note === "string" ? h.note : null, status: String(h.status ?? "open") });
    }
  }

  for (const t of list) {
    t.runs = (byNest.get(t.nest_id) ?? []).filter((r) => r.thread_id === t.thread_id);
    t.status = t.runs.some((r) => r.status === "running")
      ? "working"
      : t.runs[0]?.status === "stopped"
        ? "stopped"
        : t.paused.length || t.runs[0]?.status === "paused"
          ? "paused"
          : "done";
    const { _rows, ...rest } = t;
    void _rows;
    out.threads.push(rest);
  }
  out.threads.sort((a, b) => Number(b.status === "working") - Number(a.status === "working") || b.last_at.localeCompare(a.last_at));
  out.runs = agentRuns.helpers(userId).filter((r) => !r.nest_id || nests.has(r.nest_id));
  return out;
}
