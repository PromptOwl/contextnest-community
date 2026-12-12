/**
 * What Hootie's panel and Settings → Hootie say about the model key
 * (PO-1633). Both read the server's resolved state — `model_source` and
 * `model_key_reason` (/health, /admin/settings), the same sentence agent runs
 * skip with — so no screen guesses or contradicts another.
 */

import { NO_MODEL_KEY } from "../../../src/shared/model-key-copy";

export type ModelSource = "own" | "promptowl" | null | undefined;

/** Used only by a server too old to send `model_key_reason`. */
const FALLBACK_REASON = "No model key: this server has no model connected.";

/**
 * The status line under Server settings → Hootie → Model keys. On that page
 * the admin is already where a gateway is connected, so with no credential
 * the line says what is true and where on this page to fix it, not "a server
 * admin connects one under Server settings" (#773 W-5).
 */
export function modelSourceLine(source: ModelSource, reason: string | null | undefined, byok?: boolean): string {
  if (source === "promptowl") return "Hootie and agent runs use PromptOwl's virtual key on your plan's credits.";
  if (source === "own") return "Hootie and agent runs use this server's own model gateway.";
  if (byok === undefined) return reason || FALLBACK_REASON;
  return `${NO_MODEL_KEY} ${byok ? "Connect one under Model gateway on this page." : "PromptOwl models arrive with this server's next licence check."}`;
}

/** Hootie's panel when nothing resolves: one mention of the key, and who fixes it. */
export function hootieNoKeyCopy(
  name: string,
  isAdmin: boolean,
  reason: string | null | undefined,
): { title: string; body: string; showSettings: boolean; settingsLabel: string } {
  const settingsLabel = "Open Server settings";
  // Everyone but an admin: one line, and no button they could not use (EX-6, W-3).
  if (!isAdmin) return { title: "", body: `${name} isn't set up yet; ask a server admin.`, showSettings: false, settingsLabel };
  // The admin: the server's sentence says "No model key" once (W-4).
  return { title: `${name} isn't set up yet`, body: reason || FALLBACK_REASON, showSettings: true, settingsLabel };
}
