/**
 * The one sentence every surface uses when there is nothing to call a model
 * with (PO-1633): resolveModelCredential() came back null. Hootie's panel and
 * Settings read it from /health and /settings (`model_key_reason`), agent runs
 * and watchers skip with it, the hire catalog and Hootie's 503 refuse with it.
 * No imports, so the UI's tests can check their copy against it.
 */

/** What is true when no credential resolves, on any licence. */
export const NO_MODEL_KEY = "No model key: this server has no PromptOwl model gateway and no model gateway of its own.";

/** What an admin can do about it. With byok they connect a gateway; without
 *  it the PromptOwl gateway comes with the licence. */
export function noModelKeyFix(byok: boolean): string {
  return byok
    ? "A server admin connects one under Server settings → Hootie → Model gateway."
    : "PromptOwl models arrive with this server's next licence check. If this persists, ask your server admin.";
}

export function noModelKeyReason(byok: boolean): string {
  return `${NO_MODEL_KEY} ${noModelKeyFix(byok)}`;
}
