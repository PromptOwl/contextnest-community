import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { getDb } from "../db/client.js";
import { nowExpr } from "../db/sql.js";
import { hashApiKey, parseBearerToken } from "./keys.js";
import { getSessionIdFromRequest, resolveSession } from "./sessions.js";

import type { NestPermission } from "../shared/access.js";

/** A key's capability tier. 'write' is the full/historic behaviour (and what
 *  every browser session and unscoped legacy key gets); 'read' is a read-only
 *  key, blocked server-side from every write/governance mutation. */
export type KeyCapability = "read" | "write";

/** Who is behind the credential. 'human' = a person (every session, every
 *  ordinary key). 'system' = a named system (CU-wdqcq0538g). 'service' = any
 *  other service identity — a headless access key (CU-wdqcq0314u) or a
 *  metacognition persona. Unset is treated as 'human'. */
export type PrincipalKind = "human" | "system" | "service";

export type AuthEnv = {
  Variables: {
    userId: string;
    nestScope: string | null;
    /**
     * Scopes on the OAuth grant this request authenticated with, when it did.
     * ABSENT means "not an OAuth caller" — a cnst_ key or an MCP ticket — and
     * must not be read as "no permissions": those transports are unaffected
     * by scope and keep whatever the user themselves can do.
     */
    oauthScope?: string[];
    /** Capability of the credential that authenticated THIS request. Cookie
     *  sessions and unscoped legacy keys are 'write'; only a key explicitly
     *  minted read-only is 'read'. Enforced at the REST guard (app.ts) and the
     *  MCP tool dispatch (mcp/tools.ts). */
    keyCapability: KeyCapability;
    /** Kind of principal behind the credential (see PrincipalKind). */
    principalKind?: PrincipalKind;
    nestPermission: NestPermission;
    /** Set by the /nests access gate (app.ts) when THIS request is an org
     *  contributor's create or propose (CU-wdqcq05rz6). The permission stays
     *  'read'; only the node create/update handlers act on this. */
    orgContribution?: boolean;
    // The API key the request authenticated with, when it used a Bearer key
    // (null for cookie/session requests and open mode). Lets pending-push rows
    // and the push allowlist attribute to — and key on — the exact credential
    // that wrote, so an agent write from one key can be whitelisted without
    // whitelisting every other key the same user holds.
    apiKeyId: string | null;
    /** What the operator named the API key this call authenticated with, when
     *  it did. The one agent name this transport can report without inventing
     *  it — see `derivedClient` (spec §9.4.2). */
    apiKeyLabel?: string;
    /** Caller attribution for this request, once a route has validated it —
     *  read by the activity-trace middleware. */
    clientMetadata?: Record<string, string | number | boolean | undefined>;
    /** The X-CN-Via-View header of a write a live view's bridge sent, once
     *  viewWriteGuard (src/views/guard.ts) has re-checked it. Recorded on the
     *  version and on an annotation comment (client.via_view). */
    viaView?: string;
  };
};

/** The server-level and per-nest MCP endpoints. */
const MCP_PATH = /^\/(nests\/[^/]+\/)?mcp(\/|$)/;

/** An app signed in with OAuth (PO-1969): the grant's scopes ride on the
 *  request. Nothing else sets oauthScope. */
export const isOAuthApp = (c: Context<any>): boolean => c.get("oauthScope") !== undefined;

/**
 * Is this request an agent's — an API key, or an app signed in with OAuth —
 * rather than a person in a browser session? The one answer for every gate
 * that holds or limits agent writes (push confirmation, uploads to a held
 * nest, the HTML-artifact guard). An OAuth app sets no apiKeyId (that value is
 * looked up in api_keys), so "no key id" alone never means "a person"
 * (PO-1969 RV-1).
 */
export const isAgentCaller = (c: Context<any>): boolean => !!c.get("apiKeyId") || isOAuthApp(c);

/** The credential the push-confirmation gates key on: the exact key, if any,
 *  and whether an agent made the call. */
export const writeCredential = (c: Context<any>): { keyId: string | null; agentSurface: boolean } => ({
  keyId: (c.get("apiKeyId") as string | null | undefined) ?? null,
  agentSurface: isAgentCaller(c),
});

/**
 * The page may say whose request this is, by user id (`X-CN-Sent-By`,
 * PO-1540): the session cookie can become another person's in another window
 * while a message waits. The header can only refuse: it signs nobody in and
 * never changes who a request acts as. The answer does not say who is signed in.
 */
export function refuseOtherPerson(c: Context<any>, userId: string): Response | null {
  const sentBy = c.req.header("X-CN-Sent-By");
  if (sentBy === undefined || sentBy === userId) return null;
  return c.json({ error: "Somebody else is signed in now.", code: "other_person" }, 409);
}

/**
 * Two transports accepted:
 *
 *   1. Browser session cookie (`cnst_session=...`). Preferred for the
 *      web UI — httpOnly so JS can never read it. Resolved via the
 *      `sessions` table; expiry is enforced server-side.
 *
 *   2. Bearer API key (`Authorization: Bearer cnst_*`). For external
 *      clients (Hootie, Claude Desktop, ctx CLI, MCP). One per user.
 *
 * Cookie wins when both are present — same-origin browser requests will
 * usually send both, and the cookie is the safer credential to trust.
 */
export const authMiddleware = createMiddleware<AuthEnv>(async (c, next) => {
  const db = getDb();

  // 1. Cookie session
  const sessionId = getSessionIdFromRequest(c);
  if (sessionId) {
    const userId = await resolveSession(sessionId);
    if (userId) {
      const refused = refuseOtherPerson(c, userId);
      if (refused) return refused;
      c.set("userId", userId);
      c.set("nestScope", null);
      // Cookie sessions carry no API key — a pending row raised by the browser
      // is attributed to the user, not a key (key_id null = all their keys).
      c.set("apiKeyId", null);
      // A browser session acts AS the user — full capability, gated only by the
      // user's own nest roles. Read-only is a property of external KEYS, not of
      // the person logged into the UI.
      c.set("keyCapability", "write");
      c.set("principalKind", "human");
      return next();
    }
  }

  // 2. Bearer API key
  const key = parseBearerToken(c.req.header("Authorization"));
  if (key) {
    const keyHash = hashApiKey(key);
    const record = await db.get(
      `SELECT k.id, k.label, k.user_id, k.nest_id, k.capability, u.is_service,
              (SELECT 1 FROM system_accounts sa WHERE sa.user_id = k.user_id) AS is_system
         FROM api_keys k LEFT JOIN users u ON u.id = k.user_id
        WHERE k.key_hash = ?`,
      [keyHash],
    ) as
      | {
          id: string;
          label: string | null;
          user_id: string;
          nest_id: string | null;
          capability: string | null;
          is_service: number | null;
          is_system: number | null;
        }
      | undefined;

    if (record) {
      await db.run(
        `UPDATE api_keys SET last_used_at = ${nowExpr(db)} WHERE key_hash = ?`,
        [keyHash],
      );
      c.set("userId", record.user_id);
      c.set("nestScope", record.nest_id);
      // Attribute the request to the exact key it came in on, so pending-push
      // rows record who pushed and the allowlist can key on the credential.
      c.set("apiKeyId", record.id);
      if (record.label) c.set("apiKeyLabel", record.label);
      // Anything other than an explicit 'read' is full write — so a NULL from a
      // pre-capability row (or an unrecognised value) fails SAFE for existing
      // integrations rather than locking them out.
      c.set("keyCapability", record.capability === "read" ? "read" : "write");
      c.set(
        "principalKind",
        record.is_system ? "system" : record.is_service ? "service" : "human",
      );
      return next();
    }
  }

  // Distinguish WHY, so a client can tell "your session expired, sign back
  // in" from "this API key was revoked" instead of one opaque 401 for both.
  if (sessionId) {
    return c.json(
      { error: "Your session has expired — sign in again.", code: "session_expired" },
      401,
    );
  }
  if (key) {
    // 403 on MCP routes: mcp-remote answers any 401 with an OAuth sign-in, which
    // can't help because it keeps sending the configured key over the new token.
    return c.json(
      { error: "This API key is invalid or has been revoked — generate a new one.", code: "invalid_key" },
      MCP_PATH.test(c.req.path) ? 403 : 401,
    );
  }
  return c.json(
    { error: "Authentication required — sign in or provide an API key.", code: "missing_credentials" },
    401,
  );
});
