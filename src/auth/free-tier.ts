import { getCurrentLicense, isOfflineLocked, isSuspended } from "./license.js";
import { countBilled } from "./seats.js";

/**
 * Free tier: a small deployment can write without a PromptOwl license.
 *
 * The published Free tier is "free for up to 10 users, on our cloud or your
 * servers", so a server with no valid license keeps accepting writes while it
 * has FREE_TIER_MAX_USERS or fewer billed users: owners, admins, reviewers,
 * server admins (countBilled). Readers and editors never count here, on
 * private nests too: this gate keeps the count from before private-nest
 * access became a seat (S5), so no server goes read-only on upgrade, and
 * sign-ups alone can't close the gate.
 * Past that, the license gate applies exactly as before.
 *
 * Every write gate (REST nest routes, server-level and per-nest MCP, workflow
 * runs) asks writesAllowed(), so the paths cannot drift apart.
 */
export const FREE_TIER_MAX_USERS = 10;

/** What an admin is told when an unlicensed server is past the Free tier. */
export const FREE_TIER_EXCEEDED_MESSAGE =
  `This server has more than ${FREE_TIER_MAX_USERS} users and no valid PromptOwl license, so writes are disabled. ` +
  `Install a license (POST /license/install) or bring the server back to ${FREE_TIER_MAX_USERS} or fewer users.`;

/**
 * True when the server has no more billed users than the Free tier allows.
 * ponytail: count and write aren't atomic, same as assertCanGrant — a burst at
 * the limit can briefly pass; editors stay capped by Free's maxSubscribers: 0.
 */
export async function withinFreeTier(): Promise<boolean> {
  return (await countBilled({ privateNestSeats: false })).users <= FREE_TIER_MAX_USERS;
}

/**
 * May this server accept writes right now? Never while PromptOwl's kill switch
 * is engaged or the license has gone unchecked past the offline limit;
 * otherwise yes with a valid license, or without one while the server is
 * within the Free tier. Reads the user count only when unlicensed.
 */
export async function writesAllowed(): Promise<boolean> {
  if (isSuspended() || isOfflineLocked()) return false;
  if (getCurrentLicense()?.valid) return true;
  return withinFreeTier();
}

/**
 * May this server serve its licensed reads (version history: GET /me/stream,
 * GET …/versions and the other governance views) right now? Yes with a valid
 * license; without one, exactly when writes are allowed (the Free tier, not
 * suspended, not offline-locked). One predicate for the REST gates and the
 * server-level MCP (po-1375), so they cannot drift. A refused request then
 * asks readOnlyDenial for the wording, which calls writesAllowed again: a
 * second count on a request already refused, deliberately not cached away.
 */
export async function licensedReadsAllowed(): Promise<boolean> {
  return !!getCurrentLicense()?.valid || (await writesAllowed());
}
