/**
 * Chat membership rows that outlive a person's place in the nest (rollup 4
 * walk-through W-2).
 *
 * A channel's or a conversation's member list is a read share on its node
 * (chat/containers.ts addPersonMember). Such a share means something only
 * while the person is still added to the nest ("someone removed from the
 * nest keeps nothing", API.md). Left behind, it counted as an ordinary share:
 * the nest stayed in the removed person's list as "Shared by … · Viewer" and
 * GET /nests/:id answered them 200 with the owner's id.
 *
 * An orphan is such a row on a private nest whose person is no longer its
 * owner, a collaborator, a member of a team shared onto it, or a nest-wide
 * steward. Org and public nests are left alone: there the person may still
 * reach the nest (and its chat) through the visibility.
 *
 * Two callers. Removing a collaborator drops that person's rows on every
 * channel and conversation, in the same transaction as the removal: they keep
 * nothing. Migration 120 clears the rows removals left before this, on every
 * nest, once, but only on conversations and private channels. A share on a
 * public channel can also be an owner's deliberate share to a guest (POST
 * /grants allows it there), and nothing stored tells the two apart. Type
 * imports only: the migrations load it.
 */
import type { Querier } from "../db/adapter.js";

/** The orphan rows' ids. Team rosters are JSON text on the team row, so the
 *  team check is a containment match on the ids (UUIDs: no false hits). */
const orphanIds = (targets: string) => `
  SELECT g.id FROM grants g JOIN nests n ON n.id = g.nest_id
   WHERE g.target_type = 'document'
     AND ${targets}
     AND COALESCE(n.visibility, 'private') = 'private'
     AND n.user_id <> g.user_id
     AND NOT EXISTS (SELECT 1 FROM nest_collaborators nc WHERE nc.nest_id = g.nest_id AND nc.user_id = g.user_id)
     AND NOT EXISTS (
       SELECT 1 FROM stewards s JOIN users u ON LOWER(u.email) = LOWER(s.user_email)
        WHERE s.nest_id = g.nest_id AND u.id = g.user_id AND s.is_active = 1 AND s.scope = 'nest')
     AND NOT EXISTS (
       SELECT 1 FROM teams t
        WHERE n.shared_teams LIKE '%' || t.id || '%' AND t.members LIKE '%' || g.user_id || '%')`;

/** Every chat container: a removed person keeps none of them. */
const ANY_CHAT = `(g.target LIKE 'nodes/channels/%' OR g.target LIKE 'nodes/conversations/%')`;
/** Conversations and private channels (tagged #private, chat/containers.ts PRIVATE_TAG). */
const PRIVATE_CHAT = `(g.target LIKE 'nodes/conversations/%' OR (g.target LIKE 'nodes/channels/%' AND EXISTS (
       SELECT 1 FROM node_tag_index ti WHERE ti.nest_id = g.nest_id AND ti.node_id = g.target AND ti.tag_name = 'private')))`;

/** Migration 120: every orphan on a conversation or private channel, on every nest. */
export const ORPHAN_CHAT_MEMBERSHIPS_BACKFILL = `DELETE FROM grants WHERE id IN (${orphanIds(PRIVATE_CHAT)});`;

/** One person's orphans in one nest. Params: (nestId, userId). */
const ORPHAN_CHAT_MEMBERSHIPS_OF = `DELETE FROM grants WHERE id IN (${orphanIds(ANY_CHAT)} AND g.nest_id = ? AND g.user_id = ?)`;

/** Drop one person's orphaned membership rows in a nest; run it with the
 *  transaction that removed their access. */
export async function dropOrphanChatMemberships(
  q: Pick<Querier, "run">,
  who: { nestId: string; userId: string },
): Promise<void> {
  await q.run(ORPHAN_CHAT_MEMBERSHIPS_OF, [who.nestId, who.userId]);
}
