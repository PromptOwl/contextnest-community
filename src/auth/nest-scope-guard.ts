import { createMiddleware } from "hono/factory";
import { isAgentPrincipalEmail } from "../agents/principals.js";
import { getDb } from "../db/client.js";
import { hashApiKey, parseBearerToken } from "./keys.js";
import { getSessionIdFromRequest, resolveSession } from "./sessions.js";

import { HEADLESS_READER_CODE, headlessReaderVerdict } from "./headless.js";
import type { AuthEnv } from "./middleware.js";
import { config } from "../config.js";
import { tryConsume, retryAfterSeconds } from "../shared/rate-limit.js";

/**
 * Nest-scoped API keys are a boundary, not a speed bump.
 *
 * A key minted with `nest_id` is what someone hands an agent that should see
 * ONE nest. Outside that nest it is deny-by-default: this guard runs on every
 * request, ahead of every route's own auth, and lets a nest key through only to
 * the short allowlist below. Everything else — /auth/keys above all, or the key
 * could mint itself a whole-account key — gets a 403 with
 * `code: "nest_scoped_key"`. A route added later is closed to nest keys until
 * someone adds it here on purpose.
 *
 * Checked centrally rather than per route because several routes resolve the
 * caller themselves (the admin routes in auth/routes.ts read the bearer key
 * directly, never setting `nestScope`), so a per-route check would have to be
 * remembered in every one of them.
 *
 * Sessions and user-level keys are untouched: the guard only acts when the
 * bearer key carries a nest_id AND no valid session cookie came with it (the
 * cookie wins in authMiddleware, so it wins here too).
 */

export const NEST_SCOPED_KEY_CODE = "nest_scoped_key";

/** Public or self-describing routes a nest key may call with no nest filter —
 *  they expose nothing account-wide. */
const PUBLIC_PATHS = new Set([
  "/health",
  "/livez",
  "/readyz",
  "/license/status",
  "/llms.txt",
  "/auth/admin-status",
  // Surfaces member explainer: static copy, no nest data (po-1186 CR3).
  "/about/surfaces",
]);

function segmentMatches(seg: string, nestId: string): boolean {
  if (seg === nestId) return true;
  try {
    return decodeURIComponent(seg) === nestId;
  } catch {
    return false;
  }
}

export type NestKeyVerdict =
  | { allowed: true }
  | { allowed: false; reason: "other_nest"; mcpTransport: boolean }
  | { allowed: false; reason: "outside_nest" };

/**
 * The allowlist, as a pure function of the request so it can be unit-tested and
 * read in one place. `scope` is the key's nest id.
 */
export function nestKeyVerdict(
  method: string,
  rawPath: string,
  scope: string,
): NestKeyVerdict {
  const path = rawPath.length > 1 ? rawPath.replace(/\/+$/, "") : rawPath;
  const isGet = method === "GET" || method === "HEAD";

  if (PUBLIC_PATHS.has(path) && isGet) return { allowed: true };

  // Agent entry points — already filtered to the key's nest (buildNestIndex).
  if (path === "/mcp") return { allowed: true };
  // The nest deep link (PRD §5.9): the handler answers a key scoped to another
  // nest with the same no-access reply as everyone without access.
  if (/^\/mcp\/nests\/[^/]+$/.test(path)) return { allowed: true };
  if (path === "/index" && isGet) return { allowed: true };

  // Read-only cross-nest views — each narrows itself to the key's nest.
  if ((path === "/search" || path === "/stats" || path === "/nests") && isGet) {
    return { allowed: true };
  }

  // Run detail routes — every handler checks the run's nest against the scope
  // (loadRunWithPermission in workflow/run-routes.ts).
  if (path.startsWith("/runs/")) return { allowed: true };

  // Agent control room reads (po-1186) — each narrows itself to the key's
  // nest (orgScope keyNestScope; the trace re-checks the entry's nest).
  if ((path === "/ledger" || path.startsWith("/ledger/") || path === "/rollups") && isGet) {
    return { allowed: true };
  }

  // Memory (rules, digests' decide) and its Control room answer a key for
  // another nest themselves, with the same 404 not_found as a nest that does
  // not exist (Memory §7.3), so the response confirms nothing.
  if (path === "/control-room/memory" && isGet) return { allowed: true };
  if (/^\/nests\/[^/]+\/(memory(\/.*)?|deletion-requests\/[^/]+\/decide)$/.test(path)) return { allowed: true };

  // The key's own nest, every sub-route. The nests-app gate still applies the
  // owner's permission on top.
  const m = /^\/nests\/([^/]+)(\/.*)?$/.exec(path);
  if (m) {
    if (segmentMatches(m[1], scope)) return { allowed: true };
    return {
      allowed: false,
      reason: "other_nest",
      mcpTransport: m[2] === "/mcp",
    };
  }

  return { allowed: false, reason: "outside_nest" };
}

export const SYSTEM_KEY_CODE = "system_key";

/**
 * Where a named SYSTEM's key (CU-wdqcq0538g) may go at all. A system works
 * inside the nests it was granted (each gated by its collaborator row in the
 * nests-app gate, which also keeps it off the nest's people/settings/key
 * routes) and on the server-level /mcp, where nest_create is refused. It never
 * reaches /auth/* (no key minting, no password, no sessions), /systems,
 * /admin, /me, /teams, /search or /index, and never creates, edits or deletes
 * a nest itself. Pure, like the other verdicts, so it reads in one place.
 */
export function systemKeyVerdict(method: string, rawPath: string): boolean {
  const path = rawPath.length > 1 ? rawPath.replace(/\/+$/, "") : rawPath;
  const isGet = method === "GET" || method === "HEAD";
  if (PUBLIC_PATHS.has(path)) return isGet;
  if (path === "/mcp" || path.startsWith("/mcp/")) return true;
  if (path === "/nests") return isGet;
  const m = /^\/nests\/([^/]+)(\/.*)?$/.exec(path);
  if (!m) return false;
  // The nest itself (GET /nests/:id): read only — no PATCH/DELETE of the nest.
  if (!m[2]) return isGet;
  return true;
}

type KeyScope =
  | { kind: "nest"; scope: string; headless: false; keyId: string }
  | { kind: "headless"; scope: string; headless: true; keyId: string }
  | { kind: "system"; keyId: string };

/** Look up the nest a bearer key is scoped to, and whether it is a headless
 *  access key. null = no key, unknown key, or a user-level key — in every one
 *  of those cases the guard has nothing to say. */
async function bearerKeyScope(
  authorization: string | undefined,
): Promise<KeyScope | null> {
  const key = parseBearerToken(authorization);
  if (!key) return null;
  const row = (await getDb().get(
    `SELECT k.id, k.nest_id, u.is_service, u.email,
            (SELECT 1 FROM system_accounts sa WHERE sa.user_id = k.user_id) AS is_system
       FROM api_keys k LEFT JOIN users u ON u.id = k.user_id
      WHERE k.key_hash = ?`,
    [hashApiKey(key)],
  )) as
    | { id: string; nest_id: string | null; is_service: number | null; is_system: number | null; email: string | null }
    | undefined;
  if (!row) return null;
  // An agent principal's key (agents/principals.ts) is an ordinary nest key,
  // fenced to its ONE nest — never a headless reader, never user-level: a key
  // that somehow lost its scope fails closed (an empty scope matches no nest).
  if (row.is_service && isAgentPrincipalEmail(row.email)) {
    return { kind: "nest", scope: row.nest_id ?? "", headless: false, keyId: row.id };
  }
  // A named system (CU-wdqcq0538g) is a service identity too, but NOT a
  // headless reader: it gets its own fence, never the headless allowlist.
  if (row.is_system) return { kind: "system", keyId: row.id };
  // A service identity's key is ALWAYS a headless access key — even if its
  // nest scope were somehow lost, it must fail closed (empty scope matches no
  // nest), never fall back to acting as an ordinary user-level key.
  if (row.is_service) {
    return { kind: "headless", scope: row.nest_id ?? "", headless: true, keyId: row.id };
  }
  if (!row.nest_id) return null;
  return { kind: "nest", scope: row.nest_id, headless: false, keyId: row.id };
}

export const nestScopedKeyGuard = createMiddleware<AuthEnv>(async (c, next) => {
  const found = await bearerKeyScope(c.req.header("Authorization"));
  if (!found) return next();

  // A named system key: its own fence, and no session escape hatch either —
  // a system can't sign in, so a cookie riding along must not widen it.
  if (found.kind === "system") {
    if (systemKeyVerdict(c.req.method, c.req.path)) return next();
    return c.json(
      {
        error:
          "A system key can only work inside the nests it was granted. It cannot sign in, mint keys, or manage the server.",
        code: SYSTEM_KEY_CODE,
      },
      403,
    );
  }
  const { scope } = found;

  // A headless access key (CU-wdqcq0314u) gets the narrower read-only
  // allowlist, and no session escape hatch: its identity can't sign in, so a
  // cookie riding along belongs to someone else and must not widen the key.
  if (found.headless) {
    if (headlessReaderVerdict(c.req.method, c.req.path, scope)) {
      // Per-key rate limit (CU-wdqcq0538g): access keys go to outside parties
      // by design, so this keeps one from becoming an unmetered scraping
      // endpoint. Counted only for requests the key may make at all.
      const rl = { max: config.HEADLESS_KEY_RATE_LIMIT_PER_MIN, windowMs: 60_000 };
      const bucket = `headless-key:${found.keyId}`;
      if (!tryConsume(bucket, rl)) {
        c.header("Retry-After", String(retryAfterSeconds(bucket, rl)));
        return c.json(
          {
            error: "Rate limit exceeded for this access key. Retry later.",
            code: "rate_limited",
          },
          429,
        );
      }
      return next();
    }
    return c.json(
      {
        error:
          "This is a read-only access key for a published nest. It can list, get, query and search that nest's documents (over MCP or the read API) — nothing else.",
        code: HEADLESS_READER_CODE,
      },
      403,
    );
  }

  const verdict = nestKeyVerdict(c.req.method, c.req.path, scope);
  if (verdict.allowed) return next();

  // Cookie wins over the bearer in authMiddleware — a signed-in browser that
  // also carries a nest key is a session caller, not a nest key.
  const sessionId = getSessionIdFromRequest(c);
  if (sessionId && (await resolveSession(sessionId))) return next();

  if (verdict.reason === "other_nest") {
    const error = `API key not authorized for this nest — this key is scoped to nest "${scope}". Use that nest's MCP URL, or mint a user-level key in the Connect dialog.`;
    if (verdict.mcpTransport) {
      // MCP clients only display a JSON-RPC error's message; a bare {error}
      // body shows up as a generic connection failure.
      let id: string | number | null = null;
      let tool: unknown;
      try {
        const body = await c.req.json();
        id = body?.id ?? null;
        tool = body?.params?.name;
      } catch {
        /* unparseable body — id stays null */
      }
      // context_memory_rules answers another nest's key as a missing nest (Memory §7.3).
      const message = tool === "context_memory_rules" ? "not_found: Nest not found." : error;
      return c.json(
        { jsonrpc: "2.0", id, error: { code: -32000, message } },
        tool === "context_memory_rules" ? 404 : 403,
      );
    }
    return c.json({ error, code: NEST_SCOPED_KEY_CODE }, 403);
  }

  return c.json(
    {
      error:
        "This API key is scoped to one nest and can't reach account-wide or server-wide routes (API keys, admin, teams, people, your inbox). Use a key for all your nests for those.",
      code: NEST_SCOPED_KEY_CODE,
    },
    403,
  );
});
