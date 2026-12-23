/**
 * Reply addresses (PRD §5.3.1–5.3.4): `n<token>@EMAIL_REPLY_DOMAIN`, one
 * active row per (nest, person) in nest_email_addresses. Issued only when an
 * email is being sent (welcome, digest, "needs you", an answer, a capped or
 * empty refusal), never on a read.
 *
 * Available only when all hold: the feature is configured (switch, domain,
 * topic, secret), Hootie is on, the nest has email_replies on, the nest is
 * ordinary (not bound, not a chat or sealed nest, not archived), the person is
 * added, and the address is a person's (no service identity or agent).
 */
import { getDb } from "../db/client.js";
import { config } from "../config.js";
import { isNestMember } from "../channels/channel-service.js";
import { boundNest, sealedNest } from "../surfaces/sealed.js";
import { agentPrincipalOf } from "../agents/principals.js";
import { newReplyRowId, replyToken } from "./address.js";

/** An address expires this long after it was last used or issued. */
export const REPLY_ADDRESS_TTL_MS = 180 * 86_400_000;

/** The server is set up for replies (prd §10: the switch and the three settings) and Hootie is on. */
/** The reply-address MAC key must be at least this long (N-10). */
export const REPLY_SECRET_MIN_BYTES = 32;
const secretStrong = () => Buffer.byteLength(config.EMAIL_REPLY_SECRET, "utf8") >= REPLY_SECRET_MIN_BYTES;

export function repliesConfigured(): boolean {
  return (
    config.EMAIL_NEST_REPLIES &&
    !!config.EMAIL_REPLY_DOMAIN &&
    !!config.EMAIL_INBOUND_TOPIC_ARN &&
    secretStrong() &&
    config.HOOTIE_ENABLED
  );
}

/** Boot: say why email replies stay off when the secret is too short. */
export function checkReplySecretAtBoot(): void {
  if (config.EMAIL_NEST_REPLIES && !secretStrong()) {
    console.error(`[email-in] EMAIL_REPLY_SECRET must be at least ${REPLY_SECRET_MIN_BYTES} bytes; email replies stay off until it is.`);
  }
}

/** The nest exists, isn't archived, and is ordinary (not bound to a conversation, not a chat or sealed nest). */
export async function nestTakesEmail(nestId: string): Promise<{ name: string; emailReplies: boolean } | null> {
  const n = (await getDb().get("SELECT name, archived_at, email_replies FROM nests WHERE id = ?", [nestId])) as
    | { name: string; archived_at: string | null; email_replies: number | null }
    | undefined;
  if (!n || n.archived_at) return null;
  if ((await boundNest(nestId)) || (await sealedNest(nestId))) return null;
  return { name: n.name, emailReplies: Number(n.email_replies ?? 1) === 1 };
}

/** The nest's "Email the nest" switch (nests.email_replies, on by default). */
export async function nestEmailReplies(nestId: string): Promise<boolean> {
  const r = (await getDb().get("SELECT email_replies FROM nests WHERE id = ?", [nestId])) as { email_replies: number | null } | undefined;
  return Number(r?.email_replies ?? 1) === 1;
}

/**
 * What the Setup page's "Email the nest" row shows (GET/PATCH
 * /nests/:id/settings): the switch, whether the server is set up for it, and
 * the limits that apply to email questions.
 */
export async function emailRepliesSettings(nestId: string): Promise<{
  email_replies: boolean;
  email_replies_available: boolean;
  email_limits: { per_person_day: number; per_nest_day: number; asks_per_person_day: number };
}> {
  return {
    email_replies: await nestEmailReplies(nestId),
    email_replies_available: repliesConfigured(),
    email_limits: {
      per_person_day: config.EMAIL_ASK_PER_PERSON_DAY,
      per_nest_day: config.EMAIL_ASK_PER_NEST_DAY,
      asks_per_person_day: config.ASK_PER_PERSON_DAY,
    },
  };
}

export async function setNestEmailReplies(nestId: string, on: boolean): Promise<void> {
  await getDb().run("UPDATE nests SET email_replies = ? WHERE id = ?", [on ? 1 : 0, nestId]);
}

/** Whether this person can ask this nest by replying (everything in the header holds). */
export async function repliesAvailable(nestId: string, userId: string): Promise<boolean> {
  return issueReplyAddressCheck(nestId, userId);
}

async function issueReplyAddressCheck(nestId: string, userId: string): Promise<boolean> {
  if (!repliesConfigured()) return false;
  const nest = await nestTakesEmail(nestId);
  if (!nest?.emailReplies) return false;
  const user = (await getDb().get("SELECT is_service FROM users WHERE id = ?", [userId])) as { is_service: number | null } | undefined;
  if (!user || user.is_service || (await agentPrincipalOf(userId))) return false;
  return isNestMember(nestId, userId);
}

export const addressOf = (local: string) => `${local}@${config.EMAIL_REPLY_DOMAIN}`;

export interface ReplyAddress {
  id: string;
  address: string;
}

/**
 * The person's reply address for the nest, issued now if needed; null when
 * replies aren't available for them there. An active row past its expiry is
 * replaced (superseded).
 */
export async function issueReplyAddress(nestId: string, userId: string): Promise<ReplyAddress | null> {
  if (!(await issueReplyAddressCheck(nestId, userId))) return null;
  const db = getDb();
  const now = new Date();
  for (let attempt = 0; attempt < 3; attempt++) {
    const row = (await db.get(
      "SELECT id, created_at, last_used_at FROM nest_email_addresses WHERE nest_id = ? AND user_id = ? AND revoked_at IS NULL",
      [nestId, userId],
    )) as { id: string; created_at: string; last_used_at: string | null } | undefined;
    if (row) {
      const lastMs = Date.parse(row.last_used_at ?? row.created_at);
      if (Number.isFinite(lastMs) && now.getTime() - lastMs <= REPLY_ADDRESS_TTL_MS) {
        return { id: row.id, address: addressOf(replyToken(row.id, nestId, userId)) };
      }
      await db.run("UPDATE nest_email_addresses SET revoked_at = ?, revoked_reason = 'superseded' WHERE id = ? AND revoked_at IS NULL", [now.toISOString(), row.id]);
      continue;
    }
    await db.run(
      "INSERT INTO nest_email_addresses (id, nest_id, user_id, created_at, last_used_at, revoked_at, revoked_reason) VALUES (?, ?, ?, ?, NULL, NULL, NULL) ON CONFLICT DO NOTHING",
      [newReplyRowId(), nestId, userId, now.toISOString()],
    );
  }
  return null;
}

/** People who lost their place in the nest: their reply address stops working (lost_access). Members keep theirs. */
export async function revokeLostReplyAddresses(nestId: string, userIds: string[]): Promise<void> {
  const db = getDb();
  for (const userId of userIds) {
    if (await isNestMember(nestId, userId)) continue;
    await db.run(
      "UPDATE nest_email_addresses SET revoked_at = ?, revoked_reason = 'lost_access' WHERE nest_id = ? AND user_id = ? AND revoked_at IS NULL",
      [new Date().toISOString(), nestId, userId],
    );
  }
}
