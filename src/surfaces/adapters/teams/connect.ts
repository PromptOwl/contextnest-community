/**
 * Connect Teams (PO-2014; Slack's adapters/slack/connect.ts, PRD §D1–D5, D8):
 * a signed-in person links their own Microsoft account from the Account page
 * with Microsoft sign-in (OpenID Connect, authorization code + PKCE).
 *
 * Signed-in routes, mounted inside the Teams admin routes (404 unless
 * FEATURE_SURFACES_TEAMS):
 *   GET    /connection        the Account card: the tenant, this person's link, the install prompt
 *   PATCH  /connection        the person's on/off switch for Teams approval messages
 *   DELETE /connection        Disconnect: revokes the person's own link at once
 *   GET    /connect/start     → login.microsoftonline.com/<tenant>/oauth2/v2.0/authorize
 *   GET    /connect/callback  Microsoft returns here
 *
 * The sign-in uses the server's own single-tenant bot app (its App ID and
 * client secret). The state is single use, lasts 10 minutes and is bound to
 * the browser session and user (`surface_oauth_states`, purpose
 * `teams_connect`). The ID token is checked against Microsoft's published keys
 * (signature, audience, expiry, issuer = its own tenant) and the nonce. Only
 * a member (not a guest, by Graph /me userType) of the connected tenant can
 * link. Microsoft's user tokens are used once, to read the account type and
 * the tenant's name, and never kept.
 */
import { Hono, type Context } from "hono";
import { createHash, randomBytes, timingSafeEqual } from "crypto";
import { jwtVerify, type JWTPayload } from "jose";
import type { AuthEnv } from "../../../auth/middleware.js";
import { discover } from "../../../auth/oidc.js";
import { credentialMayContribute } from "../../../governance/org-contribution.js";
import { config } from "../../../config.js";
import { getDb } from "../../../db/client.js";
import { tryConsume } from "../../../shared/rate-limit.js";
import { ORG_ID } from "../../flags.js";
import type { InstallRow } from "../../services/install-store.js";
import { getSecret } from "../../services/secret-store.js";
import { ConnectRefused, activeLinkForUser, latestLinkForUser, linkByOAuth, revokeLink, setApprovalsDm } from "../../services/identity-service.js";
import { logCaught } from "../../log.js";
import { done, OAUTH_STATE_TTL_MS, safeReturnPath, sessionBinding } from "../slack/routes.js";
import { GRAPH_API } from "./api.js";

type C = Context<AuthEnv>;

export const MS_LOGIN = "https://login.microsoftonline.com/";
export const CONNECT_PURPOSE = "teams_connect";
export const CONNECT_SCOPES = "openid profile email User.Read";
const CONNECT_LIMIT = { max: 20, windowMs: 60 * 60_000 };
const CONNECT_RETURN = "/account";
const ACCOUNT_LINK = { href: "/account", label: "Back to Account" };
const NOTHING = "Nothing was connected.";
/** Microsoft's answer when the person hasn't installed the Nest app in personal scope. */
export const BOT_NOT_INSTALLED = "BotNotInConversationRoster";

/** A sign-in result: a Teams page in a browser (with the way back to Account), JSON otherwise. */
const page = (c: C, status: number, message: string, extra: Record<string, unknown> = {}) => done(c, status, message, extra, { link: ACCOUNT_LINK, title: "Teams" });

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const iso = (ms: number) => new Date(ms).toISOString();
const str = (v: unknown) => (typeof v === "string" && v ? v : "");
const sameHex = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** The server's Teams install (one single-tenant bot per server). */
async function teamsInstall(): Promise<InstallRow | null> {
  return ((await getDb().get("SELECT * FROM surface_installs WHERE surface = 'teams' AND status = 'active' ORDER BY created_at LIMIT 1")) as InstallRow | undefined) ?? null;
}

export const connectRedirect = () => `${(config.PUBLIC_BASE_URL || "").replace(/\/+$/, "")}/surfaces/teams/connect/callback`;
/** Where a person installs the Nest app for themselves (personal scope). */
export const installUrl = (appId: string) => `https://teams.microsoft.com/l/app/${encodeURIComponent(appId)}`;

export const teamsConnectRoutes = new Hono<AuthEnv>();

// ─── the Account card ───────────────────────────────────────────────────────

teamsConnectRoutes.get("/connection", async (c) => {
  if (!credentialMayContribute(c)) return c.json({ error: "Your Teams connection can only be read with your own full credential." }, 403);
  const install = await teamsInstall();
  if (!install) return c.json({ available: false, state: "not_connected", connection: null });
  const userId = c.get("userId");
  const appId = await getSecret(install.id, "app_id");
  const latest = await latestLinkForUser(install.id, userId);
  const active = latest?.status === "active" ? latest : null;
  const state = active ? "connected" : latest?.revoked_by && latest.revoked_by !== userId ? "needs_reconnect" : "not_connected";
  // EX-13: Teams refused the last request because the app isn't installed for this person.
  const failed = active
    ? ((await getDb().get("SELECT error FROM surface_approval_dms WHERE link_id = ? ORDER BY created_at DESC LIMIT 1", [active.id])) as { error: string | null } | undefined)
    : undefined;
  // Only Teams' "bot not installed" answer; a 429 or 5xx says nothing about the install.
  const needsInstall = failed?.error === BOT_NOT_INSTALLED;
  return c.json({
    available: true,
    install_id: install.id,
    tenant_id: install.tenant_key,
    tenant_name: install.team_name ?? null,
    state,
    connection: active ? { link_id: active.id, aad_object_id: active.surface_user_id, method: active.method, approvals_dm: active.approvals_dm !== 0, since: active.created_at } : null,
    install_url: appId ? installUrl(appId) : null,
    needs_install: needsInstall,
    install_prompt: needsInstall
      ? "Teams couldn't deliver your approval requests. Install the Nest app in Teams, then they arrive there."
      : "To get approval requests in Teams, install the Nest app in Teams.",
  });
});

async function ownLink(c: C) {
  const install = await teamsInstall();
  return install ? activeLinkForUser(install.id, c.get("userId")) : null;
}

teamsConnectRoutes.patch("/connection", async (c) => {
  if (!credentialMayContribute(c)) return c.json({ error: "Your Teams connection can only be changed with your own full credential." }, 403);
  const body = (await c.req.json().catch(() => null)) as { approvals_dm?: unknown } | null;
  if (!body || typeof body.approvals_dm !== "boolean") return c.json({ error: "approvals_dm must be true or false" }, 422);
  const link = await ownLink(c);
  if (!link) return c.json({ error: "You're not connected to Teams." }, 404);
  const updated = await setApprovalsDm(link.id, body.approvals_dm);
  return c.json({ link_id: updated.id, approvals_dm: updated.approvals_dm !== 0 });
});

teamsConnectRoutes.delete("/connection", async (c) => {
  if (!credentialMayContribute(c)) return c.json({ error: "Your Teams connection can only be changed with your own full credential." }, 403);
  const link = await ownLink(c);
  if (!link) return c.json({ error: "You're not connected to Teams." }, 404);
  await revokeLink({ linkId: link.id, byUserId: c.get("userId"), reason: "Disconnected from the Account page" });
  return c.json({ ok: true, link_id: link.id });
});

// ─── the sign-in ────────────────────────────────────────────────────────────

teamsConnectRoutes.get("/connect/start", async (c) => {
  const userId = c.get("userId");
  const bindingHash = sessionBinding(c);
  if (!bindingHash || !credentialMayContribute(c)) {
    return page(c, 403, "Open Connect Teams from your Account page in a signed-in browser, not with an API key.");
  }
  const install = await teamsInstall();
  if (!install) return page(c, 409, "Teams isn't connected to ContextNest yet. Ask an administrator to connect your organization.");
  if (!config.PUBLIC_BASE_URL) return page(c, 422, "Teams can't connect yet. Ask a server admin to set the public base URL (Server settings → Basic).");
  if (await activeLinkForUser(install.id, userId)) return page(c, 409, "You're already connected to Teams. Disconnect first to connect a different Microsoft account.");
  const appId = await getSecret(install.id, "app_id");
  if (!appId || !(await getSecret(install.id, "app_password"))) return page(c, 409, "An administrator must finish setting up the Teams app before you can connect.");
  // An abuse guard, not a quota (per process, as Connect Slack's).
  if (!tryConsume(`teams-connect:${userId}`, CONNECT_LIMIT)) return page(c, 429, "Too many Connect Teams attempts. Try again in an hour.");

  const state = randomBytes(32).toString("base64url");
  const nonce = randomBytes(16).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const now = Date.now();
  // No PKCE verifier outlives its state: expired sign-ins go now (the purge sweep also removes them).
  await getDb().run("DELETE FROM surface_oauth_states WHERE purpose = ? AND expires_at <= ?", [CONNECT_PURPOSE, iso(now)]);
  await getDb().run(
    `INSERT INTO surface_oauth_states (state_hash, install_id, org_id, user_id, session_hash, nest_id, expires_at, created_at, return_to, purpose, nonce_hash, pkce_verifier)
     VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?)`,
    [sha(state), install.id, ORG_ID, userId, bindingHash, iso(now + OAUTH_STATE_TTL_MS), iso(now), safeReturnPath(c.req.query("return_to")) ?? CONNECT_RETURN, CONNECT_PURPOSE, sha(nonce), verifier],
  );
  const url = new URL(`${MS_LOGIN}${encodeURIComponent(install.tenant_key)}/oauth2/v2.0/authorize`);
  url.searchParams.set("client_id", appId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("response_mode", "query");
  url.searchParams.set("scope", CONNECT_SCOPES);
  url.searchParams.set("redirect_uri", connectRedirect());
  url.searchParams.set("state", state);
  url.searchParams.set("nonce", nonce);
  url.searchParams.set("code_challenge", createHash("sha256").update(verifier).digest("base64url"));
  url.searchParams.set("code_challenge_method", "S256");
  return c.redirect(url.toString(), 302);
});

type StateRow = {
  state_hash: string;
  install_id: string;
  user_id: string;
  session_hash: string;
  expires_at: string;
  used_at: string | null;
  return_to: string | null;
  purpose: string | null;
  nonce_hash: string | null;
  pkce_verifier: string | null;
};

teamsConnectRoutes.get("/connect/callback", async (c) => {
  const state = c.req.query("state") ?? "";
  const code = c.req.query("code") ?? "";
  const msError = c.req.query("error");
  if (msError) {
    const cancelled = msError === "access_denied";
    return page(c, 400, cancelled ? `You cancelled the Microsoft sign-in. ${NOTHING}` : `Microsoft returned an error: ${msError.slice(0, 100)}. ${NOTHING} Try again from your Account page.`);
  }
  const bindingHash = sessionBinding(c);
  if (!state || !code || !bindingHash) return page(c, 400, `This sign-in link isn't valid. ${NOTHING} Start again from your Account page.`);
  const row = (await getDb().get("SELECT * FROM surface_oauth_states WHERE state_hash = ?", [sha(state)])) as StateRow | undefined;
  const sameSession = !!row && sameHex(row.session_hash, bindingHash) && row.user_id === c.get("userId");
  if (!row || row.purpose !== CONNECT_PURPOSE || !row.nonce_hash || !row.pkce_verifier || row.used_at || Date.parse(row.expires_at) <= Date.now() || !sameSession) {
    return page(c, 403, `This sign-in link expired, was already used, or was opened in a different browser. ${NOTHING} Start again from your Account page.`);
  }
  const used = await getDb().run("UPDATE surface_oauth_states SET used_at = ?, pkce_verifier = NULL WHERE state_hash = ? AND used_at IS NULL", [iso(Date.now()), row.state_hash]);
  if (used.changes === 0) return page(c, 403, `This sign-in link was already used. ${NOTHING}`);
  const install = (await getDb().get("SELECT * FROM surface_installs WHERE id = ?", [row.install_id])) as InstallRow | undefined;
  if (!install || install.surface !== "teams" || install.status !== "active") return page(c, 404, `Teams is no longer connected to ContextNest. ${NOTHING}`);
  const appId = await getSecret(install.id, "app_id");
  const secret = await getSecret(install.id, "app_password");
  if (!appId || !secret) return page(c, 409, `The Teams app isn't set up on this server any more. ${NOTHING}`);

  let tok: Record<string, any>;
  try {
    const res = await fetch(`${MS_LOGIN}${encodeURIComponent(install.tenant_key)}/oauth2/v2.0/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: appId,
        client_secret: secret,
        grant_type: "authorization_code",
        code,
        redirect_uri: connectRedirect(),
        code_verifier: row.pkce_verifier,
        scope: CONNECT_SCOPES,
      }).toString(),
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    tok = (await res.json().catch(() => ({}))) as Record<string, any>;
    if (!res.ok) throw new Error(str(tok.error) || `http_${res.status}`);
  } catch (err) {
    logCaught("connect", err, { install: install.id, call: "teams_token" }, "warn");
    return page(c, 502, `Microsoft didn't accept the sign-in. ${NOTHING} Try again from your Account page.`);
  }
  // The user token proves who signed in and reads the tenant's name; it is never stored.
  return finish(c, row, install, appId, str(tok.id_token), str(tok.access_token));
});

async function finish(c: C, row: StateRow, install: InstallRow, appId: string, idToken: string, userToken: string): Promise<Response> {
  const unverified = () => page(c, 403, `Microsoft's sign-in couldn't be verified. ${NOTHING} Try again from your Account page.`);
  if (!idToken) return unverified();
  let jwks;
  try {
    ({ jwks } = await discover(`${MS_LOGIN}${install.tenant_key}/v2.0`));
  } catch (err) {
    logCaught("connect", err, { install: install.id, call: "teams_discovery" }, "warn");
    return page(c, 502, `ContextNest couldn't reach Microsoft to check the sign-in. ${NOTHING} Try again in a minute.`);
  }
  let claims: JWTPayload;
  try {
    ({ payload: claims } = await jwtVerify(idToken, jwks, { audience: appId, algorithms: ["RS256"], clockTolerance: 300 }));
  } catch (err) {
    logCaught("connect", err, { install: install.id, call: "teams_id_token" }, "warn");
    return unverified();
  }
  const tid = str(claims.tid);
  const oid = str(claims.oid);
  // The issuer is the tenant the person signed in to; it must name the token's own tenant.
  if (!tid || !oid || claims.iss !== `${MS_LOGIN}${tid}/v2.0`) return unverified();
  if (!str(claims.nonce) || !sameHex(sha(str(claims.nonce)), row.nonce_hash!)) return unverified();

  if (tid !== install.tenant_key) {
    return page(c, 403, `This organization isn't connected to ContextNest. ${NOTHING} Sign in with your account in the organization your team connected, or ask an administrator.`);
  }
  // Guests can't connect, as in Slack. Entra sends `acct` only as an optional
  // claim, so Graph /me (User.Read) says the account's type; no answer, no link.
  const kind = userToken ? await userType(userToken, install.id) : null;
  if (kind === "Guest" || claims.acct === 1) {
    return page(c, 403, `Guest accounts can't connect to ContextNest. ${NOTHING} Sign in with an account that belongs to your organization.`);
  }
  if (kind !== "Member") {
    return page(c, 502, `ContextNest couldn't check your Microsoft account with Microsoft. ${NOTHING} Try again in a minute.`);
  }
  const tenantName = userToken ? await orgName(userToken, install.id) : null;

  let link;
  let created: boolean;
  try {
    ({ link, created } = await linkByOAuth({ installId: install.id, surfaceUserId: oid, communityUserId: row.user_id, surfaceEmail: str(claims.preferred_username) || str(claims.email) || null }));
  } catch (err) {
    if (!(err instanceof ConnectRefused)) throw err;
    if (err.code === "linked_to_someone_else") {
      return page(c, 409, `That Microsoft account is already linked to another ContextNest account. ${NOTHING} Ask an administrator to remove that link first.`);
    }
    return page(c, 409, `You're already connected to another Microsoft account. ${NOTHING} Disconnect first to connect a different one.`);
  }
  if (tenantName && tenantName !== install.team_name) {
    await getDb()
      .run("UPDATE surface_installs SET team_name = ? WHERE id = ?", [tenantName, install.id])
      .catch((err) => logCaught("connect", err, { install: install.id, call: "tenant_name" }, "warn"));
  }
  const label = tenantName || install.team_name || "your organization";
  const message = `Connected as ${str(claims.name) || "you"} in ${label}.`;
  if (!(c.req.header("Accept") || "").includes("application/json")) {
    const to = new URL(safeReturnPath(row.return_to) ?? CONNECT_RETURN, "http://app.invalid");
    to.searchParams.set("teams", "connected");
    return c.redirect(`${to.pathname}${to.search}`, 302);
  }
  return page(c, 200, message, { link_id: link.id, install_id: install.id, created });
}

/** The signed-in account's userType ("Member" or "Guest") from Graph /me; null when the read fails. */
async function userType(userToken: string, installId: string): Promise<string | null> {
  try {
    const res = await fetch(`${GRAPH_API}me?$select=userType`, { headers: { Authorization: `Bearer ${userToken}` }, redirect: "error", signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`http_${res.status}`);
    return str(((await res.json()) as { userType?: unknown }).userType) || null;
  } catch (err) {
    logCaught("connect", err, { install: installId, call: "teams_me" }, "warn");
    return null;
  }
}

/** The tenant's display name (Graph /organization, readable with User.Read). */
async function orgName(userToken: string, installId: string): Promise<string | null> {
  try {
    const res = await fetch(`${GRAPH_API}organization?$select=displayName`, { headers: { Authorization: `Bearer ${userToken}` }, redirect: "error", signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return null;
    const j = (await res.json()) as { value?: Array<{ displayName?: unknown }> };
    return str(j.value?.[0]?.displayName).slice(0, 200) || null;
  } catch (err) {
    logCaught("connect", err, { install: installId, call: "teams_org_name" }, "warn");
    return null;
  }
}
