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
