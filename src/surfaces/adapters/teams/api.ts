/**
 * Microsoft Teams calls (PO-1050): REST with fetch, no SDK.
 *
 *  - The bot's tokens come from its own tenant's token endpoint (a
 *    single-tenant bot): client credentials, cached until a minute before
 *    they expire. The app password is read from the secret store and sent
 *    only there.
 *  - Bot Connector calls go to the service URL Teams sent with a verified
 *    activity, and only to an allowlisted Microsoft host (SSRF fence).
 *  - Graph is used for one read: a channel's membership type.
 *
 * 429 → SurfaceRateLimited(Retry-After); any other failure → TeamsApiError
 * with Microsoft's error code. Nothing here logs a request or response body.
 */
import { SurfaceRateLimited } from "../../contract.js";
import { getSecret } from "../../services/secret-store.js";

export const GRAPH_API = "https://graph.microsoft.com/v1.0/";
const SCOPES = { bot: "https://api.botframework.com/.default", graph: "https://graph.microsoft.com/.default" } as const;

/** Bot Connector hosts Teams uses (public and government clouds). Anything else is refused. */
const SERVICE_HOSTS = ["smba.trafficmanager.net", "smba.infra.gcc.teams.microsoft.com", "smba.infra.gov.teams.microsoft.us", "smba.infra.dod.teams.microsoft.us"];

export function allowedServiceUrl(url: unknown): url is string {
  if (typeof url !== "string") return false;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && !u.username && !u.password && !u.port && SERVICE_HOSTS.includes(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** The same service URL, written one way (trailing slash, lower-case host). */
export function sameServiceUrl(a: unknown, b: unknown): boolean {
  const norm = (x: unknown) => {
    try {
      const u = new URL(String(x));
      return `${u.protocol}//${u.hostname.toLowerCase()}${u.pathname.replace(/\/*$/, "/")}`;
    } catch {
      return null;
    }
  };
  const na = norm(a);
  return !!na && na === norm(b);
}

export class TeamsApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
  ) {
    super(`teams: ${code}`);
  }
}

/** What a log line may say about a failed call: Microsoft's code, or the error's class. Never its text. */
export function teamsErrorCode(err: unknown): string {
  if (err instanceof SurfaceRateLimited) return "ratelimited";
  if (err instanceof TeamsApiError) return /^[A-Za-z0-9_]{1,60}$/.test(err.code) ? err.code : `http_${err.status}`;
  return err instanceof Error ? err.name : "error";
}

export const NO_BOT_CREDENTIALS = "no bot credentials";

export interface TeamsCreds {
  appId: string;
  appPassword: string;
  tenantId: string;
}

export async function teamsCreds(installId: string): Promise<TeamsCreds> {
  const [appId, appPassword, tenantId] = await Promise.all([getSecret(installId, "app_id"), getSecret(installId, "app_password"), getSecret(installId, "tenant_id")]);
  if (!appId || !appPassword || !tenantId) throw new Error(NO_BOT_CREDENTIALS);
  return { appId, appPassword, tenantId };
}

// ponytail: per-server memory; each server fetches its own token once an hour.
const tokens = new Map<string, { token: string; until: number }>();

/** Forget an install's cached tokens (new credentials, or a disconnect). */
export function forgetTokens(installId: string): void {
  for (const k of [...tokens.keys()]) if (k.startsWith(`${installId}\u0000`)) tokens.delete(k);
}

async function accessToken(installId: string, kind: keyof typeof SCOPES): Promise<string> {
  const key = `${installId}\u0000${kind}`;
  const hit = tokens.get(key);
  if (hit && hit.until > Date.now()) return hit.token;
  const c = await teamsCreds(installId);
  const form = new URLSearchParams({ grant_type: "client_credentials", client_id: c.appId, client_secret: c.appPassword, scope: SCOPES[kind] });
  const res = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(c.tenantId)}/oauth2/v2.0/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: form.toString(),
    signal: AbortSignal.timeout(10_000),
  });
  const body = (await res.json().catch(() => null)) as Record<string, any> | null;
  if (!res.ok || typeof body?.access_token !== "string") throw new TeamsApiError(res.status, String(body?.error ?? `http_${res.status}`));
  const ttl = Math.max(60, Number(body.expires_in) || 3600);
  tokens.set(key, { token: body.access_token, until: Date.now() + (ttl - 60) * 1000 });
  return body.access_token;
}

async function call(url: string, method: string, token: string, body?: unknown): Promise<Record<string, any>> {
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 429) {
    const ra = Number(res.headers.get("retry-after"));
    throw new SurfaceRateLimited(Number.isFinite(ra) && ra > 0 ? ra : 60);
  }
  const text = await res.text().catch(() => "");
  let json: Record<string, any> | null = null;
  try {
    json = text ? (JSON.parse(text) as Record<string, any>) : {};
  } catch {
    json = null;
  }
  if (!res.ok) throw new TeamsApiError(res.status, String(json?.error?.code ?? `http_${res.status}`));
  return json ?? {};
}

/** A Bot Connector call: `path` is under the service URL ("v3/conversations/…"). */
export async function botCall(installId: string, serviceUrl: string, method: string, path: string, body?: unknown): Promise<Record<string, any>> {
  if (!allowedServiceUrl(serviceUrl)) throw new TeamsApiError(400, "service_url_not_allowed");
  const base = serviceUrl.endsWith("/") ? serviceUrl : `${serviceUrl}/`;
  return call(`${base}${path}`, method, await accessToken(installId, "bot"), body);
}

export async function graphGet(installId: string, path: string): Promise<Record<string, any>> {
  return call(`${GRAPH_API}${path}`, "GET", await accessToken(installId, "graph"));
}

/** A conversation id as one path segment ("19:…@thread.tacv2;messageid=…"). */
export const seg = (id: string) => encodeURIComponent(id);
