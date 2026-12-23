/**
 * Bot Framework request check (AC-TMS-01): the `Authorization: Bearer` JWT
 * on every activity Teams sends.
 *
 *  - RS256 only, signed by a key in the Bot Framework JWKS that is endorsed
 *    for `msteams`;
 *  - issuer https://api.botframework.com, audience = this install's app id;
 *  - not expired (5 minutes of clock skew);
 *  - its `serviceurl` claim equals the activity's serviceUrl, and that URL is
 *    the public-cloud Bot Connector host (public cloud only: the keys come
 *    from the public-cloud metadata, so government clouds are refused).
 *
 * The OpenID document and the keys are fetched with fetch (no SDK) and kept
 * for a day; an unknown key id refreshes them at most once every 5 minutes.
 */
import { createLocalJWKSet, jwtVerify, type JWK } from "jose";
import { allowedServiceUrl, sameServiceUrl } from "./api.js";

export const BF_OPENID_URL = "https://login.botframework.com/v1/.well-known/openidconfiguration";
export const BF_ISSUER = "https://api.botframework.com";
const KEYS_TTL_MS = 24 * 3600_000;
const FORCE_EVERY_MS = 5 * 60_000;
const CLOCK_SKEW_S = 300;

let cache: { keys: JWK[]; at: number } | null = null;
let lastForced = 0;

async function loadKeys(force: boolean): Promise<JWK[]> {
  if (cache && !force && Date.now() - cache.at < KEYS_TTL_MS) return cache.keys;
  const cfg = (await (await fetch(BF_OPENID_URL, { signal: AbortSignal.timeout(10_000) })).json()) as { jwks_uri?: string };
  const uri = String(cfg.jwks_uri ?? "");
  if (!/^https:\/\/login\.botframework\.com\//.test(uri)) throw new Error("unexpected jwks_uri");
  const jwks = (await (await fetch(uri, { signal: AbortSignal.timeout(10_000) })).json()) as { keys?: Array<JWK & { endorsements?: string[] }> };
  // Only keys endorsed for Teams sign a Teams activity.
  const keys = (jwks.keys ?? []).filter((k) => Array.isArray(k.endorsements) && k.endorsements.includes("msteams")).map(({ endorsements: _e, ...k }) => k as JWK);
  cache = { keys, at: Date.now() };
  return keys;
}

/** Tests only: forget the cached keys. */
export function resetBotKeys(): void {
  cache = null;
  lastForced = 0;
}

async function verifyWith(token: string, keys: JWK[], appId: string) {
  return jwtVerify(token, createLocalJWKSet({ keys }), { issuer: BF_ISSUER, audience: appId, algorithms: ["RS256"], clockTolerance: CLOCK_SKEW_S });
}

/** True when the request's bearer token is a valid Bot Framework token for this app and this service URL. */
export async function verifyBotToken(authorization: string | null | undefined, appId: string | null, serviceUrl: unknown): Promise<boolean> {
  const m = /^Bearer\s+([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/.exec(String(authorization ?? "").trim());
  if (!m || !appId || !allowedServiceUrl(serviceUrl)) return false;
  let payload: Record<string, unknown>;
  try {
    payload = (await verifyWith(m[1], await loadKeys(false), appId)).payload;
  } catch (err) {
    // A key Teams rotated in since we last looked: refresh once, then try again.
    if ((err as { code?: string })?.code !== "ERR_JWKS_NO_MATCHING_KEY" || Date.now() - lastForced < FORCE_EVERY_MS) return false;
    lastForced = Date.now();
    try {
      payload = (await verifyWith(m[1], await loadKeys(true), appId)).payload;
    } catch {
      return false;
    }
  }
  return sameServiceUrl(payload.serviceurl, serviceUrl);
}
