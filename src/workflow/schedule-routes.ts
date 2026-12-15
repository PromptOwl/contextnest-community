/**
 * Schedule CRUD — /nests/:nestId/schedules. One schedule per agent per nest
 * (the unique index enforces it): "create a run for this agent every N
 * minutes". The loop in scheduler.ts does the firing; these routes only
 * manage the rows. Feature-gated like the rest of the workflow plane.
 */
import { Hono } from "hono";
import { v4 as uuid } from "uuid";
import type { AuthEnv } from "../auth/middleware.js";
import { getDb } from "../db/client.js";
import { config } from "../config.js";
import { engineCache } from "../nodes/engine.js";
import { ValidationError, NotFoundError, ConflictError } from "../shared/errors.js";
import { resolveCallerEmail } from "../governance/access-guard.js";
import { assertSafeNodeId } from "../shared/node-id.js";
import { requireWorkflowPlane } from "./edge-type-routes.js";
import { agentsHiddenFrom, isMetacognitionAgent, requireMetacognitionAdmin } from "../metacognition/manage.js";
import { isTimeOfDay, isTimeZone, nextDueMs } from "./schedule-time.js";

const RUNNABLE_TYPES = ["agent", "skill"];
// 5 minutes to 7 days — below 5m a polling runner can't keep up anyway.
const MIN_EVERY = 5;
const MAX_EVERY = 7 * 24 * 60;

interface ScheduleRow {
  id: string;
  nest_id: string;
  agent_node: string;
  every_minutes: number;
  enabled: number;
  last_run_at: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  max_runs: number | null;
  runs_created: number;
  at_time: string | null;
  weekday: number | null;
  time_zone: string | null;
}

function toResponse(s: ScheduleRow) {
  return {
    id: s.id,
    agent_node: s.agent_node,
    every_minutes: s.every_minutes,
    at_time: s.at_time,
    weekday: s.weekday,
    time_zone: s.time_zone,
    enabled: !!s.enabled,
    last_run_at: s.last_run_at,
    // Derived, not stored: when the loop will next fire this schedule.
    next_due_at: s.enabled ? new Date(nextDueMs(s, Date.now())).toISOString() : null,
    max_runs: s.max_runs,
    runs_created: s.runs_created,
    created_by: s.created_by,
    created_at: s.created_at,
  };
}

/** null/undefined = run forever; otherwise a positive run count. */
function parseMaxRuns(v: unknown): number | null {
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > 10_000) {
    throw new ValidationError("max_runs must be a positive integer (or null for no bound)");
  }
  return n;
}

type TimeFields = { at_time: string | null; weekday: number | null; time_zone: string | null };

/**
 * at_time "HH:MM" + time_zone (IANA), optional weekday 0-6 (0 = Sunday).
 * at_time null clears the time of day; absent keys keep `current`.
 */
function parseTimeOfDay(b: Record<string, unknown>, current: TimeFields): TimeFields {
  const next: TimeFields = {
    at_time: b.at_time === undefined ? current.at_time : (b.at_time as string | null),
    weekday: b.weekday === undefined ? current.weekday : (b.weekday as number | null),
    time_zone: b.time_zone === undefined ? current.time_zone : (b.time_zone as string | null),
  };
  if (next.at_time === null) {
    // Only null clears the time of day; a day or zone without a time is a mistake, not a no-op.
    if ((b.weekday ?? null) !== null || (b.time_zone ?? null) !== null) {
      throw new ValidationError("weekday and time_zone need at_time");
    }
    return { at_time: null, weekday: null, time_zone: null };
  }
  if (typeof next.at_time !== "string" || !isTimeOfDay(next.at_time)) throw new ValidationError('at_time must be "HH:MM" (24-hour)');
  if (typeof next.time_zone !== "string" || !isTimeZone(next.time_zone)) throw new ValidationError("time_zone must be an IANA time zone, such as Europe/London");
  if (next.weekday !== null && !(Number.isInteger(next.weekday) && next.weekday >= 0 && next.weekday <= 6)) {
    throw new ValidationError("weekday must be 0 (Sunday) to 6 (Saturday), or null for every day");
  }
  return next;
}

function parseEvery(v: unknown): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < MIN_EVERY || n > MAX_EVERY) {
    throw new ValidationError(
      `every_minutes must be an integer between ${MIN_EVERY} and ${MAX_EVERY}`,
    );
  }
  return n;
}

/**
 * One agent's schedule, read or set by the agent's id (the MCP twin of these
 * routes for a metacognition agent, PO-1666). The caller has already passed
 * the owner/admin gate. Setting creates the row (every_minutes needed) or
 * patches it, with the same bounds and the same "re-enabling restarts the
 * count" rule as PATCH.
 */
export async function agentSchedule(nestId: string, agentNode: string): Promise<ReturnType<typeof toResponse> | null> {
  const row = (await getDb().get("SELECT * FROM schedules WHERE nest_id = ? AND agent_node = ?", [nestId, agentNode])) as ScheduleRow | undefined;
  return row ? toResponse(row) : null;
}

export async function setAgentSchedule(
  nestId: string,
  agentNode: string,
  patch: { every_minutes?: unknown; enabled?: unknown },
  by: string,
): Promise<ReturnType<typeof toResponse>> {
  // The same switch as the schedule routes (requireWorkflowPlane): off, nothing is scheduled.
  if (!config.FEATURE_WORKFLOW_PLANE) throw new ValidationError("Schedules are not turned on for this server (FEATURE_WORKFLOW_PLANE).");
  if (patch.enabled !== undefined && typeof patch.enabled !== "boolean") throw new ValidationError("enabled must be true or false");
  const db = getDb();
  const row = (await db.get("SELECT * FROM schedules WHERE nest_id = ? AND agent_node = ?", [nestId, agentNode])) as ScheduleRow | undefined;
  const now = new Date().toISOString();
  if (!row) {
    if (patch.every_minutes === undefined) throw new ValidationError("This agent has no schedule yet: give every_minutes to make one.");
    await db.run(
      `INSERT INTO schedules (id, nest_id, agent_node, every_minutes, enabled, last_run_at, max_runs, runs_created, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, NULL, NULL, 0, ?, ?, ?)`,
      [`sch_${uuid()}`, nestId, agentNode, parseEvery(patch.every_minutes), patch.enabled === false ? 0 : 1, by, now, now],
    );
  } else {
    const every = patch.every_minutes === undefined ? row.every_minutes : parseEvery(patch.every_minutes);
    const enabled = patch.enabled === undefined ? row.enabled : patch.enabled ? 1 : 0;
    const runsCreated = patch.enabled === true && !row.enabled ? 0 : row.runs_created;
    await db.run("UPDATE schedules SET every_minutes = ?, enabled = ?, runs_created = ?, updated_at = ? WHERE id = ?", [every, enabled, runsCreated, now, row.id]);
  }
  return (await agentSchedule(nestId, agentNode))!;
}

export const scheduleRoutes = new Hono<AuthEnv>();
// Per-route gating (not use("*")) — see the LinearRouter note in edge-routes.

// GET /nests/:nestId/schedules
scheduleRoutes.get("/", requireWorkflowPlane, async (c) => {
  const nestId = c.req.param("nestId")!;
  const rows = (await getDb().all(
    "SELECT * FROM schedules WHERE nest_id = ? ORDER BY created_at",
    [nestId],
  )) as ScheduleRow[];
  // A keep-current agent's schedule is the owner's and admins' (PO-1725).
  const hidden = await agentsHiddenFrom(nestId, c.get("nestPermission"));
  const shown = rows.filter((row) => !hidden.has(row.agent_node));
  return c.json({ count: shown.length, schedules: shown.map(toResponse) });
});

// POST /nests/:nestId/schedules { agent_node, every_minutes, enabled? }
scheduleRoutes.post("/", requireWorkflowPlane, async (c) => {
  const nestId = c.req.param("nestId")!;
  const body = await c.req.json<Record<string, unknown>>();
  const agentRaw = typeof body.agent_node === "string" ? body.agent_node.trim() : "";
  if (!agentRaw) throw new ValidationError("agent_node is required");
  const agentNode = assertSafeNodeId(agentRaw);
  const every = parseEvery(body.every_minutes);
  const maxRuns = parseMaxRuns(body.max_runs);
  const tod = parseTimeOfDay(body, { at_time: null, weekday: null, time_zone: null });

  // Same runnability contract as the manual trigger.
  const { storage } = await engineCache.get(nestId);
  let doc;
  try {
    doc = await storage.readDocument(agentNode);
  } catch {
    throw new NotFoundError(`Agent node not found: ${agentNode}`);
  }
  const nodeType = doc.frontmatter.type || "document";
  if (!RUNNABLE_TYPES.includes(nodeType)) {
    throw new ValidationError(
      `"${agentNode}" is type "${nodeType}" — only agent/skill nodes are schedulable`,
    );
  }

  // A metacognition agent run on a schedule spends a key on its own: setting
  // that up is owner/admin, like everything else about the agent.
  if (await isMetacognitionAgent(nestId, agentNode)) requireMetacognitionAdmin(c.get("nestPermission"));

  const db = getDb();
  const existing = await db.get(
    "SELECT id FROM schedules WHERE nest_id = ? AND agent_node = ?",
    [nestId, agentNode],
  );
  if (existing) {
    throw new ConflictError(
      "This agent already has a schedule — edit or delete it instead",
    );
  }

  const now = new Date().toISOString();
  const id = `sch_${uuid()}`;
  await db.run(
    `INSERT INTO schedules (id, nest_id, agent_node, every_minutes, enabled, last_run_at, max_runs, runs_created, at_time, weekday, time_zone, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, NULL, ?, 0, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      nestId,
      agentNode,
      every,
      body.enabled === false ? 0 : 1,
      maxRuns,
      tod.at_time,
      tod.weekday,
      tod.time_zone,
      await resolveCallerEmail(c.get("userId")),
      now,
      now,
    ],
  );
  const row = (await db.get("SELECT * FROM schedules WHERE id = ?", [id])) as ScheduleRow;
  return c.json({ schedule: toResponse(row) }, 201);
});

// PATCH /nests/:nestId/schedules/:id { every_minutes?, enabled? }
scheduleRoutes.patch("/:id", requireWorkflowPlane, async (c) => {
  const nestId = c.req.param("nestId")!;
  const id = c.req.param("id")!;
  const body = await c.req.json<Record<string, unknown>>();

  const db = getDb();
  const row = (await db.get(
    "SELECT * FROM schedules WHERE id = ? AND nest_id = ?",
    [id, nestId],
  )) as ScheduleRow | undefined;
  // Retuning or switching on a keep-current agent's schedule is owner/admin;
  // to anyone else it isn't there (PO-1725).
  if (!row || (await agentsHiddenFrom(nestId, c.get("nestPermission"))).has(row.agent_node)) {
    throw new NotFoundError("Schedule not found");
  }

  const every =
    body.every_minutes === undefined ? row.every_minutes : parseEvery(body.every_minutes);
  const enabled =
    body.enabled === undefined ? row.enabled : body.enabled ? 1 : 0;
  const maxRuns =
    body.max_runs === undefined ? row.max_runs : parseMaxRuns(body.max_runs);
  // Re-enabling or raising the bound restarts the count — "10 more from now".
  const runsCreated =
    body.max_runs !== undefined || (body.enabled && !row.enabled)
      ? 0
      : row.runs_created;

  const tod = parseTimeOfDay(body, row);

  await db.run(
    `UPDATE schedules SET every_minutes = ?, enabled = ?, max_runs = ?, runs_created = ?, at_time = ?, weekday = ?, time_zone = ?, updated_at = ?
      WHERE id = ?`,
    [every, enabled, maxRuns, runsCreated, tod.at_time, tod.weekday, tod.time_zone, new Date().toISOString(), id],
  );
  const updated = (await db.get("SELECT * FROM schedules WHERE id = ?", [id])) as ScheduleRow;
  return c.json({ schedule: toResponse(updated) });
});

// DELETE /nests/:nestId/schedules/:id
scheduleRoutes.delete("/:id", requireWorkflowPlane, async (c) => {
  const nestId = c.req.param("nestId")!;
  const id = c.req.param("id")!;
  const db = getDb();
  const row = (await db.get(
    "SELECT id, agent_node FROM schedules WHERE id = ? AND nest_id = ?",
    [id, nestId],
  )) as { id: string; agent_node: string } | undefined;
  if (!row || (await agentsHiddenFrom(nestId, c.get("nestPermission"))).has(row.agent_node)) {
    throw new NotFoundError("Schedule not found");
  }
  await db.run("DELETE FROM schedules WHERE id = ?", [id]);
  return c.json({ deleted: true });
});
