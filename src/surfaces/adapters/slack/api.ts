/**
 * Slack Web API calls. One function, form-encoded POSTs, a 10 s timeout.
 * 429 → SurfaceRateLimited(Retry-After); `ok:false` → SlackApiError(code).
 * Nothing here logs a request or response body.
 */
import { SurfaceRateLimited } from "../../contract.js";
import { config } from "../../../config.js";

export const SLACK_API = "https://slack.com/api/";

export class SlackApiError extends Error {
  constructor(public readonly code: string) {
    super(`slack: ${code}`);
  }
}

/** What a log line may say about a failed call: Slack's code, or the error's class. Never its text. */
export function slackErrorCode(err: unknown): string {
  if (err instanceof SurfaceRateLimited) return "ratelimited";
  if (err instanceof SlackApiError) return /^[a-z0-9_]{1,60}$/i.test(err.code) ? err.code : "error";
  return err instanceof Error ? err.name : "error";
}

/** Per-workspace (bot token) budget for the read methods, in calls a minute (Slack's tiers). */
const BUDGET_PER_MIN: Record<string, number> = { "users.info": 100, "conversations.members": 100, "conversations.info": 50, "users.list": 20 };
/** Longest a call waits for its budget; past it the call fails as rate-limited (under the 10 s guard limit). */
export const MAX_BUDGET_WAIT_MS = 8_000;
// ponytail: per-server memory; with several servers each gets the full budget. Shared store if that bites.
const budgets = new Map<string, number[]>(); // token + method → call times in the last minute
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms));
// Per bot token, since this server started: the control room's call and 429 counts. One entry per workspace.
const callCounts = new Map<string, { calls: number; rate_limited: number }>();

/** Slack calls and 429 answers for one bot token since this server started. */
export function slackCallCounts(token: string): { calls: number; rate_limited: number } {
  return { ...(callCounts.get(token) ?? { calls: 0, rate_limited: 0 }) };
}

/** Wait for a slot in this workspace's budget for the Slack method, or throw SurfaceRateLimited when the wait is too long. */
async function takeSlot(key: string, limit: number): Promise<void> {
  let calls = budgets.get(key);
  if (!calls) budgets.set(key, (calls = []));
  for (;;) {
    const now = Date.now();
    while (calls.length && now - calls[0] >= 60_000) calls.shift();
    const wait = calls.length >= limit ? calls[0] + 60_000 - now : 0;
    if (wait <= 0) return void calls.push(now);
    if (wait > MAX_BUDGET_WAIT_MS) throw new SurfaceRateLimited(Math.ceil(wait / 1000));
    await sleep(wait);
  }
}

export async function slackCall(
  method: string,
  params: Record<string, string | number | boolean | null | undefined>,
  opts: { token?: string | null } = {},
): Promise<Record<string, any>> {
  const form = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) form.set(k, String(v));
  const headers: Record<string, string> = { "Content-Type": "application/x-www-form-urlencoded; charset=utf-8" };
  if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
  const limit = opts.token && config.SLACK_CALL_BUDGET ? BUDGET_PER_MIN[method] : undefined;
  let res!: Response;
  for (let attempt = 0; ; attempt++) {
    if (limit) await takeSlot(`${opts.token}\u0000${method}`, limit);
    res = await fetch(`${SLACK_API}${method}`, { method: "POST", headers, body: form.toString(), signal: AbortSignal.timeout(10_000) });
    const count = opts.token ? (callCounts.get(opts.token) ?? callCounts.set(opts.token, { calls: 0, rate_limited: 0 }).get(opts.token)!) : null;
    if (count) count.calls++;
    if (res.status !== 429) break;
    if (count) count.rate_limited++;
    if (config.METRICS_ENABLED) void import("../../../ops/metrics.js").then((m) => m.recordSlackRateLimit(method));
    const ra = Number(res.headers.get("retry-after"));
    const sec = Number.isFinite(ra) && ra > 0 ? ra : 60;
    // A budgeted read waits out a short Retry-After and retries once; anything else is the caller's to handle.
    if (!limit || attempt > 0 || sec * 1000 > MAX_BUDGET_WAIT_MS) throw new SurfaceRateLimited(sec);
    await sleep(sec * 1000);
  }
  let body: Record<string, any> | null = null;
  try {
    body = (await res.json()) as Record<string, any>;
  } catch {
    body = null;
  }
  if (!res.ok || !body || body.ok !== true) throw new SlackApiError(String(body?.error ?? `http_${res.status}`));
  return body;
}

/**
 * Slack checks the client pair before the code (observed, not documented), so a dummy code tells a wrong
 * key (invalid_client_id / bad_client_secret) from a good one (invalid_code).
 * Anything else (Slack down, rate limit) does not block a save.
 */
export async function refusedClientPair(clientId: string, clientSecret: string): Promise<{ field: "client_id" | "client_secret"; error: string } | null> {
  try {
    await slackCall("oauth.v2.access", { client_id: clientId, client_secret: clientSecret, code: "nest-key-check" });
    return null;
  } catch (err) {
    const code = slackErrorCode(err);
    if (code === "invalid_client_id") return { field: "client_id", error: "Slack doesn't recognize this Client ID. Copy it again from your Slack app's Basic Information page." };
    if (code === "bad_client_secret") return { field: "client_secret", error: "Slack refused this Client secret for this Client ID. Copy it again from your Slack app's Basic Information page." };
    return null;
  }
}
