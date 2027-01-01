/**
 * PO-1762 layer 2 — Connect Slack (PRD §D1–D5, D8): a signed-in person links
 * their own Slack account with Sign in with Slack (OpenID Connect), from the
 * Account page. Examples EX-15 to EX-20 (the link part of EX-20), plus the
 * state, nonce, audience, issuer, signature and PKCE cases.
 *
 * Fakes: a stubbed global fetch plays Slack: the Web API (install exchange,
 * openid.connect.token, auth.revoke, auth.test, users.info), the OpenID discovery
 * document and its key set. ID tokens are signed with a jose RS256 key pair,
 * so the server's real jose verification runs. Every other host fails.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll, afterEach, vi } from "vitest";
import { createHash, randomBytes } from "crypto";
import { generateKeyPair, exportJWK, SignJWT, type CryptoKey } from "jose";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

const BASE = "https://nest.connect.test";
const ISSUER = "https://slack.com";
const CLIENT_ID = "cid.1";
const KID = "slack-test-key";

// ─── fake Slack ──────────────────────────────────────────────────────────────
interface SlackUser {
  id: string;
  team_id: string;
  email?: string;
  name?: string;
  is_bot?: boolean;
  is_restricted?: boolean;
  deleted?: boolean;
}
const slack = {
  calls: [] as Array<{ method: string; params: Record<string, string>; auth: string | null }>,
  users: new Map<string, SlackUser>(),
  oauth: null as null | Record<string, unknown>,
  oidc: null as null | Record<string, unknown>,
  fail: new Map<string, string>(),
  revoked: [] as string[],
};
const netCalls: string[] = [];
const realFetch = globalThis.fetch;
let signingKey: CryptoKey;
let publicJwk: Record<string, unknown>;

function slackUser(u: SlackUser) {
  return {
    id: u.id,
    team_id: u.team_id,
    name: u.name ?? u.id,
    deleted: !!u.deleted,
    is_bot: !!u.is_bot,
    is_restricted: !!u.is_restricted,
    is_ultra_restricted: false,
    is_email_confirmed: true,
    profile: { email: u.email, display_name: u.name ?? u.id, real_name: u.name ?? u.id },
  };
}

async function fakeFetch(url: any, init?: any): Promise<Response> {
  const u = String(url instanceof Request ? url.url : url);
  const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
  if (u === `${ISSUER}/.well-known/openid-configuration`) {
    return json({
      issuer: ISSUER,
      authorization_endpoint: `${ISSUER}/openid/connect/authorize`,
      token_endpoint: `${ISSUER}/api/openid.connect.token`,
      jwks_uri: `${ISSUER}/openid/connect/keys`,
      userinfo_endpoint: `${ISSUER}/api/openid.connect.userInfo`,
    });
  }
  if (u === `${ISSUER}/openid/connect/keys`) return json({ keys: [publicJwk] });
  if (!u.startsWith("https://slack.com/api/")) {
    netCalls.push(u);
    throw new Error(`network guard: ${u}`);
  }
  const method = u.slice("https://slack.com/api/".length).split("?")[0];
  const body = typeof init?.body === "string" ? init.body : init?.body ? String(init.body) : "";
  const params = Object.fromEntries(new URLSearchParams(body));
  const headers = new Headers(init?.headers ?? {});
  slack.calls.push({ method, params, auth: headers.get("authorization") });
  const failing = slack.fail.get(method);
  if (failing) return json({ ok: false, error: failing });
  switch (method) {
    case "oauth.v2.access":
      return json(slack.oauth ?? { ok: false, error: "invalid_code" });
    case "openid.connect.token":
      return json(slack.oidc ?? { ok: false, error: "invalid_code" });
    case "auth.revoke":
      slack.revoked.push(headers.get("authorization") ?? "");
      return json({ ok: true, revoked: true });
    case "users.info": {
      const user = slack.users.get(params.user);
      return json(user ? { ok: true, user: slackUser(user) } : { ok: false, error: "user_not_found" });
    }
    case "auth.test": {
      const team = /xoxb-(\w+)-token/.exec(headers.get("authorization") ?? "")?.[1];
      const name = team && ({ T1: "Acme", T2: "Beta" } as Record<string, string>)[team];
      return json(name ? { ok: true, team: name, team_id: team } : { ok: false, error: "invalid_auth" });
    }
    case "chat.postMessage":
      return json({ ok: true, channel: params.channel, ts: `${Date.now() / 1000}` });
    default:
      return json({ ok: false, error: "unknown_method" });
  }
}

// ─── app state ───────────────────────────────────────────────────────────────
type User = { apiKey: string; userId: string; email: string };
let env: ReturnType<typeof setupTestEnv>;
let app: any;
let root: User; // server admin, installed the app (linked as U_ROOT)
let vic: User;
let alex: User;
let dana: User;
let rita: User;
let sal: User;
let N: string;
let installId: string;
let S: { db: typeof import("../src/db/client.js"); identity: typeof import("../src/surfaces/services/identity-service.js") };

const db = () => S.db.getDb();
const all = (sql: string, p: any[] = []) => db().all(sql, p) as Promise<any[]>;
const one = (sql: string, p: any[] = []) => db().get(sql, p) as Promise<any>;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** Sign in as a browser does. The auth rate limit is reset first: these tests sign in often. */
async function login(email: string): Promise<string> {
  await resetAuthRateLimit();
  const r = await app.request("/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: "testpass" }),
  });
  return (r.headers.get("set-cookie") || "").split(";")[0];
}

/** Install the server's Slack app in workspace T1 ("Acme") the way an admin does. */
async function installWorkspace(team: string, teamName: string) {
  const created = await jsonRequest(app, "POST", "/surfaces/slack/installs", { home_nest_id: N }, root.apiKey);
  expect(created.status).toBe(201);
  const id = created.data.install_id as string;
  const cred = await jsonRequest(app, "PUT", `/surfaces/slack/installs/${id}/credentials`, { client_id: CLIENT_ID, client_secret: "csecret-xyz", signing_secret: "sig-1" }, root.apiKey);
  expect(cred.status).toBe(200);
  const cookie = await login(root.email);
  const start = await app.request(`/surfaces/slack/installs/${id}/oauth/start`, { headers: { Cookie: cookie } });
  expect(start.status).toBe(302);
  const state = new URL(start.headers.get("location")!).searchParams.get("state")!;
  slack.oauth = {
    ok: true,
    access_token: `xoxb-${team}-token`,
    token_type: "bot",
    bot_user_id: "UBOT",
    app_id: "A1",
    team: { id: team, name: teamName },
    enterprise: null,
    is_enterprise_install: false,
    authed_user: { id: "U_ROOT" },
  };
  const cb = await app.request(`/surfaces/slack/oauth/callback?code=c-${team}&state=${encodeURIComponent(state)}`, { headers: { Cookie: cookie, Accept: "application/json" } });
  expect(cb.status).toBe(200);
  return id;
}

type Started = { state: string; nonce: string; challenge: string; url: URL };
async function startConnect(cookie: string, query = ""): Promise<Started> {
  const r = await app.request(`/surfaces/slack/connect/start${query}`, { headers: { Cookie: cookie } });
  expect(r.status).toBe(302);
  const url = new URL(r.headers.get("location")!);
  return { state: url.searchParams.get("state")!, nonce: url.searchParams.get("nonce")!, challenge: url.searchParams.get("code_challenge")!, url };
}

type Claims = { user?: string; team?: string | null; teamName?: string; email?: string; emailVerified?: boolean; nonce?: string; aud?: string; iss?: string; key?: CryptoKey; exp?: number };
async function idToken(started: Started, c: Claims = {}) {
  const user = c.user ?? "U_VIC";
  const team = c.team === undefined ? "T1" : c.team;
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({
    nonce: c.nonce ?? started.nonce,
    email: c.email ?? `${user.toLowerCase()}@slack-mail.test`,
    email_verified: c.emailVerified ?? true,
    name: user,
    "https://slack.com/user_id": user,
    ...(team ? { "https://slack.com/team_id": team, "https://slack.com/team_name": c.teamName ?? "Acme" } : {}),
  })
    .setProtectedHeader({ alg: "RS256", kid: KID })
    .setIssuer(c.iss ?? ISSUER)
    .setSubject(user)
    .setAudience(c.aud ?? CLIENT_ID)
    .setIssuedAt(now)
    .setExpirationTime(c.exp ?? now + 300)
    .sign(c.key ?? signingKey);
}

let tokenSeq = 0;
/** Slack's return to the connect callback, after the person signed in as `c.user`. */
async function finishConnect(cookie: string, started: Started, c: Claims = {}, accept = "application/json") {
  slack.oidc = { ok: true, access_token: `xoxp-user-${++tokenSeq}`, token_type: "Bearer", id_token: await idToken(started, c) };
  return app.request(`/surfaces/slack/oauth/callback/connect?code=code-${tokenSeq}&state=${encodeURIComponent(started.state)}`, {
    headers: { Cookie: cookie, Accept: accept },
  });
}

async function connect(email: string, c: Claims = {}) {
  const cookie = await login(email);
  const started = await startConnect(cookie);
  const res = await finishConnect(cookie, started, c);
  return { cookie, started, res, body: await res.json().catch(() => ({})) };
}

const linksFor = (userId: string) => all("SELECT * FROM surface_identity_links WHERE community_user_id = ? ORDER BY created_at", [userId]);
const activeLinks = (userId: string) => all("SELECT * FROM surface_identity_links WHERE community_user_id = ? AND status = 'active'", [userId]);
const callsOf = (method: string) => slack.calls.filter((x) => x.method === method);
const connection = async (key: string) => (await jsonRequest(app, "GET", "/surfaces/slack/connection", undefined, key)).data;

beforeAll(async () => {
  process.env.FEATURE_WORKFLOW_PLANE = "true";
  process.env.FEATURE_METACOGNITION = "true";
  process.env.FEATURE_SURFACES = "true";
  process.env.SURFACES_BUFFER_KEY = randomBytes(32).toString("base64");
  process.env.PUBLIC_BASE_URL = BASE;
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  signingKey = privateKey;
  publicJwk = { ...(await exportJWK(publicKey)), kid: KID, alg: "RS256", use: "sig" };
  vi.stubGlobal("fetch", fakeFetch);
  env = setupTestEnv();
  app = await createTestApp("key", { superAdmins: ["root@acme.test"] });
  const reg = async (email: string, name: string) => {
    await resetAuthRateLimit();
    return registerUser(app, email, name);
  };
  root = await reg("root@acme.test", "Root");
  vic = await reg("vic@acme.test", "Vic");
  alex = await reg("alex@acme.test", "Alex");
  dana = await reg("dana@acme.test", "Dana");
  rita = await reg("rita@acme.test", "Rita");
  sal = await reg("sal@acme.test", "Sal");
  await resetAuthRateLimit();
  S = { db: await import("../src/db/client.js"), identity: await import("../src/surfaces/services/identity-service.js") };
  const nest = await jsonRequest(app, "POST", "/nests", { name: "Atlas" }, root.apiKey);
  N = nest.data.nest.id;

  slack.users.set("U_ROOT", { id: "U_ROOT", team_id: "T1", email: "root@acme.test", name: "root" });
  // EX-16: Vic's Slack email is not her ContextNest email.
  slack.users.set("U_VIC", { id: "U_VIC", team_id: "T1", email: "vic.personal@mail.test", name: "vic" });
  slack.users.set("U_VIC2", { id: "U_VIC2", team_id: "T1", email: "vic.two@mail.test", name: "vic-two" });
  slack.users.set("U_ALEX", { id: "U_ALEX", team_id: "T1", email: "alex@acme.test", name: "alex" });
  slack.users.set("U_DANA", { id: "U_DANA", team_id: "T1", email: "dana@acme.test", name: "dana" });
  slack.users.set("U_RITA", { id: "U_RITA", team_id: "T1", email: "rita@acme.test", name: "rita" });
  slack.users.set("U_SAL", { id: "U_SAL", team_id: "T1", email: "sal@acme.test", name: "sal" });
  slack.users.set("U_GUEST", { id: "U_GUEST", team_id: "T1", email: "guest@acme.test", name: "guest", is_restricted: true });
  slack.users.set("U_GONE", { id: "U_GONE", team_id: "T1", email: "gone@acme.test", name: "gone", deleted: true });
  slack.users.set("U_EXT", { id: "U_EXT", team_id: "T9", email: "ext@partner.test", name: "ext" });
  slack.users.set("UBOT", { id: "UBOT", team_id: "T1", name: "nest", is_bot: true });
});

afterAll(async () => {
  vi.unstubAllGlobals();
  globalThis.fetch = realFetch;
  for (const k of ["FEATURE_WORKFLOW_PLANE", "FEATURE_METACOGNITION", "FEATURE_SURFACES", "SURFACES_BUFFER_KEY", "PUBLIC_BASE_URL"]) delete process.env[k];
  await env?.cleanup();
});

// ═══ Before any workspace is connected ═══════════════════════════════════════

describe("no Slack workspace connected", () => {
  it("the Account card is hidden: the connection says Slack is not available", async () => {
    const r = await jsonRequest(app, "GET", "/surfaces/slack/connection", undefined, vic.apiKey);
    expect(r.status).toBe(200);
    expect(r.data.available).toBe(false);
    expect(r.data.workspaces).toEqual([]);
  });

  it("Connect Slack refuses and sends nobody to Slack", async () => {
    const cookie = await login(vic.email);
    const r = await app.request("/surfaces/slack/connect/start", { headers: { Cookie: cookie, Accept: "application/json" } });
    expect(r.status).toBe(409);
    expect((await r.json()).message).toMatch(/isn't connected to ContextNest/);
  });

  it("connects the workspace (the install stores the workspace name)", async () => {
    installId = await installWorkspace("T1", "Acme");
    const i = await one("SELECT team_name FROM surface_installs WHERE id = ?", [installId]);
    expect(i.team_name).toBe("Acme");
  });
});

// ═══ D2: the sign-in request ═════════════════════════════════════════════════

describe("D2: Connect Slack sends the person to Sign in with Slack", () => {
  it("asks only for openid email profile, names the workspace, and carries state, nonce and an S256 PKCE challenge", async () => {
    const cookie = await login(vic.email);
    const s = await startConnect(cookie);
    expect(`${s.url.origin}${s.url.pathname}`).toBe("https://slack.com/openid/connect/authorize");
    const q = s.url.searchParams;
    expect(q.get("response_type")).toBe("code");
    expect(q.get("scope")).toBe("openid email profile");
    expect(q.get("client_id")).toBe(CLIENT_ID);
    expect(q.get("team")).toBe("T1");
    expect(q.get("redirect_uri")).toBe(`${BASE}/surfaces/slack/oauth/callback/connect`);
    expect(q.get("code_challenge_method")).toBe("S256");
    expect(q.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(q.get("state")!.length).toBeGreaterThanOrEqual(32);
    expect(q.get("nonce")!.length).toBeGreaterThanOrEqual(16);
    expect(q.has("user_scope")).toBe(false);
    // The state row: single use, 10 minutes, bound to this session, purpose connect. Only hashes of state and nonce are kept.
    const row = await one("SELECT * FROM surface_oauth_states WHERE state_hash = ?", [sha(s.state)]);
    expect(row.purpose).toBe("connect");
    expect(row.user_id).toBe(vic.userId);
    expect(row.nonce_hash).toBe(sha(s.nonce));
    expect(Date.parse(row.expires_at) - Date.now()).toBeLessThanOrEqual(10 * 60_000);
    expect(createHash("sha256").update(row.pkce_verifier).digest("base64url")).toBe(s.challenge);
  });

  it("needs a signed-in browser session: an API key is refused", async () => {
    const r = await app.request("/surfaces/slack/connect/start", { headers: { Authorization: `Bearer ${vic.apiKey}`, Accept: "application/json" } });
    expect(r.status).toBe(403);
  });

  it("a signed-out browser is refused", async () => {
    const r = await app.request("/surfaces/slack/connect/start");
    expect(r.status).toBe(401);
  });

  it("an install_id that is not a connected Slack workspace is refused", async () => {
    const cookie = await login(vic.email);
    const r = await app.request("/surfaces/slack/connect/start?install_id=nope", { headers: { Cookie: cookie, Accept: "application/json" } });
    expect(r.status).toBe(404);
  });
});

// ═══ EX-15, EX-16: connecting ════════════════════════════════════════════════

describe("EX-15 / EX-16: Vic connects her Slack account", () => {
  it("EX-15: links with method oauth, confirmed; exchanges with the verifier; revokes the user token; keeps no token", async () => {
    const secretsBefore = (await one("SELECT COUNT(*) AS n FROM surface_secrets")).n;
    const reviewsBefore = (await one("SELECT COUNT(*) AS n FROM surface_link_reviews")).n;
    const { res, body, started } = await connect(vic.email, { user: "U_VIC" });
    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.message).toMatch(/Connected as @vic in Acme/);

    const links = await activeLinks(vic.userId);
    expect(links).toHaveLength(1);
    expect(links[0]).toMatchObject({ install_id: installId, surface_user_id: "U_VIC", method: "oauth", status: "active" });
    expect(links[0].first_use_confirmed_at).toBeTruthy();
    expect(links[0].approvals_dm).toBe(1);

    // The code exchange: client pair, the code, the same redirect_uri, and the PKCE verifier for the challenge.
    const ex = callsOf("openid.connect.token").at(-1)!;
    expect(ex.params.client_id).toBe(CLIENT_ID);
    expect(ex.params.client_secret).toBe("csecret-xyz");
    expect(ex.params.redirect_uri).toBe(`${BASE}/surfaces/slack/oauth/callback/connect`);
    expect(createHash("sha256").update(ex.params.code_verifier).digest("base64url")).toBe(started.challenge);

    // D5: the user token is revoked and nothing is stored for the person.
    expect(slack.revoked.at(-1)).toBe(`Bearer xoxp-user-${tokenSeq}`);
    expect((await one("SELECT COUNT(*) AS n FROM surface_secrets")).n).toBe(secretsBefore);
    // The state's PKCE verifier is cleared once used.
    expect((await one("SELECT pkce_verifier, used_at FROM surface_oauth_states WHERE state_hash = ?", [sha(started.state)]))).toMatchObject({ pkce_verifier: null });

    // EX-16: no admin review, even though the emails differ. The Slack email is saved on the link.
    expect((await one("SELECT COUNT(*) AS n FROM surface_link_reviews")).n).toBe(reviewsBefore);
    expect(links[0].surface_email_at_link).toBe("u_vic@slack-mail.test");
  });

  it("EX-15: the Account card shows Connected as @vic in Acme with Slack notifications on", async () => {
    const c = await connection(vic.apiKey);
    expect(c.available).toBe(true);
    expect(c.workspaces).toHaveLength(1);
    const w = c.workspaces[0];
    expect(w).toMatchObject({ install_id: installId, team_id: "T1", team_name: "Acme", state: "connected" });
    expect(w.connection).toMatchObject({ slack_user_id: "U_VIC", slack_name: "vic", approvals_dm: true, method: "oauth" });
    expect(w.connection.since).toBeTruthy();
  });

  it("a browser (HTML) return goes back to the Account page with slack=connected", async () => {
    const cookie = await login(dana.email);
    const s = await startConnect(cookie);
    const r = await finishConnect(cookie, s, { user: "U_DANA" }, "text/html");
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe("/account?slack=connected");
    expect(await activeLinks(dana.userId)).toHaveLength(1);
  });

  it("Connect Slack refuses to start again while connected: disconnect first", async () => {
    const cookie = await login(vic.email);
    const r = await app.request("/surfaces/slack/connect/start", { headers: { Cookie: cookie, Accept: "application/json" } });
    expect(r.status).toBe(409);
    expect((await r.json()).message).toMatch(/already connected as @vic.*Disconnect first/i);
  });
});

// ═══ EX-17 to EX-19 and D3 refusals ══════════════════════════════════════════

describe("D3: checks on return", () => {
  it("EX-17: a workspace this server is not connected to links nothing and says so; the token is still revoked", async () => {
    const revokedBefore = slack.revoked.length;
    const { res, body } = await connect(sal.email, { user: "U_EXT", team: "T9", teamName: "Partner" });
    expect(res.status).toBe(403);
    expect(body.message).toMatch(/This Slack workspace isn't connected to ContextNest/);
    expect(await linksFor(sal.userId)).toHaveLength(0);
    expect(slack.revoked.length).toBe(revokedBefore + 1);
  });

  it("an ID token with no workspace links nothing", async () => {
    const { res } = await connect(sal.email, { user: "U_SAL", team: null });
    expect(res.status).toBe(403);
    expect(await linksFor(sal.userId)).toHaveLength(0);
  });

  it("EX-18: a Slack guest is refused and the page says why", async () => {
    const { res, body } = await connect(sal.email, { user: "U_GUEST" });
    expect(res.status).toBe(403);
    expect(body.message).toMatch(/Guests/);
    expect(await linksFor(sal.userId)).toHaveLength(0);
  });

  it("a bot, a deactivated user and a person from another organization are refused", async () => {
    for (const user of ["UBOT", "U_GONE"]) {
      const { res } = await connect(sal.email, { user });
      expect(res.status).toBe(403);
    }
    // Signed in through workspace T1 but a member of T9 (Slack Connect).
    const { res } = await connect(sal.email, { user: "U_EXT", team: "T1" });
    expect(res.status).toBe(403);
    expect(await linksFor(sal.userId)).toHaveLength(0);
  });

  it("a Slack account Slack can't tell us about is refused (users.info fails)", async () => {
    const { res } = await connect(sal.email, { user: "U_NOBODY" });
    expect(res.status).toBe(502);
    expect(await linksFor(sal.userId)).toHaveLength(0);
  });

  it("EX-19: a Slack account linked to someone else is refused with ask an administrator", async () => {
    await S.identity.linkExplicit({ installId, surfaceUserId: "U_ALEX", communityUserId: alex.userId });
    const { res, body } = await connect(sal.email, { user: "U_ALEX" });
    expect(res.status).toBe(409);
    expect(body.message).toMatch(/ask an administrator/i);
    expect(await linksFor(sal.userId)).toHaveLength(0);
    expect((await activeLinks(alex.userId))[0].surface_user_id).toBe("U_ALEX");
  });

  it("EX-19 in a browser: the refusal is a page with the reason and a link back to Account", async () => {
    const cookie = await login(sal.email);
    const s = await startConnect(cookie);
    const r = await finishConnect(cookie, s, { user: "U_ALEX" }, "text/html");
    expect(r.status).toBe(409);
    expect(r.headers.get("content-type")).toMatch(/text\/html/);
    const html = await r.text();
    expect(html).toMatch(/already linked to another ContextNest account/);
    expect(html).toContain('<a href="/account">Back to Account</a>');
    expect(await linksFor(sal.userId)).toHaveLength(0);
  });

  it("D3: someone already linked to a different Slack user is refused with disconnect first; the same Slack user again is a no-op", async () => {
    const cookie = await login(rita.email);
    // Two sign-ins started in other tabs before Rita connected.
    const early = await startConnect(cookie);
    const earlySame = await startConnect(cookie);
    const r1 = await finishConnect(cookie, await startConnect(cookie), { user: "U_RITA" });
    expect(r1.status).toBe(200);
    const r2 = await finishConnect(cookie, early, { user: "U_VIC2" });
    expect(r2.status).toBe(409);
    expect((await r2.json()).message).toMatch(/already connected as @rita.*Disconnect first/i);
    const r3 = await finishConnect(cookie, earlySame, { user: "U_RITA" });
    expect(r3.status).toBe(200);
    const links = await activeLinks(rita.userId);
    expect(links).toHaveLength(1);
    expect(links[0].surface_user_id).toBe("U_RITA");
  });
});

// ═══ Sign-in safety: state, nonce, token checks, PKCE ════════════════════════

describe("sign-in safety", () => {
  async function refused(res: Response, status = 403) {
    expect(res.status).toBe(status);
    expect(await linksFor(sal.userId)).toHaveLength(0);
  }

  it("Slack's access_denied (the person cancelled) links nothing", async () => {
    const cookie = await login(sal.email);
    const s = await startConnect(cookie);
    const r = await app.request(`/surfaces/slack/oauth/callback/connect?error=access_denied&state=${encodeURIComponent(s.state)}`, { headers: { Cookie: cookie, Accept: "application/json" } });
    expect(r.status).toBe(400);
    expect((await r.json()).message).toMatch(/cancelled/i);
    await refused(r, 400);
  });

  it("a state is single use: a replay is refused and makes no second token exchange", async () => {
    const cookie = await login(sal.email);
    const s = await startConnect(cookie);
    slack.fail.set("openid.connect.token", "invalid_code");
    const first = await finishConnect(cookie, s, { user: "U_SAL" });
    slack.fail.delete("openid.connect.token");
    expect(first.status).toBe(502);
    const exchanges = callsOf("openid.connect.token").length;
    const again = await finishConnect(cookie, s, { user: "U_SAL" });
    await refused(again);
    expect(callsOf("openid.connect.token").length).toBe(exchanges);
  });

  it("an expired state is refused", async () => {
    const cookie = await login(sal.email);
    const s = await startConnect(cookie);
    await db().run("UPDATE surface_oauth_states SET expires_at = ? WHERE state_hash = ?", [new Date(Date.now() - 1000).toISOString(), sha(s.state)]);
    await refused(await finishConnect(cookie, s, { user: "U_SAL" }));
  });

  it("a state opened in a different browser session is refused", async () => {
    const s = await startConnect(await login(sal.email));
    await refused(await finishConnect(await login(sal.email), s, { user: "U_SAL" }));
  });

  it("a state another person minted is refused", async () => {
    await resetAuthRateLimit();
    const eve = await registerUser(app, "eve@acme.test", "Eve");
    const s = await startConnect(await login(eve.email));
    await refused(await finishConnect(await login(sal.email), s, { user: "U_SAL" }));
    expect(await linksFor(eve.userId)).toHaveLength(0);
  });

  it("an unknown state, or no code, is refused", async () => {
    const cookie = await login(sal.email);
    const r = await app.request(`/surfaces/slack/oauth/callback/connect?code=x&state=not-a-state`, { headers: { Cookie: cookie, Accept: "application/json" } });
    expect(r.status).toBe(403);
    const s = await startConnect(cookie);
    const r2 = await app.request(`/surfaces/slack/oauth/callback/connect?state=${encodeURIComponent(s.state)}`, { headers: { Cookie: cookie, Accept: "application/json" } });
    expect(r2.status).toBe(400);
  });

  it("an install state is refused by the connect callback, and a connect state by the install callback", async () => {
    const rootCookie = await login(root.email);
    const start = await app.request(`/surfaces/slack/installs/${installId}/oauth/start`, { headers: { Cookie: rootCookie } });
    const installState = new URL(start.headers.get("location")!).searchParams.get("state")!;
    const exchanges = callsOf("openid.connect.token").length;
    const r = await app.request(`/surfaces/slack/oauth/callback/connect?code=x&state=${encodeURIComponent(installState)}`, { headers: { Cookie: rootCookie, Accept: "application/json" } });
    expect(r.status).toBe(403);
    expect(callsOf("openid.connect.token").length).toBe(exchanges);

    // Sal is not connected yet, so Connect Slack starts; the install callback has no admin gate of its own.
    const salCookie = await login(sal.email);
    const s = await startConnect(salCookie);
    const installExchanges = callsOf("oauth.v2.access").length;
    const r2 = await app.request(`/surfaces/slack/oauth/callback?code=x&state=${encodeURIComponent(s.state)}`, { headers: { Cookie: salCookie, Accept: "application/json" } });
    expect(r2.status).toBe(403);
    expect(callsOf("oauth.v2.access").length).toBe(installExchanges);
  });

  it("a missing PKCE verifier is refused before any exchange", async () => {
    const cookie = await login(sal.email);
    const s = await startConnect(cookie);
    await db().run("UPDATE surface_oauth_states SET pkce_verifier = NULL WHERE state_hash = ?", [sha(s.state)]);
    const exchanges = callsOf("openid.connect.token").length;
    await refused(await finishConnect(cookie, s, { user: "U_SAL" }));
    expect(callsOf("openid.connect.token").length).toBe(exchanges);
  });

  for (const [name, claims] of [
    ["a wrong nonce", { nonce: "not-the-nonce" }],
    ["a wrong audience", { aud: "someone-elses-app" }],
    ["a wrong issuer", { iss: "https://evil.test" }],
    ["an expired ID token", { exp: Math.floor(Date.now() / 1000) - 3600 }],
  ] as const) {
    it(`${name} is refused, and the user token is still revoked`, async () => {
      const revokedBefore = slack.revoked.length;
      const { res } = await connect(sal.email, { user: "U_SAL", ...claims });
      await refused(res);
      expect(slack.revoked.length).toBe(revokedBefore + 1);
    });
  }

  it("an ID token signed with another key is refused", async () => {
    const other = await generateKeyPair("RS256");
    const { res } = await connect(sal.email, { user: "U_SAL", key: other.privateKey });
    await refused(res);
  });

  it("a token response with no ID token is refused", async () => {
    const cookie = await login(sal.email);
    const s = await startConnect(cookie);
    slack.oidc = { ok: true, access_token: "xoxp-no-id", token_type: "Bearer" };
    const r = await app.request(`/surfaces/slack/oauth/callback/connect?code=c&state=${encodeURIComponent(s.state)}`, { headers: { Cookie: cookie, Accept: "application/json" } });
    await refused(r);
    expect(slack.revoked.at(-1)).toBe("Bearer xoxp-no-id");
  });

  it("Slack refusing the code links nothing and says to try again", async () => {
    const cookie = await login(sal.email);
    const s = await startConnect(cookie);
    slack.fail.set("openid.connect.token", "invalid_code");
    const r = await finishConnect(cookie, s, { user: "U_SAL" });
    slack.fail.delete("openid.connect.token");
    expect(r.status).toBe(502);
    expect((await r.json()).message).toMatch(/try again/i);
    expect(await linksFor(sal.userId)).toHaveLength(0);
  });

  it("finally connects Sal once nothing is wrong", async () => {
    const { res } = await connect(sal.email, { user: "U_SAL" });
    expect(res.status).toBe(200);
    expect(await activeLinks(sal.userId)).toHaveLength(1);
  });
});

// ═══ D1 switch, D8 disconnect (the link part of EX-20) ═══════════════════════

describe("D1 / D8: the switch and Disconnect", () => {
  it("D1: the Slack notifications switch turns off and on for the person's own link", async () => {
    const off = await jsonRequest(app, "PATCH", "/surfaces/slack/connection", { install_id: installId, approvals_dm: false }, vic.apiKey);
    expect(off.status).toBe(200);
    expect((await activeLinks(vic.userId))[0].approvals_dm).toBe(0);
    expect((await connection(vic.apiKey)).workspaces[0].connection.approvals_dm).toBe(false);
    const on = await jsonRequest(app, "PATCH", "/surfaces/slack/connection", { install_id: installId, approvals_dm: true }, vic.apiKey);
    expect(on.status).toBe(200);
    expect((await activeLinks(vic.userId))[0].approvals_dm).toBe(1);
  });

  it("the switch needs a boolean and a link", async () => {
    expect((await jsonRequest(app, "PATCH", "/surfaces/slack/connection", { install_id: installId, approvals_dm: "no" }, vic.apiKey)).status).toBe(422);
    await resetAuthRateLimit();
    const nobody = await registerUser(app, "nolink@acme.test", "No Link");
    expect((await jsonRequest(app, "PATCH", "/surfaces/slack/connection", { install_id: installId, approvals_dm: false }, nobody.apiKey)).status).toBe(404);
  });

  it("the switch works for a link made another way (the installer's)", async () => {
    const r = await jsonRequest(app, "PATCH", "/surfaces/slack/connection", { approvals_dm: false }, root.apiKey);
    expect(r.status).toBe(200);
    expect((await activeLinks(root.userId))[0]).toMatchObject({ method: "explicit", approvals_dm: 0 });
  });

  it("EX-20 (link part): Disconnect removes the link at once; the card shows Connect Slack, not Reconnect", async () => {
    const r = await jsonRequest(app, "DELETE", `/surfaces/slack/connection?install_id=${installId}`, undefined, vic.apiKey);
    expect(r.status).toBe(200);
    expect(await activeLinks(vic.userId)).toHaveLength(0);
    const revoked = (await linksFor(vic.userId)).at(-1);
    expect(revoked).toMatchObject({ status: "revoked", revoked_by: vic.userId });
    expect(await S.identity.resolveIdentity(installId, "U_VIC")).toBeNull();
    const w = (await connection(vic.apiKey)).workspaces[0];
    expect(w.state).toBe("not_connected");
    expect(w.connection).toBeNull();
    // Disconnect with nothing to disconnect is a 404.
    expect((await jsonRequest(app, "DELETE", `/surfaces/slack/connection?install_id=${installId}`, undefined, vic.apiKey)).status).toBe(404);
  });

  it("D8: after Disconnect, Vic can connect again", async () => {
    const { res } = await connect(vic.email, { user: "U_VIC" });
    expect(res.status).toBe(200);
    expect((await connection(vic.apiKey)).workspaces[0].state).toBe("connected");
  });

  it("D1: a link an administrator revoked shows Reconnect", async () => {
    const link = (await activeLinks(dana.userId))[0];
    const r = await jsonRequest(app, "DELETE", `/surfaces/links/${link.id}`, undefined, root.apiKey);
    expect(r.status).toBe(200);
    const w = (await connection(dana.apiKey)).workspaces[0];
    expect(w.state).toBe("needs_reconnect");
    expect(w.connection).toBeNull();
  });

  it("no network call left Slack's hosts", () => {
    expect(netCalls).toEqual([]);
  });
});

// ═══ EX-28 to EX-33: the workspace name, and the links an administrator sees ═

describe("PO-1762 EX-28 / EX-29: a workspace connected before its name was saved", () => {
  const savedName = async () => (await one("SELECT team_name FROM surface_installs WHERE id = ?", [installId])).team_name;
  const setName = (name: string | null) => db().run("UPDATE surface_installs SET team_name = ? WHERE id = ?", [name, installId]);
  beforeEach(() => setName(null));
  afterEach(async () => {
    slack.fail.delete("auth.test");
    await setName("Acme");
  });

  it("EX-28 a workspace with no saved name gets it from Slack once, and later loads do not ask", async () => {
    const before = callsOf("auth.test").length;
    const first = await connection(vic.apiKey);
    expect(first.workspaces[0]).toMatchObject({ install_id: installId, team_id: "T1", team_name: "Acme" });
    expect(await savedName()).toBe("Acme");
    expect(callsOf("auth.test").length).toBe(before + 1);
    expect(callsOf("auth.test").at(-1)!.auth).toBe("Bearer xoxb-T1-token");

    const later = await connection(vic.apiKey);
    expect(later.workspaces[0].team_name).toBe("Acme");
    expect((await connection(sal.apiKey)).workspaces[0].team_name).toBe("Acme");
    expect(callsOf("auth.test").length).toBe(before + 1);
  });

  it("EX-29 when Slack fails, the card still loads with the team id and no name is saved", async () => {
    slack.fail.set("auth.test", "internal_error");
    const before = callsOf("auth.test").length;
    const r = await jsonRequest(app, "GET", "/surfaces/slack/connection", undefined, vic.apiKey);
    expect(r.status).toBe(200);
    expect(r.data.available).toBe(true);
    expect(r.data.workspaces[0]).toMatchObject({ install_id: installId, team_id: "T1", team_name: null, state: "connected" });
    expect(await savedName()).toBeNull();
    // Slack was asked, and its refusal is what left the name empty.
    expect(callsOf("auth.test").length).toBeGreaterThan(before);
  });

  it("EX-30 an admin's list fills in a missing workspace name", async () => {
    const r = await jsonRequest(app, "GET", "/surfaces/links", undefined, root.apiKey);
    expect(r.status).toBe(200);
    expect(r.data.links.find((l: any) => l.community_user_id === vic.userId && l.status === "active")).toMatchObject({ team_id: "T1", team_name: "Acme" });
    expect(await savedName()).toBe("Acme");
  });
});

describe("PO-1762 EX-30 / EX-31 / EX-33: the Slack links list and Revoke", () => {
  const list = async (key: string) => {
    const r = await jsonRequest(app, "GET", "/surfaces/links", undefined, key);
    expect(r.status).toBe(200);
    return r.data.links as any[];
  };

  it("EX-30 an admin's list has the person, Slack name, workspace and status for active and revoked links", async () => {
    const links = await list(root.apiKey);
    const active = links.find((l) => l.community_user_id === vic.userId && l.status === "active");
    expect(active).toMatchObject({
      install_id: installId, surface: "slack", surface_user_id: "U_VIC",
      community_email: "vic@acme.test", community_name: "Vic", slack_name: "vic", team_id: "T1", team_name: "Acme",
    });
    // Dana's link: an administrator revoked it above.
    const revoked = links.find((l) => l.community_user_id === dana.userId);
    expect(revoked).toMatchObject({
      status: "revoked", surface_user_id: "U_DANA",
      community_email: "dana@acme.test", community_name: "Dana", slack_name: "dana", team_id: "T1", team_name: "Acme",
    });
    expect(revoked.revoked_at).toBeTruthy();
  });

  it("EX-30 a link whose Slack profile was never read has a null Slack name", async () => {
    // EX-19 above signed in as U_ALEX, which cached the profile: put back a link Slack was never asked about.
    await db().run("DELETE FROM surface_users_cache WHERE install_id = ? AND surface_user_id = 'U_ALEX'", [installId]);
    const link = (await list(root.apiKey)).find((l) => l.surface_user_id === "U_ALEX");
    expect(link).toMatchObject({ community_email: "alex@acme.test", slack_name: null, team_name: "Acme" });
  });

  it("EX-31 after an admin revokes a link, the list shows it as revoked and the person's card offers Reconnect", async () => {
    const link = (await list(root.apiKey)).find((l) => l.community_user_id === rita.userId);
    expect(link.status).toBe("active");
    expect((await jsonRequest(app, "DELETE", `/surfaces/links/${link.id}`, undefined, root.apiKey)).status).toBe(200);
    expect((await list(root.apiKey)).find((l) => l.id === link.id).status).toBe("revoked");
    expect((await one("SELECT status, revoked_by FROM surface_identity_links WHERE id = ?", [link.id]))).toEqual({ status: "revoked", revoked_by: root.userId });
    const w = (await connection(rita.apiKey)).workspaces[0];
    expect(w.state).toBe("needs_reconnect");
    expect(w.connection).toBeNull();
  });

  it("EX-33 a non-admin lists only their own links", async () => {
    const links = await list(sal.apiKey);
    expect(links.length).toBeGreaterThan(0);
    expect(links.map((l) => l.community_user_id)).toEqual(links.map(() => sal.userId));
    expect(links.map((l) => l.community_email)).toEqual(links.map(() => "sal@acme.test"));
  });

  it("EX-33 a non-admin cannot revoke another person's link, and it stays active", async () => {
    const [link] = await activeLinks(vic.userId);
    const r = await jsonRequest(app, "DELETE", `/surfaces/links/${link.id}`, undefined, sal.apiKey);
    expect(r.status).toBe(403);
    expect((await activeLinks(vic.userId)).map((l) => l.id)).toEqual([link.id]);
    expect((await connection(vic.apiKey)).workspaces[0].state).toBe("connected");
  });

  it("EX-33 a non-admin can revoke their own link", async () => {
    const [link] = await activeLinks(alex.userId);
    const r = await jsonRequest(app, "DELETE", `/surfaces/links/${link.id}`, undefined, alex.apiKey);
    expect(r.status).toBe(200);
    expect((await list(alex.apiKey)).find((l) => l.id === link.id).status).toBe("revoked");
  });
});

describe("D3 / D5: the saved email, and a failing auth.revoke", () => {
  const reg = async (email: string, name: string) => {
    await resetAuthRateLimit();
    return registerUser(app, email, name);
  };

  it("D3: an ID-token email Slack doesn't mark verified is not saved; the bot's users.info email is", async () => {
    const uma = await reg("uma@acme.test", "Uma");
    slack.users.set("U_UMA", { id: "U_UMA", team_id: "T1", email: "uma.slack@mail.test", name: "uma" });
    const { res } = await connect(uma.email, { user: "U_UMA", email: "someone.else@mail.test", emailVerified: false });
    expect(res.status).toBe(200);
    const [link] = await activeLinks(uma.userId);
    expect(link.surface_email_at_link).toBe("uma.slack@mail.test");
  });

  it("D5: if auth.revoke fails, the link still completes and the failure is logged", async () => {
    const ned = await reg("ned@acme.test", "Ned");
    slack.users.set("U_NED", { id: "U_NED", team_id: "T1", email: "ned@acme.test", name: "ned" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    slack.fail.set("auth.revoke", "invalid_auth");
    try {
      const revokesBefore = callsOf("auth.revoke").length;
      const { res, body } = await connect(ned.email, { user: "U_NED" });
      expect(res.status).toBe(200);
      expect(body.message).toMatch(/Connected as @ned/);
      expect(await activeLinks(ned.userId)).toHaveLength(1);
      expect(callsOf("auth.revoke").length).toBe(revokesBefore + 1);
      expect(warn.mock.calls.map((a) => String(a[0]))).toContainEqual(expect.stringMatching(/\[surfaces\] connect failed: code=invalid_auth .*call=auth\.revoke/));
    } finally {
      slack.fail.delete("auth.revoke");
      warn.mockRestore();
    }
  });

  it("one person can't switch off or disconnect another person's link", async () => {
    const pat = await reg("pat@acme.test", "Pat");
    const nedId = (await one("SELECT id FROM users WHERE email = ?", ["ned@acme.test"])).id;
    const [before] = await activeLinks(nedId);
    const sw = await jsonRequest(app, "PATCH", "/surfaces/slack/connection", { install_id: installId, approvals_dm: false }, pat.apiKey);
    expect(sw.status).toBe(404);
    const del = await jsonRequest(app, "DELETE", `/surfaces/slack/connection?install_id=${installId}`, undefined, pat.apiKey);
    expect(del.status).toBe(404);
    const [after] = await activeLinks(nedId);
    expect(after).toMatchObject({ id: before.id, status: "active", approvals_dm: before.approvals_dm });
  });

  it("the switch on a link revoked a moment earlier is refused, not answered with the old value", async () => {
    const gus = await reg("gus@acme.test", "Gus");
    const link = await S.identity.linkExplicit({ installId, surfaceUserId: "U_GUS", communityUserId: gus.userId });
    await S.identity.revokeLink({ linkId: link.id, byUserId: null, reason: "test" });
    await expect(S.identity.setDmSwitches(link.id, { approvals_dm: false })).rejects.toThrow(/not connected to Slack/);
    expect((await one("SELECT approvals_dm FROM surface_identity_links WHERE id = ?", [link.id])).approvals_dm).toBe(1);
  });

  it("two sign-ins racing for one Slack user: the database keeps one active link", async () => {
    // linkByOAuth checks, then inserts. The unique index on active links is what stops the loser of a race;
    // createLink turns the violation into a 409 (ConflictError), not a 500.
    const nedId = (await one("SELECT id FROM users WHERE email = ?", ["ned@acme.test"])).id;
    const patId = (await one("SELECT id FROM users WHERE email = ?", ["pat@acme.test"])).id;
    const [link] = await activeLinks(nedId);
    await expect(
      db().run(
        "INSERT INTO surface_identity_links (id, org_id, install_id, surface, surface_user_id, community_user_id, method, status) VALUES (?, ?, ?, 'slack', 'U_NED', ?, 'oauth', 'active')",
        ["race-link", link.org_id, installId, patId],
      ),
    ).rejects.toThrow(/unique/i);
    expect(await activeLinks(patId)).toHaveLength(0);
  });
});

// ═══ Two Connect returns at once ═════════════════════════════════════════════

describe("two Connect returns at once: the database keeps one active link, and the loser gets the right refusal", () => {
  const reg = async (email: string, name: string) => {
    await resetAuthRateLimit();
    return registerUser(app, email, name);
  };
  const link = (surfaceUserId: string, communityUserId: string) =>
    S.identity.linkByOAuth({ installId, surfaceUserId, communityUserId, surfaceEmail: null });
  /**
   * The other return wins the race: its link is written after this call's
   * checks passed and just before this call's own insert, so the insert is
   * what stops it (the unique indexes), on SQLite and Postgres alike.
   */
  const losingTo = async <T>(winner: [surfaceUserId: string, communityUserId: string], fn: () => Promise<T>) => {
    const adapter = db();
    const realRun = adapter.run.bind(adapter);
    const orgId = (await one("SELECT org_id FROM surface_identity_links LIMIT 1")).org_id;
    let raced = false;
    const spy = vi.spyOn(adapter, "run").mockImplementation(async (sql: string, params?: unknown[]) => {
      if (!raced && /^\s*INSERT INTO surface_identity_links/.test(sql)) {
        raced = true;
        await realRun(
          "INSERT INTO surface_identity_links (id, org_id, install_id, surface, surface_user_id, community_user_id, method, status) VALUES (?, ?, ?, 'slack', ?, ?, 'oauth', 'active')",
          [`winner-${winner[0]}`, orgId, installId, winner[0], winner[1]],
        );
      }
      return realRun(sql, params as any[]);
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const result = await fn().then(
        (value) => ({ value, error: undefined as unknown }),
        (error: unknown) => ({ value: undefined, error }),
      );
      expect(raced).toBe(true);
      return result;
    } finally {
      spy.mockRestore();
      warn.mockRestore();
    }
  };
  const activeFor = (surfaceUserId: string) =>
    all("SELECT * FROM surface_identity_links WHERE install_id = ? AND surface_user_id = ? AND status = 'active'", [installId, surfaceUserId]);

  it("two people for one Slack account: the loser is told it is linked to someone else, not a bare 409", async () => {
    const ann = await reg("ann@acme.test", "Ann");
    const bo = await reg("bo@acme.test", "Bo");
    const { error } = await losingTo(["U_RACE1", bo.userId], () => link("U_RACE1", ann.userId));
    expect(error).toBeInstanceOf(S.identity.ConnectRefused);
    expect((error as { code: string }).code).toBe("linked_to_someone_else");
    expect((await activeFor("U_RACE1")).map((l) => l.community_user_id)).toEqual([bo.userId]);
  });

  it("one person with two Slack accounts: the loser is told to disconnect first, and only one link stays", async () => {
    const cy = await reg("cy@acme.test", "Cy");
    const { error } = await losingTo(["U_RACE2", cy.userId], () => link("U_RACE3", cy.userId));
    expect(error).toBeInstanceOf(S.identity.ConnectRefused);
    expect((error as { code: string }).code).toBe("already_connected");
    expect((await activeLinks(cy.userId)).map((l) => l.surface_user_id)).toEqual(["U_RACE2"]);
  });

  it("the same return twice (a double click): the second gets the first's link", async () => {
    const di = await reg("di@acme.test", "Di");
    const { value, error } = await losingTo(["U_RACE4", di.userId], () => link("U_RACE4", di.userId));
    expect(error).toBeUndefined();
    expect(value).toMatchObject({ created: false, link: { id: "winner-U_RACE4" } });
    expect(await activeLinks(di.userId)).toHaveLength(1);
  });

  it("both at once, really concurrent: one active link either way", async () => {
    const ed = await reg("ed@acme.test", "Ed");
    const flo = await reg("flo@acme.test", "Flo");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const results = await Promise.allSettled([link("U_RACE5", ed.userId), link("U_RACE5", flo.userId)]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const lost = results.find((r) => r.status === "rejected") as PromiseRejectedResult;
      expect(lost.reason).toBeInstanceOf(S.identity.ConnectRefused);
    } finally {
      warn.mockRestore();
    }
    expect(await activeFor("U_RACE5")).toHaveLength(1);
  });

  it("the index holds one active link per person in a workspace", async () => {
    const cyId = (await one("SELECT id FROM users WHERE email = ?", ["cy@acme.test"])).id;
    const [cyLink] = await activeLinks(cyId);
    await expect(
      db().run(
        "INSERT INTO surface_identity_links (id, org_id, install_id, surface, surface_user_id, community_user_id, method, status) VALUES (?, ?, ?, 'slack', 'U_RACE9', ?, 'oauth', 'active')",
        ["race-person", cyLink.org_id, installId, cyId],
      ),
    ).rejects.toThrow(/unique/i);
  });
});

// ═══ Connected in two workspaces ═══════════════════════════════════════════════

describe("a person connected in two workspaces says which one", () => {
  it("PATCH and DELETE without install_id answer 422; with it, only that workspace's link changes", async () => {
    const second = await installWorkspace("T2", "Beta");
    // The installer is now linked in Acme and in Beta.
    expect((await activeLinks(root.userId)).map((l) => l.install_id).sort()).toEqual([installId, second].sort());
    const sw = await jsonRequest(app, "PATCH", "/surfaces/slack/connection", { approvals_dm: false }, root.apiKey);
    expect(sw.status).toBe(422);
    expect(sw.data.error).toMatch(/more than one Slack workspace/);
    const del = await jsonRequest(app, "DELETE", "/surfaces/slack/connection", undefined, root.apiKey);
    expect(del.status).toBe(422);
    expect(await activeLinks(root.userId)).toHaveLength(2);
    const ok = await jsonRequest(app, "DELETE", `/surfaces/slack/connection?install_id=${second}`, undefined, root.apiKey);
    expect(ok.status).toBe(200);
    expect((await activeLinks(root.userId)).map((l) => l.install_id)).toEqual([installId]);
  });
});

// ═══ Migration 117 on an existing database ═══════════════════════════════════

describe("migration 117 on a database from before Connect Slack", () => {
  it("rebuilds the links table: rows kept, approvals_dm on, method oauth allowed, indexes back", async () => {
    const { default: Database } = await import("better-sqlite3");
    const { identityLinksRebuildSqlite, CONNECT_SLACK_SQLITE_COLUMNS, ensureActiveLinkPerUserIndexSqlite } = await import("../src/surfaces/schema-ddl-connect.js");
    const mem = new Database(":memory:");
    mem.pragma("foreign_keys = ON");
    // The tables as they were before 117 (the links CHECK without 'oauth', no new columns).
    mem.exec(`
      CREATE TABLE users (id TEXT PRIMARY KEY);
      CREATE TABLE surface_installs (id TEXT PRIMARY KEY, team_id TEXT);
      CREATE TABLE surface_oauth_states (state_hash TEXT PRIMARY KEY, return_to TEXT);
      CREATE TABLE surface_identity_links (
        id TEXT PRIMARY KEY, org_id TEXT NOT NULL,
        install_id TEXT NOT NULL REFERENCES surface_installs(id) ON DELETE CASCADE,
        surface TEXT NOT NULL, surface_user_id TEXT NOT NULL,
        community_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        method TEXT NOT NULL CHECK(method IN ('explicit', 'auto_email', 'one_time', 'admin_review')),
        status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'revoked')),
        first_use_confirmed_at TEXT, surface_email_at_link TEXT, auto_match_blocked INTEGER NOT NULL DEFAULT 0,
        revoked_at TEXT, revoked_by TEXT, revoke_reason TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE UNIQUE INDEX idx_surface_links_active ON surface_identity_links(install_id, surface_user_id) WHERE status = 'active';
      CREATE INDEX idx_surface_links_user ON surface_identity_links(community_user_id);
      INSERT INTO users VALUES ('u1'), ('u2');
      INSERT INTO surface_installs VALUES ('i1', 'T1');
      INSERT INTO surface_identity_links (id, org_id, install_id, surface, surface_user_id, community_user_id, method, auto_match_blocked)
        VALUES ('l1', 'default', 'i1', 'slack', 'U1', 'u1', 'auto_email', 1);
    `);
    expect(() => mem.prepare("INSERT INTO surface_identity_links (id, org_id, install_id, surface, surface_user_id, community_user_id, method) VALUES ('x', 'default', 'i1', 'slack', 'U9', 'u2', 'oauth')").run()).toThrow();

    mem.transaction(() => {
      mem.exec(identityLinksRebuildSqlite("(datetime('now'))"));
      for (const [table, column, type] of CONNECT_SLACK_SQLITE_COLUMNS) {
        const cols = mem.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
        if (!cols.some((c) => c.name === column)) mem.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
      }
      expect(ensureActiveLinkPerUserIndexSqlite(mem)).toBe(true);
    })();

    expect(mem.prepare("SELECT id, method, auto_match_blocked, approvals_dm FROM surface_identity_links").all()).toEqual([
      { id: "l1", method: "auto_email", auto_match_blocked: 1, approvals_dm: 1 },
    ]);
    mem.prepare("INSERT INTO surface_identity_links (id, org_id, install_id, surface, surface_user_id, community_user_id, method) VALUES ('l2', 'default', 'i1', 'slack', 'U2', 'u2', 'oauth')").run();
    // The one-active-link-per-Slack-user index is back.
    expect(() => mem.prepare("INSERT INTO surface_identity_links (id, org_id, install_id, surface, surface_user_id, community_user_id, method) VALUES ('l3', 'default', 'i1', 'slack', 'U2', 'u1', 'oauth')").run()).toThrow(/UNIQUE/);
    const idx = (mem.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'surface_identity_links'").all() as Array<{ name: string }>).map((r) => r.name);
    expect(idx).toEqual(expect.arrayContaining(["idx_surface_links_active", "idx_surface_links_user", "idx_surface_links_active_user"]));
    // One active link per person in a workspace, too.
    expect(() => mem.prepare("INSERT INTO surface_identity_links (id, org_id, install_id, surface, surface_user_id, community_user_id, method) VALUES ('l4', 'default', 'i1', 'slack', 'U4', 'u1', 'oauth')").run()).toThrow(/UNIQUE/);
    // The foreign keys still hold (deleting a user removes their links).
    mem.prepare("DELETE FROM users WHERE id = 'u2'").run();
    expect(mem.prepare("SELECT COUNT(*) AS n FROM surface_identity_links WHERE community_user_id = 'u2'").get()).toEqual({ n: 0 });
    for (const [table, column] of CONNECT_SLACK_SQLITE_COLUMNS) {
      expect((mem.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).some((c) => c.name === column)).toBe(true);
    }
    expect(mem.pragma("foreign_key_check")).toEqual([]);
    mem.close();
  });

  it("a database that already has two active links for one person still migrates; the per-person index is skipped with a warning", async () => {
    const { default: Database } = await import("better-sqlite3");
    const { identityLinksTableSql, ensureActiveLinkPerUserIndexSqlite } = await import("../src/surfaces/schema-ddl-connect.js");
    const mem = new Database(":memory:");
    mem.exec(`
      CREATE TABLE users (id TEXT PRIMARY KEY);
      CREATE TABLE surface_installs (id TEXT PRIMARY KEY, team_id TEXT);
      ${identityLinksTableSql("(datetime('now'))")}
      INSERT INTO users VALUES ('u1');
      INSERT INTO surface_installs VALUES ('i1', 'T1');
      INSERT INTO surface_identity_links (id, org_id, install_id, surface, surface_user_id, community_user_id, method) VALUES
        ('a', 'default', 'i1', 'slack', 'U1', 'u1', 'explicit'), ('b', 'default', 'i1', 'slack', 'U2', 'u1', 'auto_email');
    `);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(ensureActiveLinkPerUserIndexSqlite(mem)).toBe(false);
      expect(warn.mock.calls.map((c) => String(c[0]))).toContainEqual(expect.stringMatching(/idx_surface_links_active_user not created: 1 person/));
    } finally {
      warn.mockRestore();
    }
    expect(mem.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'idx_surface_links_active_user'").get()).toEqual({ n: 0 });
    mem.close();
  });
});
