/**
 * Does Hootie answer an `@hootie` (or `@nest`) in a channel on this server
 * right now? One answer for the three places that need it (PO-1650): the
 * ask-nest trigger, the @ list (knownAgents) and the post's mention outcome,
 * so the list never offers, and the result never claims, an answer the
 * trigger would not give. DMs to Hootie are deferred (C2): channels only.
 */
import { config } from "../config.js";
import { resolveModelCredential } from "../shared/model-credential.js";
import { HOOTIE_ALIASES } from "./reserved.js";

export function hootieAnswersInChannels(): boolean {
  return config.EXPERIMENTAL_AGENT_STREAM && config.HOOTIE_ENABLED && !!resolveModelCredential();
}

/** `@hootie` / `@nest`, case and a leading @ aside. */
export const isHootieAlias = (handle: string): boolean => HOOTIE_ALIASES.has(handle.trim().replace(/^@/, "").toLowerCase());
