/**
 * Teams routes (PO-1050). Every one 404s unless FEATURE_SURFACES and
 * FEATURE_SURFACES_TEAMS are both on (EX-13).
 *
 * Public (mounted at /surfaces/teams BEFORE the auth middleware; the Bot
 * Framework JWT is the credential):
 *   POST /:installId/messages — the bot's messaging endpoint.
 * Signed-in, server admins only (inside surfacesRoutes at /teams):
 *   POST /installs {home_nest_id}                        → 201 {install_id, messaging_endpoint}
 *   GET  /installs/:id                                   → the install, which credentials are set
 *   PUT  /installs/:id/credentials {app_id, app_password, tenant_id} (write-only)
 *   POST /installs/:id/claim                             → 201 {code, expires_at}: the admin sends it to the bot in a 1:1
 *   GET  /installs/:id/manifest                          → the Teams app manifest
 */
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { randomBytes } from "crypto";
import type { AuthEnv } from "../../../auth/middleware.js";
import { credentialMayContribute } from "../../../governance/org-contribution.js";
import { config } from "../../../config.js";
import { getDb } from "../../../db/client.js";
import { teamsEnabled } from "../../flags.js";
import { createInstall, getInstall, type InstallRow } from "../../services/install-store.js";
import { getSecret, secretPresence, setSecret, TEAMS_SECRET_NAMES } from "../../services/secret-store.js";
import { isOrgAdmin, SERVER_ADMIN_DISCLOSURE } from "../../services/binding-service.js";
import { logCaught } from "../../log.js";
import { verifyBotToken } from "./verify.js";
import { activityTenant } from "./connector.js";
import { handleActivity, newClaimCode, resetInstallCaches } from "./activities.js";
import { buildTeamsManifest, messagingEndpoint } from "./manifest.js";

type C = Context<AuthEnv>;

// ─── public: the messaging endpoint ─────────────────────────────────────────

export const teamsPublicRoutes = new Hono<AuthEnv>();

/** Teams activities are small; nothing unauthenticated may make us buffer more. */
export const MAX_TEAMS_BODY_BYTES = 1_000_000;

teamsPublicRoutes.post(
  "/:installId/messages",
  async (c, next) => (teamsEnabled() ? next() : c.json({ error: "Not found" }, 404)),
  bodyLimit({ maxSize: MAX_TEAMS_BODY_BYTES, onError: (c) => c.json({ error: "Payload too large" }, 413) }),
  async (c) => {
    const install = await getInstall(c.req.param("installId"));
    const live = install && install.surface === "teams" && (install.status === "pending" || install.status === "active");
    let activity: Record<string, any> = {};
    try {
      activity = JSON.parse(await c.req.text()) as Record<string, any>;
    } catch {
      activity = {};
    }
    // AC-TMS-01: the JWT first, before anything is read or written.
    const appId = live ? await getSecret(install!.id, "app_id") : null;
    if (!live || !(await verifyBotToken(c.req.header("authorization"), appId, activity.serviceUrl))) return c.json({ error: "Unauthorized" }, 401);
    // AC-TMS-02: only the bound tenant (or, before the claim, the tenant the credentials name).
    const tenant = activityTenant(activity);
    const want = install!.status === "active" ? install!.tenant_key : await getSecret(install!.id, "tenant_id");
    if (!tenant || !want || tenant !== want) return c.json({ error: "Forbidden" }, 403);
    try {
      const out = await handleActivity(install!, activity);
      return c.json(out.body as any, out.status as any);
    } catch (err) {
      logCaught("teams", err, { install: install!.id, call: `activity_${String(activity.type ?? "").slice(0, 20)}` });
      return c.json({}, 200); // Teams would only retry it
    }
  },
);

// ─── signed-in: install, credentials, claim, manifest ───────────────────────

export const teamsAdminRoutes = new Hono<AuthEnv>();

teamsAdminRoutes.use("*", async (c, next) => (teamsEnabled() ? next() : c.json({ error: "Not found" }, 404)));

async function assertAdmin(c: C): Promise<Response | null> {
  if (!credentialMayContribute(c)) return c.json({ error: "Connecting Teams needs your own full credential (a session or an unscoped read-write key)." }, 403);
  if (!(await isOrgAdmin(c.get("userId")))) return c.json({ error: "Only a server administrator can connect Microsoft Teams." }, 403);
  return null;
}

async function teamsInstall(c: C): Promise<InstallRow | null> {
  const i = await getInstall(c.req.param("id") ?? "");
  return i && i.surface === "teams" ? i : null;
}

async function installView(i: InstallRow) {
  return {
    id: i.id,
    surface: i.surface,
    status: i.status,
    tenant_id: i.status === "active" ? i.tenant_key : null,
    home_nest_id: i.home_nest_id,
    messaging_endpoint: messagingEndpoint(config.PUBLIC_BASE_URL, i.id),
    credentials: await secretPresence(i.id, TEAMS_SECRET_NAMES),
  };
}

teamsAdminRoutes.post("/installs", async (c) => {
  const denied = await assertAdmin(c);
  if (denied) return denied;
  const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const nestId = typeof b.home_nest_id === "string" ? b.home_nest_id : "";
  if (!nestId || !(await getDb().get("SELECT 1 AS x FROM nests WHERE id = ?", [nestId]))) return c.json({ error: "home_nest_id must name a nest" }, 422);
  const install = await createInstall({ surface: "teams", mode: "selfhosted", tenantKey: `pending:${randomBytes(8).toString("hex")}`, homeNestId: nestId, installedByUserId: c.get("userId") });
  return c.json({ install_id: install.id, messaging_endpoint: messagingEndpoint(config.PUBLIC_BASE_URL, install.id), disclosure: SERVER_ADMIN_DISCLOSURE }, 201);
});

teamsAdminRoutes.get("/installs/:id", async (c) => {
  const denied = await assertAdmin(c);
  if (denied) return denied;
  const i = await teamsInstall(c);
  if (!i) return c.json({ error: "Not found" }, 404);
  return c.json({ install: await installView(i) });
});

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

teamsAdminRoutes.put("/installs/:id/credentials", async (c) => {
  const denied = await assertAdmin(c);
  if (denied) return denied;
  const i = await teamsInstall(c);
  if (!i) return c.json({ error: "Not found" }, 404);
  const b = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
  const next: Partial<Record<(typeof TEAMS_SECRET_NAMES)[number], string>> = {};
  for (const k of TEAMS_SECRET_NAMES) {
    const v = b[k];
    if (v === undefined) continue;
    if (typeof v !== "string" || !v.trim() || v.length > 300) return c.json({ error: `${k} must be a non-empty string` }, 422);
    next[k] = v.trim();
  }
  if (next.app_id && !GUID.test(next.app_id)) return c.json({ error: "app_id is the bot's Microsoft App ID (a GUID). Copy it from the Azure Bot's Configuration page.", field: "app_id" }, 422);
  if (next.tenant_id && !/^[0-9a-z-]{8,64}$/i.test(next.tenant_id)) return c.json({ error: "tenant_id is your Microsoft 365 tenant ID (a GUID).", field: "tenant_id" }, 422);
  // A connected install keeps its tenant: connect another tenant as a new install.
  if (next.tenant_id && i.status === "active" && next.tenant_id !== i.tenant_key) return c.json({ error: "This install is connected to another tenant. Connect the other tenant as a new install.", field: "tenant_id" }, 409);
  for (const k of TEAMS_SECRET_NAMES) if (next[k]) await setSecret(i.id, k, next[k]!, c.get("userId"));
  resetInstallCaches(i.id);
  return c.json({ stored: Object.keys(next), credentials: await secretPresence(i.id, TEAMS_SECRET_NAMES) });
});

teamsAdminRoutes.post("/installs/:id/claim", async (c) => {
  const denied = await assertAdmin(c);
  if (denied) return denied;
  const i = await teamsInstall(c);
  if (!i) return c.json({ error: "Not found" }, 404);
  if (i.status !== "pending") return c.json({ error: "This install is already connected." }, 409);
  const creds = await secretPresence(i.id, TEAMS_SECRET_NAMES);
  if (!creds.app_id || !creds.app_password || !creds.tenant_id) return c.json({ error: "Save the bot's App ID, client secret and your tenant ID first." }, 409);
  const out = await newClaimCode(i, c.get("userId"));
  return c.json({ ...out, next: "Open Teams, start a chat with the Nest app, and send it this code. The code works once, for 15 minutes." }, 201);
});

teamsAdminRoutes.get("/installs/:id/manifest", async (c) => {
  const denied = await assertAdmin(c);
  if (denied) return denied;
  const i = await teamsInstall(c);
  if (!i) return c.json({ error: "Not found" }, 404);
  const appId = await getSecret(i.id, "app_id");
  if (!appId) return c.json({ error: "Save the bot's App ID first." }, 409);
  if (!config.PUBLIC_BASE_URL) return c.json({ error: "Set the server's public base URL first (Server settings → Basic)." }, 409);
  return c.json({ manifest: buildTeamsManifest({ baseUrl: config.PUBLIC_BASE_URL, appId }) });
});
