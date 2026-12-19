/**
 * Surfaces notices: admin alerts (guard pauses, disowned links) and user
 * notices ("your account was linked"). Each is a surface_notices row —
 * counts and kinds only, never names or message text — plus an account-level
 * inbox row (`surfaces_notice`, nest null) per recipient, which the email gate
 * puts in their digest (prd-s4 §3.1). A failed row never fails the action
 * that raised the notice.
 */
import { v4 as uuid } from "uuid";
import { getDb } from "../../db/client.js";
import { isLicenseAdminEmail } from "../../auth/license.js";
import { isSuperAdmin } from "../../governance/access-service.js";
import { ORG_ID } from "../flags.js";
import { logCaught } from "../log.js";

export interface NoticeInput {
  kind: string;
  audience: "admins" | "user";
  recipientUserId?: string | null;
  bindingId?: string | null;
  nestId?: string | null;
  /** Counts/kinds only. */
  detail?: Record<string, unknown>;
  /** Plain subject + text for the email (no names of other people, no message text). */
  subject: string;
  text: string;
  /** Explicit recipients (e.g. a nest's admins) instead of the audience default. */
  to?: string[];
}

/** Every server admin (license admin + superadmins): the org admins here. */
export async function serverAdminUsers(): Promise<Array<{ id: string; email: string; name: string | null }>> {
  const rows = (await getDb().all("SELECT id, email, name FROM users WHERE COALESCE(is_service, 0) = 0")) as Array<{ id: string; email: string; name: string | null }>;
  return rows.filter((r) => !!r.email && (isLicenseAdminEmail(r.email) || isSuperAdmin(r.email)));
}

export async function recordNotice(n: NoticeInput): Promise<string> {
  const id = uuid();
  let to: string[] = [];
  if (n.to) {
    to = n.to.filter((e) => typeof e === "string" && e.includes("@"));
  } else if (n.audience === "user" && n.recipientUserId) {
    const u = (await getDb().get("SELECT email FROM users WHERE id = ?", [n.recipientUserId])) as { email?: string } | undefined;
    if (u?.email) to = [u.email];
  } else if (n.audience === "admins") {
    to = (await serverAdminUsers()).map((a) => a.email);
  }
  // email_outcome: "queued" once the rows are written (the digest sends them).
  let outcome: string = "none";
  if (to.length) {
    try {
      const { insertNotification } = await import("../../notify/inbox.js");
      for (const email of to) {
        await insertNotification({ nestId: null, userEmail: email, kind: "surfaces_notice", subjectId: id, message: n.subject });
      }
      outcome = "queued";
    } catch (err) {
      logCaught("notice", err, { kind: n.kind, binding: n.bindingId, call: "notify" }, "warn");
      outcome = "failed";
    }
  }
  await getDb().run(
    `INSERT INTO surface_notices (id, org_id, kind, audience, recipient_user_id, binding_id, nest_id, detail, email_outcome, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id,
      ORG_ID,
      n.kind,
      n.audience,
      n.recipientUserId ?? null,
      n.bindingId ?? null,
      n.nestId ?? null,
      JSON.stringify(n.detail ?? {}),
      outcome,
      new Date().toISOString(),
    ],
  );
  return id;
}
