/**
 * Memory rules — REST (PRD §12.1). Mounted on the nest API ahead of its
 * generic auth and access gate: Memory answers every principal itself with
 * the access table's codes (unauthenticated, not_found, not_a_member,
 * read_only_key, forbidden_role, not_reviewer), so a key for another nest and
 * a nest that does not exist look the same.
 *
 * Every handler is a thin call into service.ts / runner.ts, which the MCP tool
 * `context_memory_rules` calls too.
 */
import type { Context, MiddlewareHandler } from "hono";
import { isAgentCaller, type AuthEnv } from "../auth/middleware.js";
import { MemoryError, type Caller } from "./service.js";
import { ANON_USER_ID } from "../shared/constants.js";
import { config } from "../config.js";
import * as svc from "./service.js";
import { previewRule, runRule } from "./runner.js";
import { getDigest } from "./store.js";

type C = Context<AuthEnv>;

export function callerOf(c: C): Caller {
  const userId = c.get("userId") ?? null;
  return {
    // A public-read visitor rides the anonymous user in key mode: not signed in, for Memory.
    userId: userId === ANON_USER_ID && config.AUTH_MODE !== "open" ? null : userId,
    nestScope: c.get("nestScope") ?? null,
    readOnly: c.get("keyCapability") === "read",
    // An OAuth app sets no apiKeyId, so "no key id" alone is not a person (PO-1969).
    session: !isAgentCaller(c),
  };
}

const UNAUTH = { error: "unauthenticated", message: "Sign in or send an API key." };

/** The server's own auth, with Memory's 401 body. */
function memoryAuth(auth: MiddlewareHandler<AuthEnv>): MiddlewareHandler<AuthEnv> {
  return async (c, next) => {
    const res = await auth(c, next);
    if (res instanceof Response && res.status === 401) return c.json(UNAUTH, 401);
    return res;
  };
}

async function body(c: C): Promise<Record<string, any>> {
  try {
    const b = await c.req.json();
    return b && typeof b === "object" ? b : {};
  } catch {
    return {};
  }
}

const handle =
  (fn: (c: C) => Promise<unknown>, status = 200) =>
  async (c: C) => {
    try {
      return c.json((await fn(c)) as object, status as 200);
    } catch (err) {
      if (err instanceof MemoryError) return c.json(err.body(), err.status as 400);
      throw err;
    }
  };

/** Why the server refuses writes right now (app.ts readOnlyDenial), or null. */
export type WriteDenial = (userId: string) => Promise<{ error: string; extra: Record<string, unknown> } | null>;

/**
 * Auth (Memory's own 401), then the nest API's read-only gate on anything
 * that is not a GET. These routes sit ahead of nestsApp's `use("*")`, so they
 * ask the same readOnlyDenial and answer the same 503 body every other nest
 * write does. Reads stay open.
 */
function signedInAndWritable(auth: MiddlewareHandler<AuthEnv>, denial: WriteDenial): MiddlewareHandler<AuthEnv> {
  const signedIn = memoryAuth(auth);
  return async (c, next) => {
    let through = false;
    const res = await signedIn(c, async () => {
      through = true;
    });
    if (!through) return res;
    if (c.req.method !== "GET") {
      const d = await denial(c.get("userId"));
      if (d) return c.json({ error: d.error, ...d.extra }, 503);
    }
    await next();
  };
}

/** Registers Memory's routes on the nests app (before its `use("*")` gates) and the Control room on the root app. */
export function mountMemoryRuleRoutes(nestsApp: { get: Function; post: Function; patch: Function; put: Function }, rootApp: { get: Function }, auth: MiddlewareHandler<AuthEnv>, denial: WriteDenial) {
  const a = signedInAndWritable(auth, denial);
  const n = (c: C) => c.req.param("nestId")!;
  const r = (c: C) => c.req.param("ruleId")!;
  const node = (c: C) => decodeURIComponent(c.req.param("node")!);
  const base = "/:nestId/memory";

  nestsApp.get(base, a, handle((c) => svc.memoryScreen(n(c), callerOf(c))));
  nestsApp.patch(`${base}/settings`, a, handle(async (c) => svc.setSettings(n(c), callerOf(c), await body(c))));
  nestsApp.post(`${base}/preview`, a, handle(async (c) => previewRule(n(c), callerOf(c), await body(c))));
  nestsApp.post(`${base}/rules`, a, handle(async (c) => svc.createRule(n(c), callerOf(c), await body(c)), 201));
  nestsApp.get(`${base}/rules/:ruleId`, a, handle((c) => svc.rulePage(n(c), r(c), callerOf(c))));
  nestsApp.patch(`${base}/rules/:ruleId`, a, handle(async (c) => svc.updateRule(n(c), r(c), callerOf(c), await body(c))));
  nestsApp.get(`${base}/rules/:ruleId/kept`, a, handle((c) => svc.ruleKept(n(c), r(c), callerOf(c))));
  nestsApp.get(`${base}/rules/:ruleId/runs`, a, handle((c) => svc.ruleRuns(n(c), r(c), callerOf(c))));
  nestsApp.get(`${base}/rules/:ruleId/retired`, a, handle((c) => svc.ruleRetired(n(c), r(c), callerOf(c))));
  nestsApp.post(`${base}/rules/:ruleId/run`, a, handle((c) => runRule(n(c), r(c), callerOf(c))));
  nestsApp.post(`${base}/rules/:ruleId/pause`, a, handle((c) => svc.pauseRule(n(c), r(c), callerOf(c), true)));
  nestsApp.post(`${base}/rules/:ruleId/resume`, a, handle((c) => svc.pauseRule(n(c), r(c), callerOf(c), false)));
  nestsApp.post(`${base}/rules/:ruleId/remove`, a, handle((c) => svc.removeRule(n(c), r(c), callerOf(c))));
  nestsApp.put(`${base}/rules/:ruleId/autopilot`, a, handle(async (c) => svc.setAutopilot(n(c), r(c), callerOf(c), (await body(c)).on)));
  nestsApp.post(`${base}/learn/:scheduleId/pause`, a, handle((c) => svc.pauseLearn(n(c), c.req.param("scheduleId")!, callerOf(c), true)));
  nestsApp.post(`${base}/learn/:scheduleId/resume`, a, handle((c) => svc.pauseLearn(n(c), c.req.param("scheduleId")!, callerOf(c), false)));
  nestsApp.post(`${base}/ask-access`, a, handle((c) => svc.askAccess(n(c), callerOf(c))));
  nestsApp.post(`${base}/retired/:node/restore`, a, handle((c) => svc.restoreNote(n(c), node(c), callerOf(c))));
  nestsApp.post(`${base}/retired/:node/ask-restore`, a, handle(async (c) => svc.askRestore(n(c), node(c), callerOf(c), (await body(c)).note)));
  nestsApp.get("/:nestId/deletion-requests/:requestId", a, async (c: C, next: () => Promise<void>) => {
    // Only a Forget digest is answered here; any other request id is the governance routes'.
    if (!(await getDigest(c.req.param("requestId")!))) return next();
    return handle((cc) => svc.digestDetail(n(cc), cc.req.param("requestId")!, callerOf(cc)))(c);
  });
  nestsApp.post("/:nestId/deletion-requests/:requestId/decide", a, handle(async (c) => svc.decideDigest(n(c), c.req.param("requestId")!, callerOf(c), (await body(c)).approve_line_ids)));

  rootApp.get("/deletion-requests/digests", a, handle((c) => svc.myDigests(callerOf(c))));
  rootApp.get("/control-room/memory", a, handle((c) => svc.controlRoom(callerOf(c), c.req.query())));

  // context_memory_rules with no credential: the access table's 401 code, in
  // a JSON-RPC envelope. Anything else falls through to the MCP route's own auth.
  nestsApp.post("/:nestId/mcp", async (c: C, next: () => Promise<void>) => {
    const auth = c.req.header("Authorization");
    if (auth || /(?:^|;\s*)cnst_session=/.test(c.req.header("Cookie") ?? "")) return next();
    let rpc: any = null;
    try {
      rpc = await c.req.raw.clone().json();
    } catch {
      return next();
    }
    if (rpc?.method !== "tools/call" || rpc?.params?.name !== "context_memory_rules") return next();
    return c.json({ jsonrpc: "2.0", id: rpc.id ?? null, error: { code: -32001, message: `unauthenticated: ${UNAUTH.message}` } }, 401);
  });
}
