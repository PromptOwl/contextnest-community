/**
 * GitHub App auth. The database holds no token: the app signs its own
 * short-lived JWT, an installation token is narrowed to one repository and
 * lives for one read, and the token of the person is used in one request
 * chain and then dropped.
 */
import { createPrivateKey, sign } from "crypto";
import { config } from "../../config.js";
import { guardedFetch, readCapped } from "../../metacognition/net.js";
import type { FetchLike } from "../../distill/sources/types.js";
import { gh, GithubError, VALID_OWNER, VALID_REPO } from "./api.js";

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

/** The OAuth step: a code becomes the token of the person. The caller uses it once and stores nothing. */
export async function exchangeOAuthCode(code: string): Promise<string> {
  const doFetch = guardedFetch({ maxBytes: 100_000, timeoutMs: 10_000, allowPrivate: false });
  const res = await doFetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json", "user-agent": "ContextNest-Distill/1.0" },
    body: JSON.stringify({ client_id: config.GITHUB_APP_CLIENT_ID, client_secret: config.GITHUB_APP_CLIENT_SECRET, code, redirect_uri: callbackUrl() }),
  });
  const body = await readCapped(res, 100_000);
  let token: unknown;
  try {
    token = JSON.parse(body).access_token;
  } catch {
    /* not JSON: no token */
  }
  // The body can hold a credential, so no message or log repeats it.
  if (!res.ok || typeof token !== "string" || !token) throw new GithubError("GitHub did not accept the sign-in.", res.status);
  return token;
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
