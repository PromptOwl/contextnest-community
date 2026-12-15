/**
 * Per-nest env store — credentials the runner hands to TOOL nodes.
 * Write-only through the API: GET returns key names + a masked tail, never
 * full values. Values leave the server exactly once per run, inside the run
 * bundle (which already requires write permission to obtain).
 *
 * Values are encrypted at rest (see shared/secret-box), so a row read in
 * isolation — a log, an export, one table's replica — is not the credential.
 * It is still a convenience store, not a vault: with the default key (kept in
 * this database) a full dump opens them, and anyone who can ask for a run
 * bundle gets the values.
 */
import { Hono } from "hono";
import type { AuthEnv } from "../auth/middleware.js";
import { getDb } from "../db/client.js";
import { ValidationError, NotFoundError, ForbiddenError } from "../shared/errors.js";
import { OWN_KEY_ENV, resolveModelCredential } from "../shared/model-credential.js";
import { promptOwlFallbackFor } from "../shared/model-route.js";
import { hasEntitlement } from "../auth/entitlements.js";
import { config } from "../config.js";
import { resolveCallerEmail } from "../governance/access-guard.js";
import { requireWorkflowPlane } from "./edge-type-routes.js";
import {
  encryptSecret,
  tryDecryptSecret,
} from "../shared/secret-box.js";

const KEY_RE = /^[A-Z][A-Z0-9_]{0,63}$/;

interface EnvRow {
  key: string;
  value: string;
  updated_by: string;
  updated_at: string;
}

const mask = (v: string) =>
  v.length <= 4 ? "••••" : `••••${v.slice(-4)}`;

export const envRoutes = new Hono<AuthEnv>();
// Per-route gating (not use("*")) — see the LinearRouter note in edge-routes.

// GET /nests/:nestId/env — names + masked tails only.
envRoutes.get("/", requireWorkflowPlane, async (c) => {
  const nestId = c.req.param("nestId")!;
  const rows = (await getDb().all(
    "SELECT key, value, updated_by, updated_at FROM nest_env WHERE nest_id = ? ORDER BY key",
    [nestId],
  )) as EnvRow[];
  return c.json({
    count: rows.length,
    env: await Promise.all(
      rows.map(async (r) => ({
        key: r.key,
        // A value this server can't open still has a name worth listing, so
        // the admin can see what to re-enter.
        value_masked: mask(
          (await tryDecryptSecret(r.value, `${r.key} on nest ${nestId}`)) ?? "",
        ),
        updated_by: r.updated_by,
        updated_at: r.updated_at,
      })),
    ),
  });
});

// PUT /nests/:nestId/env { key, value } — create or replace.
envRoutes.put("/", requireWorkflowPlane, async (c) => {
  const nestId = c.req.param("nestId")!;
  const body = await c.req.json<{ key?: string; value?: string }>();
  const key = typeof body.key === "string" ? body.key.trim() : "";
  if (!KEY_RE.test(key)) {
    throw new ValidationError(
      "key must look like an env var: A-Z, digits, underscores (e.g. SLACK_TOKEN)",
    );
  }
  if (typeof body.value !== "string" || !body.value) {
    throw new ValidationError("value is required");
  }
  // Every plan may set one for the distill (distillCredential); without byok
  // agent runs still use PromptOwl's key (envValues). The PromptOwl-hosted
  // server's distill ignores it, so there it stays Enterprise only.
  if ((OWN_KEY_ENV as readonly string[]).includes(key) && !hasEntitlement("byok") && config.DISTILL_SERVER_KEY_ONLY) {
    throw new ForbiddenError(
      "Models on this server are supplied by PromptOwl. Using your own model key is an Enterprise feature.",
    );
  }
  const now = new Date().toISOString();
  const by = await resolveCallerEmail(c.get("userId"));
  const db = getDb();
  const sealed = await encryptSecret(body.value);
  await db.run(
    `INSERT INTO nest_env (nest_id, key, value, updated_by, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(nest_id, key) DO UPDATE SET value = ?, updated_by = ?, updated_at = ?`,
    [nestId, key, sealed, by, now, sealed, by, now],
  );
  return c.json({ key, value_masked: mask(body.value) }, 201);
});

// DELETE /nests/:nestId/env/:key
envRoutes.delete("/:key", requireWorkflowPlane, async (c) => {
  const nestId = c.req.param("nestId")!;
  const key = c.req.param("key")!;
  const db = getDb();
  const row = await db.get(
    "SELECT key FROM nest_env WHERE nest_id = ? AND key = ?",
    [nestId, key],
  );
  if (!row) throw new NotFoundError("No such env key");
  await db.run("DELETE FROM nest_env WHERE nest_id = ? AND key = ?", [nestId, key]);
  return c.json({ deleted: true });
});

/** Full values — for the run bundle only, never a route response. The
 *  model credential is the one Hootie uses (resolveModelCredential): the
 *  nest's or server's own key with byok, else PromptOwl's gateway. */
export async function envValues(nestId: string): Promise<Record<string, string>> {
  const env = await storedEnvValues(nestId);
  const credential = resolveModelCredential(env);
  for (const k of OWN_KEY_ENV) delete env[k];
  delete env.PROMPTOWL_GATEWAY_URL;
  delete env.PROMPTOWL_GATEWAY_KEY;
  if (credential) {
    env.ANTHROPIC_API_KEY = credential.apiKey;
    if (credential.baseUrl) env.ANTHROPIC_BASE_URL = credential.baseUrl;
    // po-1419: on an own key, the runner's fallback (contextnest-runner
    // model-route) gets PromptOwl's licence gateway as its own pair, under
    // its own names. Only when the server's fallback setting is on.
    const fallback = promptOwlFallbackFor(credential);
    if (fallback?.baseUrl) {
      env.PROMPTOWL_GATEWAY_URL = fallback.baseUrl;
      env.PROMPTOWL_GATEWAY_KEY = fallback.apiKey;
    }
  }
  return env;
}

/**
 * The nest's env store exactly as saved (decrypted), with no credential
 * resolved into it. What resolveModelCredential must read: envValues puts the
 * RESOLVED key — possibly PromptOwl's gateway key — under ANTHROPIC_API_KEY,
 * and resolving again from that would take the gateway key for an own key.
 */
export async function storedEnvValues(nestId: string): Promise<Record<string, string>> {
  const rows = (await getDb().all(
    "SELECT key, value FROM nest_env WHERE nest_id = ?",
    [nestId],
  )) as Array<{ key: string; value: string }>
  // An unopenable row is left out rather than passed to the runner as
  // ciphertext, which would fail further away with a stranger error.
  const stored = (
    await Promise.all(
      rows.map(
        async (r) =>
          [
            r.key,
            await tryDecryptSecret(r.value, `${r.key} on nest ${nestId}`),
          ] as const,
      ),
    )
  ).filter((e): e is readonly [string, string] => e[1] !== null);
  return Object.fromEntries(stored);
}
