/**
 * Distill jobs over REST. Mounted at /distill/jobs behind flexAuthMiddleware.
 * No handler exists for the bare /distill path: a browser load of it must
 * reach the app shell (the page in ui/src/pages/app/distill).
 *
 *   POST /distill/jobs      {nest_id, source}   start a distill
 *   GET  /distill/jobs                          the last jobs of the caller
 *   GET  /distill/jobs/:id                      one job, for its owner
 *
 * POST /onboarding/distill and the MCP tool context_distill call the same service.
 */
import { Hono, type Context } from "hono";
import type { AuthEnv } from "../auth/middleware.js";
import { personalGate } from "../auth/personal-gate.js";
import { getDb } from "../db/client.js";
import { credentialMayContribute } from "../governance/org-contribution.js";
import { CodedError, AppError } from "../shared/errors.js";
import { getDistillJob, listDistillJobs, startDistill, TooManyRequestsError } from "./service.js";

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
