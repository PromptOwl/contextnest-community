/**
 * Connect Slack (PO-1762, PRD §D1–D5, D8): a signed-in person links their own
 * Slack account from the Account page with Sign in with Slack (OpenID Connect).
 *
 * Signed-in routes, mounted inside surfacesRoutes at /slack:
 *   GET    /connection             the Account card: workspaces and this person's link in each
 *   PATCH  /connection             the person's on/off switch for Slack DMs (D1)
 *   DELETE /connection             Disconnect (D8): revokes the person's own link at once
 *   GET    /connect/start          → https://slack.com/openid/connect/authorize
 *   GET    /oauth/callback/connect Slack returns here
 *
 * The sign-in is separate from the app install: Slack refuses Sign in with
 * Slack scopes next to any other scope. The state is single use, lasts 10
 * minutes and is bound to the browser session and user, as for the install
 * (`surface_oauth_states`, purpose `connect`; the install callback refuses
 * it). PKCE (S256) and a nonce guard the code and the ID token. The ID token
 * is checked against Slack's published keys (issuer, audience, expiry), and
 * the user token is revoked at once: nothing secret is kept per person (D5).
 */
import { DM_SWITCHES, type DmSwitch } from "../../core/personal-model.js";
import { getSettings } from "../../services/settings-service.js";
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
import { homeTenant, type InstallRow } from "../../services/install-store.js";
import { getSecret } from "../../services/secret-store.js";
import {
  ConnectRefused,
  activeLinkForUser,
  getProfile,
  latestLinkForUser,
  linkByOAuth,
  revokeLink,
  setDmSwitches,
  type LinkRow,
} from "../../services/identity-service.js";
import { memberVerdict } from "../../core/identity-rules.js";
import { logCaught } from "../../log.js";
import { slackUrls, USER_SCOPES } from "./manifest.js";
import { slackCall, slackErrorCode } from "./api.js";
import { done, hostedCreds, OAUTH_STATE_TTL_MS, safeReturnPath, sessionBinding, urlRefusal } from "./routes.js";

type C = Context<AuthEnv>;

export const SLACK_ISSUER = "https://slack.com";
export const SLACK_AUTHORIZE_URL = "https://slack.com/openid/connect/authorize";
/** Sign in with Slack's scopes, asked for in each person's own sign-in (not declared in the manifest). Slack refuses them next to any other scope. */
export const CONNECT_SCOPES = USER_SCOPES.join(" ");
/** Per person: enough for retries and several tabs, not for a loop. */
export const CONNECT_LIMIT = { max: 20, windowMs: 60 * 60_000 };
export const CONNECT_RETURN = "/account";
const ACCOUNT_LINK = { href: "/account", label: "Back to Account" };
const NOTHING = "Nothing was connected.";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const iso = (ms: number) => new Date(ms).toISOString();
const str = (v: unknown) => (typeof v === "string" && v ? v : "");
function sameHex(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Workspaces a person can connect to: live Slack installs. */
async function slackWorkspaces(): Promise<InstallRow[]> {
  return (await getDb().all(
    "SELECT * FROM surface_installs WHERE surface = 'slack' AND status = 'active' AND team_id IS NOT NULL ORDER BY created_at",
  )) as InstallRow[];
}

/** The same, with names filled in: an install older than the `team_name` column asks Slack once (auth.test needs no scope). */
export async function workspacesWithNames(): Promise<InstallRow[]> {
  return Promise.all(
    (await slackWorkspaces()).map(async (w) => {
      if (w.team_name) return w;
      try {
        const token = await getSecret(w.id, "bot_token");
        const name = token ? str((await slackCall("auth.test", {}, { token })).team).slice(0, 200) : "";
        if (!name) return w;
        await getDb().run("UPDATE surface_installs SET team_name = ? WHERE id = ? AND team_name IS NULL", [name, w.id]);
        return { ...w, team_name: name };
      } catch (err) {
        logCaught("connect", err, { install: w.id, call: "auth.test" }, "warn");
        return w;
      }
    }),
  );
}

async function appCreds(install: InstallRow): Promise<{ clientId: string | null; clientSecret: string | null }> {
  if (install.mode === "hosted") {
    const h = hostedCreds();
    return { clientId: h.clientId || null, clientSecret: h.clientSecret || null };
  }
  return { clientId: await getSecret(install.id, "client_id"), clientSecret: await getSecret(install.id, "client_secret") };
}

/** A subpath of the install's configured Redirect URL, so no new URL is needed in the Slack app (PRD F3). */
export function connectRedirect(install: Pick<InstallRow, "id" | "mode">): string {
  return `${slackUrls(config.PUBLIC_BASE_URL, install.mode === "hosted" ? "hosted" : install.id).redirect}/connect`;
}

/** The name Slack shows for a person, from the profile cache; their id when unknown. */
async function slackName(installId: string, slackUserId: string): Promise<string> {
  const p = await getProfile(installId, slackUserId, { cacheOnly: true }).catch(() => null);
  return p?.display_name || slackUserId;
}

/**
 * The person's active link in one workspace: the one `install_id` names, or
 * their only one. Several and none named: the caller must choose.
 */
async function ownLink(c: C, installId: string | null | undefined): Promise<LinkRow | Response | null> {
  const userId = c.get("userId");
  if (installId) return activeLinkForUser(installId, userId);
  const links: LinkRow[] = [];
  for (const w of await slackWorkspaces()) {
    const l = await activeLinkForUser(w.id, userId);
    if (l) links.push(l);
  }
  if (links.length > 1) return c.json({ error: "You're connected in more than one Slack workspace. Say which one with install_id." }, 422);
  return links[0] ?? null;
}

const dmSwitchesOf = (l: LinkRow) => Object.fromEntries(DM_SWITCHES.map((k) => [k, l[k] !== 0])) as Record<DmSwitch, boolean>;

export const slackConnectRoutes = new Hono<AuthEnv>();

// ─── the Account card ───────────────────────────────────────────────────────

slackConnectRoutes.get("/connection", async (c) => {
  if (!credentialMayContribute(c)) return c.json({ error: "Your Slack connection can only be read with your own full credential." }, 403);
  const userId = c.get("userId");
  const workspaces = [];
  for (const w of await workspacesWithNames()) {
    const latest = await latestLinkForUser(w.id, userId);
    const active = latest?.status === "active" ? latest : null;
    // Reconnect only when someone else (an administrator) removed the link.
    const state = active ? "connected" : latest?.revoked_by && latest.revoked_by !== userId ? "needs_reconnect" : "not_connected";
    workspaces.push({
      install_id: w.id,
      team_id: w.team_id,
      team_name: w.team_name ?? null,
      state,
      connection: active
        ? {
            link_id: active.id,
            slack_user_id: active.surface_user_id,
            slack_name: await slackName(w.id, active.surface_user_id),
            method: active.method,
            ...dmSwitchesOf(active),
            since: active.created_at,
          }
        : null,
    });
  }
  // personal_dm: whether this server sends assignments, comments and mentions at all.
  return c.json({ available: workspaces.length > 0, personal_dm: (await getSettings()).personal_dm, workspaces });
});

slackConnectRoutes.patch("/connection", async (c) => {
  if (!credentialMayContribute(c)) return c.json({ error: "Your Slack connection can only be changed with your own full credential." }, 403);
  const body = (await c.req.json().catch(() => null)) as ({ install_id?: unknown } & Partial<Record<DmSwitch, unknown>>) | null;
  const named = DM_SWITCHES.filter((k) => body?.[k] !== undefined);
  if (!body || !named.length) return c.json({ error: `Name a switch to change: ${DM_SWITCHES.join(", ")}` }, 422);
  const bad = named.find((k) => typeof body[k] !== "boolean");
  if (bad) return c.json({ error: `${bad} must be true or false` }, 422);
  const link = await ownLink(c, typeof body.install_id === "string" ? body.install_id : null);
  if (link instanceof Response) return link;
  if (!link) return c.json({ error: "You're not connected to Slack." }, 404);
  const updated = await setDmSwitches(link.id, Object.fromEntries(named.map((k) => [k, body[k] as boolean])));
  return c.json({ link_id: updated.id, ...dmSwitchesOf(updated) });
});

slackConnectRoutes.delete("/connection", async (c) => {
  if (!credentialMayContribute(c)) return c.json({ error: "Your Slack connection can only be changed with your own full credential." }, 403);
  const link = await ownLink(c, c.req.query("install_id"));
  if (link instanceof Response) return link;
  if (!link) return c.json({ error: "You're not connected to Slack." }, 404);
  await revokeLink({ linkId: link.id, byUserId: c.get("userId"), reason: "Disconnected from the Account page" });
  return c.json({ ok: true, link_id: link.id });
});

// ─── D2: the sign-in ────────────────────────────────────────────────────────

slackConnectRoutes.get("/connect/start", async (c) => {
  const userId = c.get("userId");
  const bindingHash = sessionBinding(c);
  if (!bindingHash || !credentialMayContribute(c)) {
    return done(c, 403, "Open Connect Slack from your Account page in a signed-in browser, not with an API key.", {}, { link: ACCOUNT_LINK });
  }
  const workspaces = await slackWorkspaces();
  const wanted = c.req.query("install_id");
  let install: InstallRow | undefined;
  if (wanted) {
    install = workspaces.find((w) => w.id === wanted);
    if (!install) return done(c, 404, "That Slack workspace isn't connected to ContextNest.", {}, { link: ACCOUNT_LINK });
  } else if (workspaces.length === 0) {
    return done(c, 409, "Slack isn't connected to ContextNest yet. Ask an administrator to connect your workspace.", {}, { link: ACCOUNT_LINK });
  } else if (workspaces.length > 1) {
    return done(c, 422, "Choose the Slack workspace to connect from your Account page.", { workspaces: workspaces.map((w) => ({ install_id: w.id, team_name: w.team_name ?? null })) }, { link: ACCOUNT_LINK });
  } else {
    install = workspaces[0];
  }
  const refused = urlRefusal(c, false);
  if (refused) return refused;
  const mine = await activeLinkForUser(install.id, userId);
  if (mine) {
    return done(c, 409, `You're already connected as @${await slackName(install.id, mine.surface_user_id)}. Disconnect first to connect a different Slack account.`, {}, { link: ACCOUNT_LINK });
  }
  const { clientId, clientSecret } = await appCreds(install);
  if (!clientId || !clientSecret) return done(c, 409, "An administrator must finish setting up the Slack app before you can connect.", {}, { link: ACCOUNT_LINK });
  // An abuse guard, not a quota: the counter lives in this process's memory, so it resets on restart
  // and each server instance counts on its own.
  if (!tryConsume(`slack-connect:${userId}`, CONNECT_LIMIT)) return done(c, 429, "Too many Connect Slack attempts. Try again in an hour.", {}, { link: ACCOUNT_LINK });

  const state = randomBytes(32).toString("base64url");
  const nonce = randomBytes(16).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const now = Date.now();
  await getDb().run(
    `INSERT INTO surface_oauth_states (state_hash, install_id, org_id, user_id, session_hash, nest_id, expires_at, created_at, return_to, purpose, nonce_hash, pkce_verifier)
     VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?, 'connect', ?, ?)`,
    [sha(state), install.id, ORG_ID, userId, bindingHash, iso(now + OAUTH_STATE_TTL_MS), iso(now), safeReturnPath(c.req.query("return_to")) ?? CONNECT_RETURN, sha(nonce), verifier],
  );
  const url = new URL(SLACK_AUTHORIZE_URL);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", CONNECT_SCOPES);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", connectRedirect(install));
  url.searchParams.set("state", state);
  url.searchParams.set("nonce", nonce);
  url.searchParams.set("team", install.team_id!);
  url.searchParams.set("code_challenge", createHash("sha256").update(verifier).digest("base64url"));
  url.searchParams.set("code_challenge_method", "S256");
  return c.redirect(url.toString(), 302);
});

// ─── D3–D5: Slack returns ───────────────────────────────────────────────────

/**
 * Slack's own `error` on the way back. Slack accepts the sign-in scopes when
 * the app doesn't declare them (PRD F1, F4), so a scope error is not expected.
 * If one comes, declaring the three user scopes in the app is the fix to try.
 */
export function connectErrorMessage(code: string): string {
  if (code === "access_denied") return `You cancelled the Slack sign-in. ${NOTHING} To try again, click Connect Slack on your Account page.`;
  if (code === "invalid_scope" || code === "invalid_scopes" || code === "missing_scope") {
    return `Slack refused the sign-in with a scope error. ${NOTHING} Ask your administrator to add the user scopes openid, email and profile to the Slack app (OAuth & Permissions → User Token Scopes in Slack's app settings).`;
  }
  if (code === "invalid_team_for_non_distributed_app") {
    return `This Slack app works only in the workspace it was made in. ${NOTHING} Sign in to the workspace your team connected.`;
  }
  return `Slack returned an error: ${code.slice(0, 100)}. ${NOTHING} To try again, click Connect Slack on your Account page.`;
}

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

slackConnectRoutes.get("/oauth/callback/connect", async (c) => {
  const state = c.req.query("state") ?? "";
  const code = c.req.query("code") ?? "";
  const slackError = c.req.query("error");
  if (slackError) return done(c, 400, connectErrorMessage(slackError), {}, { link: ACCOUNT_LINK });
  const bindingHash = sessionBinding(c);
  if (!state || !code || !bindingHash) return done(c, 400, `This sign-in link isn't valid. ${NOTHING} Start again from your Account page.`, {}, { link: ACCOUNT_LINK });
  const row = (await getDb().get("SELECT * FROM surface_oauth_states WHERE state_hash = ?", [sha(state)])) as StateRow | undefined;
  const sameSession = !!row && sameHex(row.session_hash, bindingHash) && row.user_id === c.get("userId");
  if (!row || row.purpose !== "connect" || !row.nonce_hash || !row.pkce_verifier || row.used_at || Date.parse(row.expires_at) <= Date.now() || !sameSession) {
    return done(c, 403, `This sign-in link expired, was already used, or was opened in a different browser. ${NOTHING} Finish the Slack sign-in in the same browser within 10 minutes. Start again from your Account page.`, {}, { link: ACCOUNT_LINK });
  }
  // Consume first (compare-and-set), and drop the verifier with it.
  const used = await getDb().run("UPDATE surface_oauth_states SET used_at = ?, pkce_verifier = NULL WHERE state_hash = ? AND used_at IS NULL", [iso(Date.now()), row.state_hash]);
  if (used.changes === 0) return done(c, 403, `This sign-in link was already used. ${NOTHING}`, {}, { link: ACCOUNT_LINK });
  const install = (await getDb().get("SELECT * FROM surface_installs WHERE id = ?", [row.install_id])) as InstallRow | undefined;
  if (!install || install.surface !== "slack" || install.status !== "active") return done(c, 404, `This Slack workspace is no longer connected to ContextNest. ${NOTHING}`, {}, { link: ACCOUNT_LINK });
  const { clientId, clientSecret } = await appCreds(install);
  if (!clientId || !clientSecret) return done(c, 409, `The Slack app isn't set up on this server any more. ${NOTHING}`, {}, { link: ACCOUNT_LINK });

  let tok: Record<string, any>;
  try {
    tok = await slackCall("openid.connect.token", {
      client_id: clientId,
      client_secret: clientSecret,
      code,
      redirect_uri: connectRedirect(install),
      code_verifier: row.pkce_verifier,
    });
  } catch (err) {
    logCaught("connect", err, { install: install.id, call: "openid.connect.token" }, "warn");
    return done(c, 502, `Slack didn't accept the sign-in (${slackErrorCode(err)}). ${NOTHING} Try again from your Account page.`, {}, { link: ACCOUNT_LINK });
  }
  const userToken = str(tok.access_token);
  try {
    return await finish(c, row, install, clientId, str(tok.id_token));
  } finally {
    // D5: the user token is only proof of who signed in. Sign it out at once, whatever happened.
    if (userToken) await slackCall("auth.revoke", {}, { token: userToken }).catch((err) => logCaught("connect", err, { install: install.id, call: "auth.revoke" }, "warn"));
  }
});

/** D3: the ID token's email is saved on the link only when Slack marks it verified. */
const verifiedEmail = (claims: Record<string, unknown>): string => (claims.email_verified === true ? str(claims.email) : "");

async function finish(c: C, row: StateRow, install: InstallRow, clientId: string, idToken: string): Promise<Response> {
  const unverified = () => done(c, 403, `Slack's sign-in couldn't be verified. ${NOTHING} Try again from your Account page.`, {}, { link: ACCOUNT_LINK });
  if (!idToken) return unverified();
  let jwks;
  try {
    ({ jwks } = await discover(SLACK_ISSUER));
  } catch (err) {
    logCaught("connect", err, { install: install.id, call: "discovery" }, "warn");
    return done(c, 502, `ContextNest couldn't reach Slack to check the sign-in. ${NOTHING} Try again in a minute.`, {}, { link: ACCOUNT_LINK });
  }
  let claims: JWTPayload;
  try {
    ({ payload: claims } = await jwtVerify(idToken, jwks, { issuer: SLACK_ISSUER, audience: clientId, algorithms: ["RS256"] }));
  } catch (err) {
    logCaught("connect", err, { install: install.id, call: "id_token" }, "warn");
    return unverified();
  }
  if (!str(claims.nonce) || !sameHex(sha(str(claims.nonce)), row.nonce_hash!)) return unverified();

  const slackUserId = str(claims["https://slack.com/user_id"]) || str(claims.sub);
  const team = str(claims["https://slack.com/team_id"]);
  const teamName = str(claims["https://slack.com/team_name"]).slice(0, 200);
  if (!slackUserId) return unverified();

  // D3: Slack may sign the person in to another workspace than the one asked for.
  let target: InstallRow | undefined;
  if (team && homeTenant(install) === team) target = install;
  else if (team && install.mode === "hosted") {
    target = (await getDb().get("SELECT * FROM surface_installs WHERE surface = 'slack' AND mode = 'hosted' AND status = 'active' AND team_id = ?", [team])) as InstallRow | undefined;
  }
  if (!target) {
    return done(c, 403, `This Slack workspace isn't connected to ContextNest. ${NOTHING} Sign in to the workspace your team connected, or ask an administrator.`, {}, { link: ACCOUNT_LINK });
  }

  // Bots, deactivated accounts, guests and people from other organizations: the auto-match rule (identity-rules condition 2).
  const profile = await getProfile(target.id, slackUserId, { refresh: true });
  if (!profile) return done(c, 502, `Slack couldn't confirm your account right now. ${NOTHING} Try again in a minute.`, {}, { link: ACCOUNT_LINK });
  const member = memberVerdict(profile, { home_team_id: homeTenant(target), enterprise_id: target.enterprise_id });
  if (!member.ok) {
    const why =
      member.reason === "not_a_member"
        ? "Guests, bots, deactivated accounts and people from other organizations can't connect to ContextNest."
        : "This Slack account isn't a member of the workspace connected to ContextNest.";
    return done(c, 403, `${why} ${NOTHING}`, {}, { link: ACCOUNT_LINK });
  }

  let created: boolean;
  let link: LinkRow;
  try {
    ({ link, created } = await linkByOAuth({ installId: target.id, surfaceUserId: slackUserId, communityUserId: row.user_id, surfaceEmail: verifiedEmail(claims) || profile.email }));
  } catch (err) {
    if (!(err instanceof ConnectRefused)) throw err;
    if (err.code === "linked_to_someone_else") {
      return done(c, 409, `That Slack account is already linked to another ContextNest account. ${NOTHING} Ask an administrator to remove that link first.`, {}, { link: ACCOUNT_LINK });
    }
    return done(c, 409, `You're already connected as @${await slackName(target.id, err.existing.surface_user_id)}. ${NOTHING} Disconnect first to connect a different Slack account.`, {}, { link: ACCOUNT_LINK });
  }
  // The link is made: a failure to refresh the workspace's display name must not turn that into an error.
  if (teamName && teamName !== target.team_name) {
    await getDb()
      .run("UPDATE surface_installs SET team_name = ? WHERE id = ?", [teamName, target.id])
      .catch((err) => logCaught("connect", err, { install: target.id, call: "team_name" }, "warn"));
  }

  const label = teamName || target.team_name || target.team_id;
  const message = `Connected as @${profile.display_name || slackUserId} in ${label}.`;
  if (!(c.req.header("Accept") || "").includes("application/json")) {
    const to = new URL(safeReturnPath(row.return_to) ?? CONNECT_RETURN, "http://app.invalid");
    to.searchParams.set("slack", "connected");
    return c.redirect(`${to.pathname}${to.search}`, 302);
  }
  return done(c, 200, message, { link_id: link.id, install_id: target.id, created });
}
