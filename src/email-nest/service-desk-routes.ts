/**
 * /nests/:nestId/service-desk — the REST twin of the context_service_desk_*
 * MCP tools (src/mcp/service-desk-tools.ts). Both call service-desk.ts, so
 * they can't drift. Tiering: the nest middleware (app.ts) makes GET
 * read-tier and every write write-tier; the service adds the rest (no
 * visibility-only reader; settings need the owner or an admin).
 */
import { Hono, type Context } from "hono";
import type { AuthEnv } from "../auth/middleware.js";
import { NotFoundError } from "../shared/errors.js";
import {
  acceptHeld,
  dropHeld,
  getDeskSettings,
  getRequest,
  listHeld,
  listRequests,
  noteOnRequest,
  replyToRequest,
  requireDeskAdmin,
  requireDeskRead,
  setRequest,
  updateDeskSettings,
  type DeskCaller,
} from "./service-desk.js";
import { config } from "../config.js";
import { resolveCallerEmail } from "../governance/access-guard.js";

export const serviceDeskRoutes = new Hono<AuthEnv>();

/** Every handler starts here. Off on this server: the routes don't exist. (A
 *  `use("*")` under the `:nestId` mount is a path LinearRouter refuses.) */
const caller = async (c: Context<AuthEnv>): Promise<DeskCaller> => {
  if (!config.SERVICE_DESK_ENABLED) throw new NotFoundError("Not found");
  return who(c);
};
const who = async (c: Context<AuthEnv>): Promise<DeskCaller> => ({
  userId: c.get("userId"),
  email: await resolveCallerEmail(c.get("userId")),
  capability: c.get("keyCapability") === "read" ? "read" : "write",
});
const nest = (c: Context<AuthEnv>) => c.req.param("nestId")!;
const body = async (c: Context<AuthEnv>): Promise<Record<string, unknown>> => {
  const b = await c.req.json().catch(() => ({}));
  return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : {};
};

serviceDeskRoutes.get("/settings", async (c) => {
  await requireDeskRead(nest(c), await caller(c));
  return c.json(await getDeskSettings(nest(c)));
});

serviceDeskRoutes.patch("/settings", async (c) => {
  const who = await caller(c);
  await requireDeskAdmin(nest(c), who);
  return c.json(await updateDeskSettings(nest(c), { id: who.userId, email: who.email }, await body(c)));
});

serviceDeskRoutes.get("/requests", async (c) => {
  const q = c.req.query();
  return c.json(await listRequests(nest(c), await caller(c), { status: q.status, scope: q.scope, q: q.q, company: q.company, limit: q.limit, cursor: q.cursor }));
});

serviceDeskRoutes.get("/requests/:ref", async (c) => c.json(await getRequest(nest(c), await caller(c), c.req.param("ref"))));

serviceDeskRoutes.patch("/requests/:ref", async (c) => c.json(await setRequest(nest(c), await caller(c), c.req.param("ref"), await body(c))));

serviceDeskRoutes.post("/requests/:ref/reply", async (c) => {
  const b = await body(c);
  return c.json(await replyToRequest(nest(c), await caller(c), c.req.param("ref"), b));
});

serviceDeskRoutes.post("/requests/:ref/notes", async (c) => {
  const b = await body(c);
  return c.json(await noteOnRequest(nest(c), await caller(c), c.req.param("ref"), b.text), 201);
});

serviceDeskRoutes.get("/held", async (c) => c.json(await listHeld(nest(c), await caller(c))));

serviceDeskRoutes.post("/held/:id/accept", async (c) => c.json(await acceptHeld(nest(c), await caller(c), c.req.param("id")), 201));

serviceDeskRoutes.post("/held/:id/drop", async (c) => c.json(await dropHeld(nest(c), await caller(c), c.req.param("id"))));
