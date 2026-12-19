/**
 * The one membership guard for a person's own nest-email settings (prd.md §11
 * "Unsubscribe (self)", §21 A4; prd-s4 §11 "Per-nest override"): only a person
 * ADDED to the nest (owner, collaborator, steward, team member) manages its
 * emails. A public or org-visible reader and a server admin who isn't a member
 * are refused, and nothing is written. Shared by GET/PUT /nests/:id/email/me
 * and MCP `context_nest_email`.
 */
import { isNestMember } from "../channels/channel-service.js";
import { ForbiddenError } from "../shared/errors.js";

export const NEST_EMAIL_NOT_MEMBER = "Nest not found or not accessible. Only people added to a nest manage its emails.";

/** Whether `userId` may read or set their own email settings for this nest. */
export async function mayManageNestEmail(nestId: string, userId: string): Promise<boolean> {
  return isNestMember(nestId, userId).catch(() => false);
}

/** Throws 403 (NEST_EMAIL_NOT_MEMBER) unless the caller is a member of the nest. */
export async function requireNestEmailMember(nestId: string, userId: string): Promise<void> {
  if (!(await mayManageNestEmail(nestId, userId))) throw new ForbiddenError(NEST_EMAIL_NOT_MEMBER);
}

/** EX-72's refusal, shared with PATCH /nests/:id/settings. */
export const NEST_SETTINGS_NOT_ADMIN = "Only a nest admin, the nest owner, or the server license-admin can update nest settings.";

/**
 * Who may turn email to the nest on or off (`email_replies`, prd.md §5, §12,
 * EX-72): the owner, an admin collaborator, or the license-admin. Another
 * server superadmin's override doesn't count.
 */
export async function mayChangeNestEmailReplies(nestId: string, userId: string): Promise<boolean> {
  const { isLicenseAdminUserId } = await import("../auth/license.js");
  if (await isLicenseAdminUserId(userId)) return true;
  const { resolveNestAccess } = await import("../shared/access.js");
  const access = await resolveNestAccess(nestId, userId).catch(() => null);
  return !!access && !access.serverAdmin && (access.permission === "owner" || access.permission === "admin");
}
