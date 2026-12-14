/**
 * GitHub App auth. The app signs its own short-lived JWT, and an installation
 * token is narrowed to one repository and lives for one read: no file is ever
 * read with the token of the person.
 *
 * The token of the person reads only their own list of installations and
 * repositories (the snapshot). The database keeps its refresh token (or the
 * token, when the app's user tokens do not expire) in the secret box, so a
 * schedule can renew that check each day with nobody present.
 */
import { createPrivateKey, sign } from "crypto";
import { config } from "../../config.js";
import { guardedFetch, readCapped } from "../../metacognition/net.js";
import type { FetchLike } from "../../distill/sources/types.js";
import { gh, GithubError, VALID_OWNER, VALID_REPO } from "./api.js";
import { getConnectionSecret, markConnectionError, saveConnection, setConnectionSecret } from "../store.js";

export const MAX_INSTALLATIONS = 20;
export const MAX_REPOS = 1000;

/** The feature is on when all five settings are set. */
export function githubEnabled(): boolean {
  return Boolean(
    config.GITHUB_APP_ID && config.GITHUB_APP_SLUG && config.GITHUB_APP_CLIENT_ID && config.GITHUB_APP_CLIENT_SECRET && config.GITHUB_APP_PRIVATE_KEY,
  );
}

/** A PEM from a setting: with line ends, with `\n` escapes, or all of it in base64. */
export function normalizePrivateKey(raw: string): string {
  const text = raw.trim();
  const pem = text.includes("BEGIN") ? text : Buffer.from(text, "base64").toString("utf8");
  return pem.replace(/\\n/g, "\n").replace(/\r\n/g, "\n");
}

/** True for a key that can sign the JWT of the app. */
export function validPrivateKey(raw: string): boolean {
  try {
    return createPrivateKey(normalizePrivateKey(raw)).asymmetricKeyType === "rsa";
  } catch {
    return false;
  }
}

const b64url = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");

/** RS256 JWT of the app. `iat` is 60 s back for clock drift. GitHub allows 10 minutes. */
export function appJwt(now = Date.now()): string {
  const iat = Math.floor(now / 1000) - 60;
  const head = `${b64url({ alg: "RS256", typ: "JWT" })}.${b64url({ iat, exp: iat + 600, iss: config.GITHUB_APP_ID })}`;
  try {
    return `${head}.${sign("RSA-SHA256", Buffer.from(head), normalizePrivateKey(config.GITHUB_APP_PRIVATE_KEY ?? "")).toString("base64url")}`;
  } catch {
    throw new GithubError("The GitHub App key of this server is not valid. Ask a server admin.", 500);
  }
}

/**
 * A token for one repository, read-only.
 * ponytail: no cache. One run mints one token, and a cached token would hide
 * that the app was removed. Add a cache if one run ever needs many tokens.
 */
export async function installationToken(installationId: number, repoId: number, fetchImpl?: FetchLike): Promise<string> {
  const res = await gh<{ token?: string }>(`/app/installations/${encodeURIComponent(String(installationId))}/access_tokens`, {
    method: "POST",
    token: appJwt(),
    body: { repository_ids: [repoId], permissions: { contents: "read", metadata: "read" } },
    fetchImpl,
  });
  if (!res.token) throw new GithubError("GitHub returned no token.", 502);
  return res.token;
}

export const callbackUrl = () => `${config.PUBLIC_BASE_URL}/connections/github/callback`;

/** One POST to GitHub's token endpoint. The body holds a credential, so no message or log repeats it. */
async function tokenCall(params: Record<string, string>): Promise<{ ok: boolean; status: number; body: Record<string, unknown> }> {
  const doFetch = guardedFetch({ maxBytes: 100_000, timeoutMs: 10_000, allowPrivate: false });
  const res = await doFetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json", "user-agent": "ContextNest-Distill/1.0" },
    body: JSON.stringify({ client_id: config.GITHUB_APP_CLIENT_ID, client_secret: config.GITHUB_APP_CLIENT_SECRET, ...params }),
  });
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(await readCapped(res, 100_000)) as Record<string, unknown>;
  } catch {
    /* not JSON: no token */
  }
  return { ok: res.ok, status: res.status, body };
}

/**
 * What the server keeps to renew the check: the refresh token, or the token
 * itself when the app's user tokens do not expire. JSON, in the secret box.
 */
const keepOf = (body: Record<string, unknown>, token: string): string =>
  JSON.stringify(typeof body.refresh_token === "string" && body.refresh_token ? { refresh_token: body.refresh_token } : { access_token: token });

/** The OAuth step: a code becomes the token of the person, and what the server keeps to renew the check. */
export async function exchangeOAuthCode(code: string): Promise<{ token: string; keep: string }> {
  const { ok, status, body } = await tokenCall({ code, redirect_uri: callbackUrl() });
  const token = body.access_token;
  if (!ok || typeof token !== "string" || !token) throw new GithubError("GitHub did not accept the sign-in.", status);
  return { token, keep: keepOf(body, token) };
}

const REFUSED = "GitHub refused the access that this server keeps for you. Reconnect GitHub.";
const renewing = new Map<string, Promise<boolean>>();

/**
 * Renews the 24-hour check with nobody present (for a schedule): the kept
 * token of the person reads their own list of installations and repositories
 * again, as a connect in the browser does. True when the check is new.
 * A token that GitHub refuses marks the connection in error. Other failures
 * (GitHub down, a rate limit) leave the old check, so the caller refuses as before.
 *
 * One renewal for each person at a time in this process: GitHub gives a new
 * refresh token on each use and refuses the old one.
 */
export function renewGithubCheck(userId: string): Promise<boolean> {
  let p = renewing.get(userId);
  if (!p) {
    p = renew(userId).finally(() => renewing.delete(userId));
    renewing.set(userId, p);
  }
  return p;
}

async function renew(userId: string): Promise<boolean> {
  const kept = await getConnectionSecret(userId, "github").catch(() => null);
  if (!kept) return false;
  let saved: { refresh_token?: unknown; access_token?: unknown };
  try {
    saved = JSON.parse(kept) as typeof saved;
  } catch {
    return false;
  }
  let token = typeof saved.access_token === "string" ? saved.access_token : null;
  if (typeof saved.refresh_token === "string") {
    let out: Awaited<ReturnType<typeof tokenCall>>;
    try {
      out = await tokenCall({ grant_type: "refresh_token", refresh_token: saved.refresh_token });
    } catch (err) {
      // GitHub did not answer: the refresh token is not used up, and the old check stays.
      console.warn(`[connections] github renewal failed: ${err instanceof Error ? err.message : "error"}`);
      return false;
    }
    if (!out.ok || typeof out.body.access_token !== "string" || !out.body.access_token) {
      // ponytail: another server process may have used this refresh token a moment ago. Its new
      // token is kept now, so its renewal stands. Two processes that refresh in the same instant
      // can still lose the connection; add a database lock if a deployment runs many processes.
      if ((await getConnectionSecret(userId, "github").catch(() => null)) !== kept) return true;
      if (out.body.error) await markConnectionError(userId, "github", REFUSED);
      return false;
    }
    token = out.body.access_token;
    // The old refresh token is used up: keep the new one before anything else can fail.
    await setConnectionSecret(userId, "github", keepOf(out.body, token));
  }
  if (!token) return false;
  try {
    const user = await gh<{ id: number; login: string }>("/user", { token });
    const data = await readSnapshot(token);
    if (!data) {
      await markConnectionError(userId, "github", "GitHub shows no installation of the app for your account now. Reconnect GitHub.");
      return false;
    }
    const keep = (await getConnectionSecret(userId, "github")) ?? kept;
    await saveConnection(userId, "github", { accountId: String(user.id), accountLabel: user.login, data, secret: keep });
    return true;
  } catch (err) {
    if (err instanceof GithubError && err.status === 401) {
      await markConnectionError(userId, "github", REFUSED);
      return false;
    }
    console.warn(`[connections] github renewal failed: ${err instanceof Error ? err.message : "error"}`);
    return false;
  }
}

export interface SnapshotRepo {
  id: number;
  owner: string;
  name: string;
  private: boolean;
  default_branch: string;
}

/** `data_json` of a GitHub connection. */
export interface GithubSnapshot {
  installations: Array<{ id: number; account: string; repos: SnapshotRepo[] }>;
  truncated: boolean;
}

/** All pages of one list, up to `max` rows. */
async function listAll<T>(path: string, key: string, token: string, max: number): Promise<{ rows: T[]; truncated: boolean }> {
  const rows: T[] = [];
  for (let page = 1; ; page++) {
    const res = await gh<Record<string, unknown>>(`${path}?per_page=100&page=${page}`, { token });
    const batch = Array.isArray(res[key]) ? (res[key] as T[]) : [];
    rows.push(...batch);
    if (batch.length < 100 || rows.length >= max) {
      return { rows: rows.slice(0, max), truncated: rows.length > max || (batch.length === 100 && Number(res.total_count) > rows.length) };
    }
  }
}

/**
 * The repositories that the person can read, from GitHub's own list for that
 * person. Null when the person has no installation. Nothing here comes from
 * the query of the callback: `installation_id` there can be spoofed.
 */
export async function readSnapshot(userToken: string): Promise<GithubSnapshot | null> {
  type Installation = { id: number; account?: { login?: string } | null; suspended_at?: string | null };
  type Repo = { id: number; name?: string; private?: boolean; default_branch?: string; owner?: { login?: string }; permissions?: { pull?: boolean } };
  const installs = await listAll<Installation>("/user/installations", "installations", userToken, MAX_INSTALLATIONS);
  if (!installs.rows.length) return null;
  const out: GithubSnapshot = { installations: [], truncated: installs.truncated };
  let room = MAX_REPOS;
  for (const i of installs.rows) {
    if (i.suspended_at || !Number.isSafeInteger(i.id)) continue;
    if (room <= 0) {
      out.truncated = true;
      break;
    }
    let list: { rows: Repo[]; truncated: boolean };
    try {
      list = await listAll<Repo>(`/user/installations/${i.id}/repositories`, "repositories", userToken, room);
    } catch (err) {
      // An org can refuse this token (single sign-on). The other installations still count.
      if (err instanceof GithubError && (err.status === 403 || err.status === 404) && !err.rateLimited) continue;
      throw err;
    }
    out.truncated ||= list.truncated;
    room -= list.rows.length;
    const repos: SnapshotRepo[] = [];
    for (const r of list.rows) {
      const owner = r.owner?.login ?? "";
      const name = r.name ?? "";
      if (!Number.isSafeInteger(r.id) || !VALID_OWNER.test(owner) || !VALID_REPO.test(name) || r.permissions?.pull === false) continue;
      repos.push({ id: r.id, owner, name, private: r.private !== false, default_branch: r.default_branch ?? "" });
    }
    out.installations.push({ id: i.id, account: i.account?.login ?? "", repos });
  }
  return out;
}
