/**
 * In-app inbox writes. Every `notifications` row goes through here so the
 * message log sees each one (channel "inbox"). The INSERT keeps the exact
 * failure semantics callers had before — it throws on a DB error, and callers
 * that caught still catch — while the log write never throws.
 */
import { v4 as uuid } from "uuid";
import { getDb } from "../db/client.js";
import { recordOutbound, senderFor, type OutboundContext } from "./outbound-log.js";
import { announceWorkTo } from "../me/work-events.js";
import { surfacesInboxEvent } from "../surfaces/personal-dm-hook.js";

/**
 * Every inbox kind (prd-s4 §3.2). `InboxRow.kind` is this union, so a new
 * kind can't be written without being listed here, and the policy file
 * (email-policy.default.json) gives each one an email class; a test checks
 * that every kind has one.
 */
export const NOTIFICATION_KINDS = [
  "review_requested",
  "review_escalated",
  "access_requested",
  "deletion_requested",
  "mention",
  "pending_push",
  "mention_reader_review",
  "access_approved",
  "access_denied",
  "review_approved",
  "review_rejected",
  "deletion_deleted",
  "deletion_declined",
  "deletion_archived",
  "assigned",
  "task_due",
  "comment",
  "comment_reply",
  "external_edit",
  "nest_invite",
  "doc_shared",
  "steward",
  "agent_notify",
  "agent_cost_limit",
  "surfaces_notice",
  "memory_notice",
  "channel_nest",
  "dm_nest",
  "approve_always_saved",
  "approve_always_stopped",
  "nest_agent_name_clash",
] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export interface InboxRow {
  /** The nest the row is about; null for an account-level notice, which is
   *  about the person and no nest (W-1: "You no longer have access to …"). */
  nestId: string | null;
  userEmail: string;
  kind: NotificationKind;
  subjectId: string;
  message: string;
  createdAt?: string;
}

/** How an inbox message names a person: their display name, else the email. */
export async function personLabel(email: string): Promise<string> {
  const row = (await getDb().get(
    "SELECT name FROM users WHERE LOWER(email) = LOWER(?) LIMIT 1",
    [email],
  )) as { name: string | null } | undefined;
  return row?.name?.trim() || email;
}

/**
 * Write one inbox row. `from` is the actor (who asked, approved, mentioned):
 * the gated emails name them. The row's email columns come from the email
 * gate (prd-s4 §3.4 rule 1); a "now" row opens or joins the person's window.
 * `noEmail`: the event already had its own email (the welcome email).
 */
export async function insertNotification(
  row: InboxRow,
  ctx: OutboundContext & { from?: string | null; noEmail?: boolean } = {},
): Promise<void> {
  const email = row.userEmail.toLowerCase();
  // A sealed personal nest notifies its owner only (re-review R3-H1a).
  if (row.nestId) {
    const { sealedNest } = await import("../surfaces/sealed.js");
    const sealed = await sealedNest(row.nestId);
    if (sealed?.chat) {
      // A channel's own nest (PO-1555): only someone who can read it now.
      const { resolveNestAccess } = await import("../shared/access.js");
      const u = (await getDb().get("SELECT id FROM users WHERE LOWER(email) = ?", [email])) as { id: string } | undefined;
      if (!u || (await resolveNestAccess(row.nestId, u.id)).permission === "none") return;
    } else if (sealed && sealed.ownerEmail.toLowerCase() !== email) return;
  }
  const createdAt = row.createdAt ?? new Date().toISOString();
  const gate = await import("./email-gate.js");
  const fields = await gate.emailFieldsAtInsert({ nestId: row.nestId, userEmail: email, kind: row.kind }, ctx.noEmail);
  const actor = ctx.from ? ctx.from.toLowerCase() : null;
  const id = uuid();
  await getDb().run(
    `INSERT INTO notifications (id, nest_id, user_email, kind, subject_id, message, created_at, actor_email, email_class, email_state)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, row.nestId, email, row.kind, row.subjectId, row.message, createdAt, actor, fields.email_class, fields.email_state],
  );
  if (fields.windowUserId) await gate.openWindow(fields.windowUserId, Date.parse(createdAt)).catch((err) => console.error("[email-gate] window failed", err));
  // The person's open streams re-read My Work now (PO-1681).
  void announceWorkTo(email, "work");
  // The same row as a DM, when the person takes them (PO-2195).
  surfacesInboxEvent({ id, kind: row.kind, nestId: row.nestId, nodeId: ctx.nodeId ?? null, userEmail: email, text: row.message });
  const { from, noEmail: _noEmail, ...rest } = ctx;
  void _noEmail;
  await recordOutbound({
    channel: "inbox",
    ...senderFor(from),
    ...rest,
    nestId: rest.nestId ?? row.nestId ?? undefined,
    recipients: [email],
    subject: row.kind,
    body: row.message,
    status: "sent",
  });
}
