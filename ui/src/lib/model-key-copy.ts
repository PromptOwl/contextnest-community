/**
 * What Hootie's panel and Settings → Hootie say about the model key
 * (PO-1633). Both read the server's resolved state — `model_source` and
 * `model_key_reason` (/health, /admin/settings), the same sentence agent runs
 * skip with — so no screen guesses or contradicts another.
 */

export type ModelSource = "own" | "promptowl" | null | undefined;

/** Used only by a server too old to send `model_key_reason`. */
const FALLBACK_REASON = "No model key: this server has no model connected.";

/** The status line under Settings → Hootie → Model keys. */
export function modelSourceLine(source: ModelSource, reason: string | null | undefined): string {
  if (source === "promptowl") return "Hootie and agent runs use PromptOwl's virtual key on your plan's credits.";
  if (source === "own") return "Hootie and agent runs use this server's own model gateway.";
  return reason || FALLBACK_REASON;
}

/** Hootie's panel when nothing resolves. */
export function hootieNoKeyCopy(
  name: string,
  isAdmin: boolean,
  reason: string | null | undefined,
): { title: string; body: string; showSettings: boolean } {
  const why = reason || FALLBACK_REASON;
  return {
    title: `${name} has no model key`,
    body: isAdmin ? why : `${why.split(". ")[0].replace(/\.?$/, ".")} Ask your server admin to connect one.`,
    showSettings: isAdmin,
  };
}
