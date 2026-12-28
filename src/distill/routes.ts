/**
 * Distill jobs over REST. Mounted at /distill/jobs behind flexAuthMiddleware.
 * No handler exists for the bare /distill path: a browser load of it must
 * reach the app shell (the page in ui/src/pages/app/distill).
 *
 *   POST /distill/jobs      {nest_id, source}   start a distill
 *   GET  /distill/jobs                          the last jobs of the caller
 *   GET  /distill/jobs/:id                      one job, for its owner
 *
 * Saved distills with a schedule, mounted at /distill/schedules:
 *
 *   GET    /distill/schedules                    the schedules of the caller
 *   POST   /distill/schedules                    {name, nest_id, source, every_minutes | at_time, time_zone, weekday?}
 *   PATCH  /distill/schedules/:id                {name?, enabled?, every_minutes? | at_time?…}
 *   DELETE /distill/schedules/:id                to Deleted; a second delete removes it for good
 *   POST   /distill/schedules/:id/restore        back from Deleted, paused
 *   POST   /distill/schedules/:id/run            run it now
 *   GET    /distill/schedules/:id/runs           its last 20 runs
 *
 * And under a nest, behind the nest access check:
 *
 *   GET    /nests/:nestId/distill-schedules      the schedules that write into this nest
 *
 * POST /onboarding/distill and the MCP tools context_distill, context_distill_jobs
 * and context_distill_schedules (../mcp/distill-tools.ts) call the same services.
 */
import { Hono, type Context } from "hono";
import type { AuthEnv } from "../auth/middleware.js";
import { personalGate } from "../auth/personal-gate.js";
import { getDb } from "../db/client.js";
import { credentialMayContribute } from "../governance/org-contribution.js";
import { contentPermission, resolveNestAccess } from "../shared/access.js";
import { CodedError, AppError } from "../shared/errors.js";
import { getDistillJob, listDistillJobs, startDistill, TooManyRequestsError } from "./service.js";
import { createSchedule, deleteSchedule, listScheduleRuns, listSchedules, nestSchedules, restoreSchedule, runScheduleNow, updateSchedule } from "./schedules.js";

type C = Context<AuthEnv>;

export function fail(c: C, err: unknown) {
  if (err instanceof TooManyRequestsError) {
    c.header("Retry-After", String(err.retryAfter));
    return c.json({ error: err.message }, 429);
  }
  if (err instanceof CodedError) return c.json({ error: err.message, code: err.code }, err.statusCode as any);
  if (err instanceof AppError) return c.json({ error: err.message }, err.statusCode as any);
  throw err;
}

/** Starts a distill as the caller, for this route and for POST /onboarding/distill. */
export async function startAsCaller(c: C, body: { nest_id?: unknown }, input: { source: unknown } | { url: unknown }) {
  // Writes into a nest and spends the nest's or the server's model key: the
  // person's own full credential only.
  if (!credentialMayContribute(c)) return c.json({ error: "Distilling needs your own full credential (a browser session or a read-write key)." }, 403);
  if (typeof body.nest_id !== "string" || !body.nest_id) return c.json({ error: "nest_id is required" }, 400);
  const userId = c.get("userId");
  const user = (await getDb().get("SELECT email FROM users WHERE id = ?", [userId])) as { email: string } | undefined;
  const out = await startDistill({ nestId: body.nest_id, userId, userEmail: user?.email || "anonymous@localhost", ...input });
  return c.json(out, out.mode === "server" ? 202 : 200);
}

export const distillRoutes = new Hono<AuthEnv>();

distillRoutes.use(
  "*",
  personalGate({ what: "distill jobs", writes: (c) => c.req.method !== "GET", createsContent: (c) => c.req.method === "POST" }),
);

distillRoutes.post("/", async (c) => {
  try {
    const b = ((await c.req.json().catch(() => null)) ?? {}) as { nest_id?: unknown; source?: unknown };
    return await startAsCaller(c, b, { source: b.source ?? null });
  } catch (err) {
    return fail(c, err);
  }
});

distillRoutes.get("/", async (c) => c.json({ jobs: await listDistillJobs(c.get("userId")) }));

distillRoutes.get("/:id", async (c) => {
  const job = await getDistillJob(c.req.param("id"), c.get("userId"));
  if (!job) return c.json({ error: "Not found" }, 404);
  return c.json({ job });
});

export const distillScheduleRoutes = new Hono<AuthEnv>();

distillScheduleRoutes.use(
  "*",
  personalGate({ what: "distill schedules", writes: (c) => c.req.method !== "GET", createsContent: (c) => c.req.method === "POST" }),
);

/** A schedule writes into a nest and spends a model key with nobody present: the person's own full credential only. */
const SCHEDULE_CREDENTIAL = "Schedules need your own full credential (a browser session or a read-write key).";

distillScheduleRoutes.get("/", async (c) => c.json({ schedules: await listSchedules(c.get("userId")) }));

distillScheduleRoutes.post("/", async (c) => {
  if (!credentialMayContribute(c)) return c.json({ error: SCHEDULE_CREDENTIAL }, 403);
  try {
    const b = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    return c.json({ schedule: await createSchedule(c.get("userId"), b) }, 201);
  } catch (err) {
    return fail(c, err);
  }
});

distillScheduleRoutes.patch("/:id", async (c) => {
  if (!credentialMayContribute(c)) return c.json({ error: SCHEDULE_CREDENTIAL }, 403);
  try {
    const b = ((await c.req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
    return c.json({ schedule: await updateSchedule(c.req.param("id"), c.get("userId"), b) });
  } catch (err) {
    return fail(c, err);
  }
});

distillScheduleRoutes.delete("/:id", async (c) => {
  if (!credentialMayContribute(c)) return c.json({ error: SCHEDULE_CREDENTIAL }, 403);
  try {
    const { permanent } = await deleteSchedule(c.req.param("id"), c.get("userId"));
    return c.json({ deleted: true, permanent });
  } catch (err) {
    return fail(c, err);
  }
});

distillScheduleRoutes.get("/:id/runs", async (c) => {
  try {
    return c.json({ jobs: await listScheduleRuns(c.req.param("id"), c.get("userId")) });
  } catch (err) {
    return fail(c, err);
  }
});

distillScheduleRoutes.post("/:id/restore", async (c) => {
  if (!credentialMayContribute(c)) return c.json({ error: SCHEDULE_CREDENTIAL }, 403);
  try {
    return c.json({ schedule: await restoreSchedule(c.req.param("id"), c.get("userId")) });
  } catch (err) {
    return fail(c, err);
  }
});

distillScheduleRoutes.post("/:id/run", async (c) => {
  if (!credentialMayContribute(c)) return c.json({ error: SCHEDULE_CREDENTIAL }, 403);
  try {
    const out = await runScheduleNow(c.req.param("id"), c.get("userId"));
    return c.json(out, out.mode === "server" ? 202 : 200);
  } catch (err) {
    return fail(c, err);
  }
});

/** Mounted at /nests/:nestId/distill-schedules, after the nest access check. */
export const nestDistillScheduleRoutes = new Hono<AuthEnv>();

nestDistillScheduleRoutes.get("/", async (c) => {
  const [nestId, userId] = [c.req.param("nestId")!, c.get("userId")];
  const permission = contentPermission(await resolveNestAccess(nestId, userId), c.get("keyCapability"));
  return c.json({ schedules: await nestSchedules(nestId, userId, permission) });
});
