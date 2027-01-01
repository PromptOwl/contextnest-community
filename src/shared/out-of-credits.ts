/**
 * Out of PromptOwl credits (PO-1865). The licence's LiteLLM key has spent the
 * owner's balance: LiteLLM answers 429 `budget_exceeded`. That is not a rate
 * limit and not a fault, so it is never retried on another route and never
 * latched: the next model call tries the gateway again, and the first one
 * after a top-up answers. The refused call itself gets one fresh licence
 * check and one retry (recheckCredits). Reads, search and writes never look
 * at credits.
 *
 * The key's owner gets the admin text with the Top up and auto top-up links.
 * A server admin who is not the owner gets the admin text and the owner's
 * email, with no link. Everyone else gets one neutral line with no link.
 */
import { config } from "../config.js";
import { getCreditState, getLicenseOwnerEmail, validateLicense } from "../auth/license.js";
import { canSeeLicenseDetail, isLicenseOwnerUser } from "../auth/license-copy.js";

export const OUT_OF_CREDITS_ADMIN =
  "This server has used all its PromptOwl credits. Top up to keep using AI. Nothing else is wrong.";
export const OUT_OF_CREDITS_NEUTRAL = "AI is paused on this server until your admin adds credits. They've been told.";
/** A server admin who is not the key's owner: PromptOwl tops up only the owner's account. */
export const outOfCreditsNotOwner = (ownerEmail: string | null | undefined) =>
  `${OUT_OF_CREDITS_ADMIN} Only the license owner${ownerEmail ? `, ${ownerEmail},` : ""} can top up.`;

export class OutOfCreditsError extends Error {
  readonly code = "out_of_credits";
  /** Payment Required: every status-based classifier reads it as a model failure. */
  readonly status = 402;
  constructor(cause?: unknown, readonly hostedTeam = false) {
    super(hostedTeam ? "Your Team has used its monthly AI credits. Try again after the next reset." : OUT_OF_CREDITS_NEUTRAL, { cause });
    this.name = "OutOfCreditsError";
  }
}

/** LiteLLM's budget refusal on PromptOwl's gateway. An own (BYOK) key's budget is not ours. */
export function isOutOfCredits(err: unknown, source: "own" | "promptowl"): boolean {
  if (err instanceof OutOfCreditsError) return true;
  if (source !== "promptowl") return false;
  const e = err as { status?: unknown; type?: unknown; message?: unknown; error?: { type?: unknown; message?: unknown; error?: { type?: unknown; message?: unknown } } } | null;
  if (e?.status !== 429 && e?.status !== 400 && e?.status !== 402) return false;
  const type = e?.error?.error?.type ?? e?.error?.type ?? e?.type;
  const text = [e?.message, e?.error?.message, e?.error?.error?.message].filter((m) => typeof m === "string").join(" ");
  return type === "budget_exceeded" || /budget has been exceeded/i.test(text);
}

/**
 * PromptOwl gives the licence key only a part of the owner's balance at each
 * licence check, so LiteLLM can refuse the key while the owner still has
 * credits. A fresh check gives the key its next part. At most one check runs
 * at a time, and at most one starts in 10 s: refused calls in the same burst
 * wait on the same check.
 */
const RECHECK_MS = 10_000;
let recheckAt = 0;
let recheckRunning: Promise<void> | null = null;
export function recheckCredits(): Promise<void> {
  if (recheckRunning) return recheckRunning;
  if (Date.now() - recheckAt < RECHECK_MS) return Promise.resolve();
  recheckAt = Date.now();
  recheckRunning = validateLicense({ forceFresh: true })
    .then(() => undefined, (err) => console.warn(`[credits] licence re-check failed: ${(err as Error)?.message}`))
    .finally(() => {
      recheckRunning = null;
    });
  return recheckRunning;
}

/** What the person who asked is told: the same body on SSE, REST (402) and MCP. */
export async function outOfCreditsBody(userId: string | null | undefined, refusal?: OutOfCreditsError): Promise<{
  code: "out_of_credits";
  error: string;
  top_up_url?: string;
  auto_top_up_url?: string;
}> {
  if (refusal?.hostedTeam) return { code: refusal.code, error: refusal.message };
  if (!(await canSeeLicenseDetail(userId))) return { code: "out_of_credits", error: OUT_OF_CREDITS_NEUTRAL };
  // A server admin who is not the owner gets the facts and who can pay, with no link.
  if (!(await isLicenseOwnerUser(userId))) return { code: "out_of_credits", error: outOfCreditsNotOwner(getLicenseOwnerEmail()) };
  const base = config.PROMPTOWL_API_URL.replace(/\/$/, "");
  return {
    code: "out_of_credits",
    error: OUT_OF_CREDITS_ADMIN,
    top_up_url: getCreditState()?.top_up_url ?? `${base}/credits?topup=open`,
    auto_top_up_url: `${base}/credits?autotopup=1`,
  };
}
