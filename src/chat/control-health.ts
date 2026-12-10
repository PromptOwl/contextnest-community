/**
 * The Control room, live in the Agents room (PO-1666): a nest's keep-current
 * (metacognition) agents and their health, for its owners and admins only.
 *
 * Read-only and computed on read from what the Control room already keeps:
 * the metacognition store (who, switched on or off), agent stats over the
 * workflow plane's `runs` + `run_steps` (outcomes, cost, last error), the
 * schedules rows (next run) and the decision-ledger rollups (proposals
 * waiting for review). Nothing is copied, nothing is timed, no model is
 * called. Acting on an agent (pause, run now, reschedule) is Hootie's tool
 * documents over the existing ops, through the person's confirm card; or the
 * Control room itself.
 *
 * Anyone below owner/admin gets null: not "0 agents", nothing, the same as
 * the Control room's own routes.
 */
import { getDb } from "../db/client.js";
import { canOpenNode } from "../governance/mention-notify.js";

export type AgentState = "running" | "paused" | "failing" | "idle";

export interface KeepCurrentRun {
  id: string;
  outcome: string;
  started_at: string;
  proposals: number;
  error: string | null;
  /** The run's steps (run_steps), as short lines; a node the viewer can't open is not named. */
  steps: string[];
}

export interface KeepCurrentAgent {
  node_id: string;
  name: string;
  state: AgentState;
  last_run_at: string | null;
  next_run_at: string | null;
  every_minutes: number | null;
  last_error: string | null;
  runs_7d: number;
  cost_usd_7d: number;
  waiting: number;
  runs: KeepCurrentRun[];
}

export interface NestHealth {
  nest_id: string;
  nest_name: string;
  running: number;
  paused: number;
  failing: number;
  next_run_at: string | null;
  cost_usd_7d: number;
  waiting: number;
  /** Manual starts allowed per agent per hour (the server's limit). */
  starts_per_hour: number;
  agents: KeepCurrentAgent[];
}

const RUNS_SHOWN = 3;
const STEPS_SHOWN = 12;

const words = (s: string) => s.replace(/_/g, " ");

async function stepLines(nestId: string, runId: string, viewer: { userId: string; email: string }): Promise<string[]> {
  const rows = (await getDb().all(
    `SELECT s.action, s.node_id, s.detail, n.title FROM run_steps s
       LEFT JOIN node_index n ON n.nest_id = ? AND n.node_id = s.node_id
      WHERE s.run_id = ? ORDER BY s.seq LIMIT ${STEPS_SHOWN}`,
    [nestId, runId],
  )) as Array<{ action: string; node_id: string | null; detail: string | null; title: string | null }>;
  const out: string[] = [];
  for (const r of rows) {
    let kind = r.action;
    try {
      const d = r.detail ? (JSON.parse(r.detail) as { kind?: unknown; tool?: unknown }) : null;
      if (typeof d?.kind === "string") kind = d.kind;
      else if (typeof d?.tool === "string") kind = d.tool;
    } catch {
      /* a step without readable detail is its action */
    }
    const named = r.node_id && (await canOpenNode(nestId, r.node_id, viewer.userId, viewer.email).catch(() => false)) ? `: ${r.title || r.node_id.split("/").pop()}` : "";
    // A model turn is the loop itself, not a step anyone needs to read.
    if (kind !== "turn") out.push(`${words(kind)}${named}`);
  }
  return out;
}

/** This nest's keep-current agents and their health, or null unless the viewer is its owner or admin (and the feature is on). */
export async function controlHealth(nestId: string, nestName: string, viewer: { userId: string; email: string }): Promise<NestHealth | null> {
  const { metacognitionEnabled, assertCanManageMetacognition } = await import("../metacognition/manage.js");
  if (!metacognitionEnabled()) return null;
  try {
    await assertCanManageMetacognition(nestId, viewer.userId);
  } catch {
    return null;
  }
  const [{ listAgents }, { agentStats }, { agentSchedule }, { rollups }, { nestScope }, { config }] = await Promise.all([
    import("../metacognition/store.js"),
    import("../metacognition/stats.js"),
    import("../workflow/schedule-routes.js"),
    import("../governance/rollup-service.js"),
    import("../governance/ledger-service.js"),
    import("../config.js"),
  ]);
  const agents = await listAgents(nestId);
  const waitingBy = new Map<string, number>();
  if (agents.length) {
    const r = await rollups(nestScope(nestId, viewer.userId, true, "admin"), { by: "agent" }, "").catch(() => null);
    for (const row of r?.rows ?? []) waitingBy.set(row.key, (waitingBy.get(row.key) ?? 0) + row.pending);
  }
  const out: KeepCurrentAgent[] = [];
  for (const a of agents) {
    const [stats, schedule] = await Promise.all([agentStats(nestId, a.node_id, { days: 7, limit: RUNS_SHOWN }), agentSchedule(nestId, a.node_id)]);
    const latest = stats.history[0];
    const state: AgentState = !a.enabled
      ? "paused"
      : latest?.outcome === "running"
        ? "running"
        : latest && (latest.outcome === "failed" || latest.outcome === "timeout")
          ? "failing"
          : "idle";
    out.push({
      node_id: a.node_id,
      name: a.persona.name,
      state,
      last_run_at: stats.last_run_at,
      next_run_at: a.enabled && schedule?.enabled ? schedule.next_due_at : null,
      every_minutes: schedule?.every_minutes ?? null,
      last_error: stats.last_error?.message ?? null,
      runs_7d: stats.runs.total,
      cost_usd_7d: stats.est_cost_usd,
      waiting: waitingBy.get(a.node_id) ?? 0,
      runs: await Promise.all(
        stats.history.slice(0, RUNS_SHOWN).map(async (h) => ({
          id: h.id,
          outcome: h.outcome,
          started_at: h.started_at,
          proposals: h.proposals,
          error: h.error,
          steps: await stepLines(nestId, h.id, viewer),
        })),
      ),
    });
  }
  const count = (s: AgentState) => out.filter((a) => a.state === s).length;
  const next = out.map((a) => a.next_run_at).filter((t): t is string => !!t).sort()[0] ?? null;
  return {
    nest_id: nestId,
    nest_name: nestName,
    running: count("running"),
    paused: count("paused"),
    failing: count("failing"),
    next_run_at: next,
    cost_usd_7d: Math.round(out.reduce((n, a) => n + a.cost_usd_7d, 0) * 100) / 100,
    waiting: out.reduce((n, a) => n + a.waiting, 0),
    starts_per_hour: config.METACOGNITION_STARTS_PER_HOUR,
    agents: out,
  };
}
