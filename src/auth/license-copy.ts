import { config } from "../config.js";
import { getDb } from "../db/client.js";
import { isServerAdminUserId } from "../shared/access.js";
import { FREE_TIER_EXCEEDED_MESSAGE } from "./free-tier.js";
import { getLicenseOwnerEmail, getOfflineLock, getSuspensionReason, isSuspended } from "./license.js";

/**
 * What a licensing problem says, and to whom.
 *
 * A lapsed, expired or suspended license is a conversation between PromptOwl
 * and the customer's admin — not something to put in front of their people.
 * Everyone else gets one neutral sentence with no licensing vocabulary in it;
 * the license owner and server admins get the specifics and who to talk to.
 */
export const NEUTRAL_READ_ONLY =
  "This workspace is read-only right now. Your administrator has been notified.";

/** What an admin is told when PromptOwl has been unreachable past the offline limit. */
export function offlineLockMessage(since: string): string {
  return `This server hasn't reached PromptOwl to check its license since ${since}, so it is read-only after 24 hours offline. Reading still works and nothing has been deleted. Allow outbound HTTPS to ${config.PROMPTOWL_API_URL}; writing comes back on the next successful check.`;
}

/**
 * May this caller see why the server is read-only, and fix it? Server admins
 * (open mode, the license owner, superadmins) — plus the owner of the installed
 * key even after it lapsed, since a lapsed license no longer makes them admin
 * and they are exactly the person who has to act.
 */
export async function canSeeLicenseDetail(
  userId: string | null | undefined,
): Promise<boolean> {
  if (config.AUTH_MODE === "open") return true;
  if (!userId) return false;
  try {
    if (await isServerAdminUserId(userId)) return true;
  } catch {
    return false;
  }
  return isLicenseOwnerUser(userId);
}

/**
 * Is this account the license key's owner (not merely a server admin)? Only
 * the owner gets the billing links: PromptOwl opens them for whoever is signed
 * in there, so a server admin would buy for their own account. OPEN mode has
 * no accounts: its one local user acts as the owner.
 */
export async function isLicenseOwnerUser(userId: string | null | undefined): Promise<boolean> {
  if (config.AUTH_MODE === "open") return true;
  const owner = getLicenseOwnerEmail()?.toLowerCase();
  if (!owner || !userId) return false;
  try {
    const row = (await getDb().get("SELECT email FROM users WHERE id = ?", [userId])) as { email?: string } | undefined;
    return row?.email?.toLowerCase() === owner;
  } catch {
    return false;
  }
}

/** Why a gated call is refused, worded for who asked: only an admin hears
 *  the reason (suspension, offline lock, license), like REST's readOnlyDenial. */
export async function readOnlyMessage(userId: string, blocked = "writes are blocked"): Promise<string> {
  if (!(await canSeeLicenseDetail(userId))) return NEUTRAL_READ_ONLY;
  if (isSuspended()) {
    const reason = getSuspensionReason();
    return `This server is suspended by PromptOwl; ${blocked}${
      reason ? ` — ${reason}` : ""
    }. Contact support@promptowl.ai.`;
  }
  const offlineSince = getOfflineLock();
  if (offlineSince) return offlineLockMessage(offlineSince);
  return FREE_TIER_EXCEEDED_MESSAGE;
}
