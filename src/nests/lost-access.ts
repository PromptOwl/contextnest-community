/**
 * The one rule for a person losing their place in a nest (rollup 4
 * walk-throughs W-2 and B-1).
 *
 * Every path that can take a person's place away calls this after its own
 * change has committed: removing a collaborator, leaving the nest, removing
 * someone from a team shared onto it, replacing that team's roster,
 * unsharing the team, deleting the team. For each person it
 *   1. drops their chat membership rows (chat/orphan-memberships.ts), which
 *      would otherwise keep the nest in their list as a share,
 *   2. drops their personal pins once they reach the nest no other way,
 *   3. ends their Approve always in the channels they are no longer in
 *      (channels/approve-always.ts), telling them why (an account-level
 *      notice when the nest itself is gone, W-1),
 *   4. tells their open screens that their chat changed,
 *   5. revokes their reply address for the nest (Email a nest, reason
 *      lost_access), only when they are no longer a member at all,
 * and then lets the nest's channel nests follow (PO-1555).
 *
 * Each step checks "still reaches the nest another way" itself, so calling
 * this for someone who is still a member (a collaborator who also left a
 * team) changes nothing for them.
 */
import { getDb } from "../db/client.js";
import { dropOrphanChatMemberships } from "../chat/orphan-memberships.js";
import { dropPersonalPinsIfGone } from "../nodes/doc-pins.js";

export async function settleLostAccess(nestId: string, userIds: Iterable<string>): Promise<void> {
  const people = [...new Set(userIds)].filter(Boolean);
  if (people.length === 0) return;
  const { announceWork, forgetHearing } = await import("../me/work-events.js");
  const { endWhereGone } = await import("../channels/approve-always.js");
  for (const userId of people) {
    await dropOrphanChatMemberships(getDb(), { nestId, userId });
    await dropPersonalPinsIfGone(nestId, userId);
    await endWhereGone(nestId, userId).catch(() => {});
    forgetHearing(userId); // their cached "may hear" answers are stale now (PO-1681)
    announceWork(userId, "chat");
  }
  await (await import("../email-nest/replies.js")).revokeLostReplyAddresses(nestId, people).catch(() => {});
  // Memory rules they owned pass to the nest owner, who is told (Memory §11.12).
  const { ownerLeft } = await import("../memory/service.js");
  for (const userId of people) await ownerLeft(nestId, userId);
  await (await import("../chat/chat-nests.js")).syncChatNestsOfParent(nestId);
}

/** The same rule for a team change: every nest in `nestIds` (the nests that
 *  shared the team, read before the change) for every person in `userIds`. */
export async function settleLostTeamAccess(nestIds: string[], userIds: Iterable<string>): Promise<void> {
  const people = [...new Set(userIds)];
  for (const nestId of nestIds) await settleLostAccess(nestId, people);
}

/**
 * The mirror rule for a person gaining a place in a nest (PO-1853): being
 * added as a collaborator, or through a team shared onto it, or a team member
 * added to such a team. Called after the change has committed. For each
 * person it
 *   1. joins them to the nest's #general (channels/general.ts, EX-2),
 *   2. tells their open screens that their chat changed (PO-1681),
 * and then lets the nest's channel nests follow: a private-channel membership
 * counts again (PO-1555).
 */
export async function settleGainedAccess(nestId: string, userIds: Iterable<string>): Promise<void> {
  const people = [...new Set(userIds)].filter(Boolean);
  if (people.length === 0) return;
  const { announceWork, forgetHearing } = await import("../me/work-events.js");
  await (await import("../channels/general.js")).joinGeneral(nestId, people);
  for (const userId of people) {
    forgetHearing(userId); // cached "may hear" answers are stale now (PO-1681)
    announceWork(userId, "chat");
  }
  await (await import("../chat/chat-nests.js")).syncChatNestsOfParent(nestId);
}

/** The same rule for a team change: every nest that shares the team. */
export async function settleGainedTeamAccess(nestIds: string[], userIds: Iterable<string>): Promise<void> {
  const people = [...userIds];
  for (const nestId of nestIds) await settleGainedAccess(nestId, people);
}
