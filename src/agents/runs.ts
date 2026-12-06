/**
 * Agent runs (Agents room, PO-1655): what an in-house agent is doing right
 * now, step by step, so people can watch, stop and redirect it.
 *
 * A run is one agent turn: Hootie answering in a thread, a nest agent
 * document answering (crew.ts), or a subagent that Hootie's task tool spins
 * (the hook below). It lives in this process's memory, like Hootie's
 * proposals: live state only. When the run ends, its steps are written onto
 * the message the agent posts (`steps` in the stored attribution), so the
 * thread keeps the trace after a restart.
 *
 * Steps are the loop's `status` events: the tool's name and the server's own
 * status copy (never model text, never a result), plus the node the person
 * was shown. So a step names nothing its asker could not read.
 *
 * Who sees a run: a run in a channel or conversation is seen by whoever may
 * read that container now (the same verdict a thread read uses); a run with
 * no container (a Home subagent) by its asker only. Everyone else gets the
 * same "not found" as for a run that does not exist.
 *
 * Who may stop one: its asker, or anyone who may post in its container.
 *
 * Events: `agent.run { conversation, run, status }` on the chat bus, pointers
 * only; the client re-reads runs under its own access.
 *
 * Subagent runs are NOT tracked here: they are the task tool's own run
 * records (hootie-apps, `SubagentRun`: run id, parent turn, steps, result).
 * This module only READS them, through one seam (`setSubagentRunSource`),
 * for the asker alone. No second bus, no copy.
 */
import { randomUUID } from "node:crypto";
import { getDb } from "../db/client.js";
import { canOpenNode } from "../governance/mention-notify.js";
import { NotFoundError } from "../shared/errors.js";
import { deserializeClient, serializeClient } from "../shared/client-metadata.js";
import { emitChatEvent } from "../chat/events.js";
import { containerReadVerdict } from "../chat/containers.js";

export type RunStatus = "running" | "done" | "stopped" | "failed" | "paused";

export interface RunStep {
  tool: string;
  /** The server's status line for the call (fixed copy plus names the asker can read). */
  text: string;
  node?: { id: string; title: string } | null;
  at: string;
}

export interface AgentRunView {
  id: string;
  nest_id: string;
  /** The channel or conversation node id; null for a Home subagent. */
  container: string | null;
  thread_id: string | null;
  agent: string;
  agent_name: string;
  /** The agent that handed this run its task, when one did. */
  from: string | null;
  /** The run that spawned this one (a subagent), when one did. */
  parent: string | null;
  asked_by: string;
  status: RunStatus;
  steps: RunStep[];
  started_at: string;
  ended_at: string | null;
  /** Who stopped it (a display name), when someone did. */
  stopped_by: string | null;
  /** The message the agent posted at the end, when it posted one. */
  message_id: string | null;
}

interface Run extends AgentRunView {
  askedByUserId: string;
  cancel: AbortController;
}

/** Steps kept per run; a run that calls more keeps the latest. */
export const MAX_STEPS = 40;
/** Finished runs kept for the room (newest), and how long. */
const KEEP_FINISHED = 300;
const KEEP_MS = 6 * 60 * 60_000;

const runs = new Map<string, Run>();

function view(r: Run): AgentRunView {
  const { askedByUserId: _u, cancel: _c, ...rest } = r;
  return { ...rest, steps: [...rest.steps] };
}

function emit(r: Run): void {
  emitChatEvent(r.nest_id, { type: "agent.run", ...(r.container ? { conversation: r.container } : {}), run: r.id, status: r.status }, r.container ? {} : { only: r.askedByUserId });
}

function prune(): void {
  const cutoff = Date.now() - KEEP_MS;
  const finished = [...runs.values()].filter((r) => r.status !== "running").sort((a, b) => (a.ended_at ?? "").localeCompare(b.ended_at ?? ""));
  for (const r of finished) if (Date.parse(r.ended_at ?? r.started_at) < cutoff) runs.delete(r.id);
  const left = finished.filter((r) => runs.has(r.id));
  for (const r of left.slice(0, Math.max(0, left.length - KEEP_FINISHED))) runs.delete(r.id);
}

export interface RunHandle {
  id: string;
  /** Aborts when someone stops the run. */
  signal: AbortSignal;
  step(s: { tool: string; text: string; node?: { id: string; title: string } | null }): void;
  /** End the run. A run someone stopped stays "stopped". */
  finish(status: Exclude<RunStatus, "running">, messageId?: string | null): AgentRunView;
  steps(): RunStep[];
  stopped(): boolean;
}

export interface StartRun {
  nestId: string;
  container: string | null;
  threadId: string | null;
  agent: string;
  agentName: string;
  askedBy: { userId: string; email: string };
  from?: string | null;
  parent?: string | null;
}

function start(p: StartRun): RunHandle {
  prune();
  const r: Run = {
    id: randomUUID(),
    nest_id: p.nestId,
    container: p.container,
    thread_id: p.threadId,
    agent: p.agent,
    agent_name: p.agentName,
    from: p.from ?? null,
    parent: p.parent ?? null,
    asked_by: p.askedBy.email.toLowerCase(),
    askedByUserId: p.askedBy.userId,
    status: "running",
    steps: [],
    started_at: new Date().toISOString(),
    ended_at: null,
    stopped_by: null,
    message_id: null,
    cancel: new AbortController(),
  };
  runs.set(r.id, r);
  emit(r);
  return {
    id: r.id,
    signal: r.cancel.signal,
    step(s) {
      if (r.status !== "running") return;
      r.steps.push({ tool: s.tool, text: String(s.text ?? "").slice(0, 200), ...(s.node ? { node: s.node } : {}), at: new Date().toISOString() });
      if (r.steps.length > MAX_STEPS) r.steps.splice(0, r.steps.length - MAX_STEPS);
      emit(r);
    },
    finish(status, messageId) {
      if (r.status === "running") r.status = status;
      r.ended_at ??= new Date().toISOString();
      if (messageId) r.message_id = messageId;
      emit(r);
      return view(r);
    },
    steps: () => [...r.steps],
    stopped: () => r.status === "stopped",
  };
}

/** A paused agent: the back-and-forth limit held it, so it never ran. */
function paused(p: StartRun): AgentRunView {
  const h = start(p);
  return h.finish("paused");
}

export interface RunViewer {
  nestId: string;
  userId: string;
  userEmail: string;
}

async function maySee(r: Run, who: RunViewer): Promise<boolean> {
  if (r.nest_id !== who.nestId) return false;
  if (!r.container) return r.askedByUserId === who.userId;
  const { isNestMember } = await import("../channels/channel-service.js");
  if (!(await isNestMember(r.nest_id, who.userId))) return false;
  const verdict = await containerReadVerdict(r.nest_id, r.container, who.userId);
  if (verdict !== null) return verdict;
  return canOpenNode(r.nest_id, r.container, who.userId, who.userEmail).catch(() => false);
}

/** The runs this viewer may see in their nest, newest first; one thread's when `threadId` is given. */
async function list(who: RunViewer, filter: { threadId?: string | null; container?: string | null } = {}): Promise<AgentRunView[]> {
  const out: AgentRunView[] = [];
  const memo = new Map<string, boolean>();
  for (const r of [...runs.values()].reverse()) {
    if (r.nest_id !== who.nestId) continue;
    if (filter.threadId && r.thread_id !== filter.threadId) continue;
    if (filter.container && r.container !== filter.container) continue;
    const key = r.container ?? `home:${r.askedByUserId}`;
    let ok = memo.get(key);
    if (ok === undefined) {
      ok = await maySee(r, who).catch(() => false);
      memo.set(key, ok);
    }
    if (ok) out.push(view(r));
  }
  // The asker's own subagent runs (Home), when no container or thread narrows the list.
  if (!filter.threadId && !filter.container) out.push(...(await subagentRuns(who)));
  return out;
}

/** Stop a running run: its asker, or anyone who may post where it runs. NotFound for anyone who can't see it. */
async function stopRun(who: RunViewer, runId: string, byName: string): Promise<AgentRunView> {
  const r = runs.get(String(runId ?? ""));
  if (!r || !(await maySee(r, who))) throw new NotFoundError("Run not found");
  if (r.askedByUserId !== who.userId) {
    if (!r.container) throw new NotFoundError("Run not found");
    const { channelPostRefusal } = await import("../channels/channel-service.js");
    const refusal = await channelPostRefusal(r.nest_id, r.container, who.userId, who.userEmail);
    if (refusal) throw new NotFoundError("Run not found");
  }
  if (r.status === "running") {
    r.status = "stopped";
    r.stopped_by = byName;
    r.ended_at = new Date().toISOString();
    r.cancel.abort();
    emit(r);
  }
  return view(r);
}

/** Stop every agent working in this thread (a run is a thread's work). NotFound when none is visible to this viewer. */
async function stopThread(who: RunViewer, threadId: string, byName: string): Promise<number> {
  const live = [...runs.values()].filter((r) => r.thread_id === threadId && r.nest_id === who.nestId && r.status === "running");
  let n = 0;
  for (const r of live) {
    await stopRun(who, r.id, byName);
    n++;
  }
  if (n === 0 && !(await list(who, { threadId })).length) throw new NotFoundError("Not found");
  return n;
}

// ─── Subagent runs: read from the task tool's run record ────────────────

/** The task tool's run record (hootie-apps `SubagentRun`), as far as the room reads it. */
export interface SubagentRunRecord {
  run_id: string;
  parent_turn_id: string;
  user_id: string;
  agent: { nest_id: string; nest_name: string; id: string; title: string };
  started_at: string;
  steps: Array<{ tool: string; text: string; at: string }>;
  status: "running" | "done" | "failed";
  result: string | null;
}

/** This person's subagent runs, newest first. Installed by the task tool's module. */
export type SubagentRunSource = (userId: string) => SubagentRunRecord[] | Promise<SubagentRunRecord[]>;
let subagentSource: SubagentRunSource | null = null;

/** Install (or clear) the reader of the task tool's run records. */
export function setSubagentRunSource(fn: SubagentRunSource | null): void {
  subagentSource = fn;
}

/** This viewer's own subagent runs in their nest, as room runs (container null: the asker only). */
async function subagentRuns(who: RunViewer): Promise<AgentRunView[]> {
  if (!subagentSource) return [];
  const records = await Promise.resolve(subagentSource(who.userId)).catch(() => []);
  return records
    .filter((r) => r.user_id === who.userId && r.agent.nest_id === who.nestId)
    .map((r) => ({
      id: r.run_id,
      nest_id: r.agent.nest_id,
      container: null,
      thread_id: null,
      agent: r.agent.id.split("/").pop() ?? r.agent.id,
      agent_name: r.agent.title,
      from: "hootie",
      parent: r.parent_turn_id,
      asked_by: who.userEmail.toLowerCase(),
      status: r.status,
      steps: r.steps.slice(-MAX_STEPS).map((s) => ({ tool: s.tool, text: String(s.text).slice(0, 200), at: s.at })),
      started_at: r.started_at,
      ended_at: r.status === "running" ? null : r.started_at,
      stopped_by: null,
      message_id: null,
    }));
}

export const agentRuns = { start, paused, list, stopThread };

// ─── Marks on a posted message ───────────────────────────────────────────

/**
 * Merge server-only marks into a message's stored attribution (`steps`,
 * `run`, `wake_paused`) and tell the container's readers it changed. Server
 * keys only (agents/reserved.ts SERVER_CLIENT_KEYS); never a caller's.
 */
export async function markMessage(nestId: string, nodeId: string, threadId: string, messageId: string, marks: Record<string, unknown>): Promise<void> {
  const db = getDb();
  const row = (await db.get(
    `SELECT c.client_json FROM annotation_comments c JOIN annotation_threads t ON t.id = c.thread_id
      WHERE c.id = ? AND c.thread_id = ? AND t.nest_id = ? AND t.node_id = ?`,
    [messageId, threadId, nestId, nodeId],
  )) as { client_json: string | null } | undefined;
  if (!row) return;
  const client = { ...((deserializeClient(row.client_json) as Record<string, unknown> | undefined) ?? {}), ...marks };
  await db.run("UPDATE annotation_comments SET client_json = ? WHERE id = ?", [serializeClient(client as never), messageId]);
  emitChatEvent(nestId, { type: "message.changed", conversation: nodeId, thread_id: threadId, message_id: messageId, change: "agent" });
}

/** A step as stored on a message: bounded, server copy only. */
export function storedSteps(steps: RunStep[]): RunStep[] {
  return steps.slice(-MAX_STEPS).map((s) => ({ tool: s.tool, text: s.text, ...(s.node ? { node: { id: s.node.id, title: s.node.title } } : {}), at: s.at }));
}
