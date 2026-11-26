/**
 * The state of one connect round. It is a row: bound to the person and to the
 * browser session that minted it, single use, and consumed BEFORE the code is
 * exchanged. The server enforces the single use, not a cookie.
 */
import { createHash, randomBytes, timingSafeEqual } from "crypto";
import type { Context } from "hono";
import { getSessionIdFromRequest, resolveSession } from "../auth/sessions.js";
import { getDb } from "../db/client.js";

export const OAUTH_STATE_TTL_MS = 10 * 60_000;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const iso = (ms = Date.now()) => new Date(ms).toISOString();

/** A signed-in browser: the person, and what binds a state to this session. */
export interface BrowserSession {
  userId: string;
  hash: string;
}

/** Null for an API key, an unknown cookie or an expired session. */
export async function browserSession(c: Context): Promise<BrowserSession | null> {
  const sid = getSessionIdFromRequest(c);
  const userId = sid ? await resolveSession(sid) : null;
  return sid && userId ? { userId, hash: sha(`session:${sid}`) } : null;
}

/**
 * Only a path of this app may be a return target: no scheme, no other host.
 * The result is the normalized path, because "/.//evil.test" has no second
 * host before normalization and has one after it.
 */
export function safeReturnPath(p: string | null | undefined): string | null {
  if (!p || p.length > 1000 || !p.startsWith("/") || p.startsWith("//") || p.includes("\\")) return null;
  const base = "http://app.invalid";
  let url: URL;
  try {
    url = new URL(p, base);
  } catch {
    return null;
  }
  // A return to the connect routes would start one more round.
  if (url.origin !== base || url.pathname.startsWith("//") || url.pathname.startsWith("/connections/")) return null;
  return `${url.pathname}${url.search}`;
}

export interface OAuthState {
  return_to: string | null;
  step: string | null;
}

interface Row extends OAuthState {
  state_hash: string;
  user_id: string;
  session_hash: string;
  expires_at: string;
  used_at: string | null;
}

export async function mintState(session: BrowserSession, provider: string, returnTo: string, step: string | null = null): Promise<string> {
  const db = getDb();
  await db.run("DELETE FROM oauth_states WHERE expires_at <= ?", [iso()]);
  const state = randomBytes(32).toString("base64url");
  await db.run(
    "INSERT INTO oauth_states (state_hash, provider, user_id, session_hash, return_to, step, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    [sha(state), provider, session.userId, session.hash, returnTo, step, iso(Date.now() + OAUTH_STATE_TTL_MS), iso()],
  );
  return state;
}

function sameText(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Compare-and-set: one caller only can use a row. */
async function use(row: Row | undefined, session: BrowserSession): Promise<OAuthState | null> {
  if (!row || row.used_at || Date.parse(row.expires_at) <= Date.now()) return null;
  if (row.user_id !== session.userId || !sameText(row.session_hash, session.hash)) return null;
  const r = await getDb().run("UPDATE oauth_states SET used_at = ? WHERE state_hash = ? AND used_at IS NULL", [iso(), row.state_hash]);
  return r.changes === 1 ? { return_to: row.return_to, step: row.step } : null;
}

/** The state of this session, used now. Null when it is unknown, expired, used, or from a different session. */
export async function consumeState(session: BrowserSession, provider: string, state: string): Promise<OAuthState | null> {
  const row = (await getDb().get("SELECT * FROM oauth_states WHERE state_hash = ? AND provider = ?", [sha(state), provider])) as Row | undefined;
  return use(row, session);
}

/** An open round of this session at `step`, for a provider that returned with no state. */
export async function consumeOpenStep(session: BrowserSession, provider: string, step: string): Promise<OAuthState | null> {
  const row = (await getDb().get(
    "SELECT * FROM oauth_states WHERE provider = ? AND user_id = ? AND session_hash = ? AND step = ? AND used_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1",
    [provider, session.userId, session.hash, step, iso()],
  )) as Row | undefined;
  return use(row, session);
}
