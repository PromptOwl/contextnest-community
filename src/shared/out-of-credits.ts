/**
 * Out of PromptOwl credits (PO-1865). The licence's LiteLLM key has spent the
 * owner's balance: LiteLLM answers 429 `budget_exceeded`. That is not a rate
 * limit and not a fault, so it is never retried on another route and never
 * latched: the next model call tries the gateway again, and the first one
 * after a top-up answers. Reads, search and writes never look at credits.
 *
 * Admins (server admins and the key's owner) get the admin text and the
 * top-up link; the owner also gets the auto top-up link; everyone else gets
 * one neutral line with no link.
 */
import { config } from "../config.js";
import { getCreditState } from "../auth/license.js";
import { canSeeLicenseDetail, isLicenseOwnerUser } from "../auth/license-copy.js";

export const OUT_OF_CREDITS_ADMIN =
  "This server has used all its PromptOwl credits. Top up to keep using AI. Nothing else is wrong.";
export const OUT_OF_CREDITS_NEUTRAL = "AI is paused on this server until your admin adds credits. They've been told.";

export class OutOfCreditsError extends Error {
  readonly code = "out_of_credits";
  /** Payment Required: every status-based classifier reads it as a model failure. */
  readonly status = 402;
  constructor(cause?: unknown) {
    super(OUT_OF_CREDITS_NEUTRAL, { cause });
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

/** What the person who asked is told: the same body on SSE, REST (402) and MCP. */
export async function outOfCreditsBody(userId: string | null | undefined): Promise<{
  code: "out_of_credits";
  error: string;
  top_up_url?: string;
  auto_top_up_url?: string;
}> {
  if (!(await canSeeLicenseDetail(userId))) return { code: "out_of_credits", error: OUT_OF_CREDITS_NEUTRAL };
  const base = config.PROMPTOWL_API_URL.replace(/\/$/, "");
  return {
    code: "out_of_credits",
    error: OUT_OF_CREDITS_ADMIN,
    top_up_url: getCreditState()?.top_up_url ?? `${base}/credits?topup=open`,
    ...((await isLicenseOwnerUser(userId)) ? { auto_top_up_url: `${base}/credits?autotopup=1` } : {}),
  };
}
