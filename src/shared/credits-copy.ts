/**
 * What a person is told when this server's PromptOwl credits run out (S2),
 * and how a LiteLLM budget error is recognised. The licence owner's wallet
 * pays for every call on PromptOwl's model gateway; own keys never touch it.
 * No imports, so the UI's tests can check their copy against it.
 */

/** The licence owner and server admins: what happened and the one step to fix it. */
export const OUT_OF_CREDITS_ADMIN =
  "This server has used all its PromptOwl credits. Top up to keep using AI. Nothing else is wrong.";

/** Everyone else: no billing vocabulary, nothing to do. */
export const OUT_OF_CREDITS_MEMBER = "AI is paused on this server until your admin adds credits. They've been told.";

export function outOfCreditsMessage(forAdmin: boolean): string {
  return forAdmin ? OUT_OF_CREDITS_ADMIN : OUT_OF_CREDITS_MEMBER;
}

const BUDGET_RE = /budget_exceeded|ExceededBudget|Budget has been exceeded/i;

/**
 * LiteLLM refusing a call because the key's budget is spent, e.g. 400
 * `{"error":{"message":"Budget has been exceeded! …","type":"budget_exceeded"}}`.
 * Matched only, never kept or logged.
 */
export function isBudgetExceededError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { status?: unknown; message?: unknown; error?: unknown };
  if (e.status !== 400 && e.status !== 402 && e.status !== 429) return false;
  let body = "";
  try {
    body = e.error === undefined ? "" : JSON.stringify(e.error);
  } catch {}
  return BUDGET_RE.test(`${typeof e.message === "string" ? e.message : ""} ${body}`);
}
