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
 * Two callers. Every path that takes a person's place in a nest away
 * (removing a collaborator, leaving, a team removal, unshare or delete; see
 * nests/lost-access.ts) drops that person's rows on every channel and
 * conversation once the change has committed: they keep nothing (walk-through
 * W-2 and B-1). Migration 120 clears the rows removals left before this, on every
 * nest, once, on conversations, private channels, and public channels the
 * person joined themselves. Any other share on a public channel can be an
 * owner's deliberate share to a guest (POST /grants allows it there), and
 * nothing stored tells the two apart, so the backfill leaves it alone. Type
 * imports only: the migrations load it.
 */
import type { Querier } from "../db/adapter.js";

/** The orphan rows' ids. Team rosters are JSON text on the team row, so the
 *  team check is a containment match on the ids (UUIDs: no false hits).
 *  `privateOnly` keeps migration 120 conservative on org/public nests, while
 *  explicit removals (settleLostAccess) drop the person's chat rows regardless
 *  of the nest's current visibility (po-2060). */
const orphanIds = (targets: string, privateOnly = true) => `
  SELECT g.id FROM grants g JOIN nests n ON n.id = g.nest_id
   WHERE g.target_type = 'document'
     AND ${targets}${privateOnly ? "\n     AND COALESCE(n.visibility, 'private') = 'private'" : ""}
     AND n.user_id <> g.user_id
     AND NOT EXISTS (SELECT 1 FROM nest_collaborators nc WHERE nc.nest_id = g.nest_id AND nc.user_id = g.user_id)
     AND NOT EXISTS (
       SELECT 1 FROM stewards s JOIN users u ON LOWER(u.email) = LOWER(s.user_email)
        WHERE s.nest_id = g.nest_id AND u.id = g.user_id AND s.is_active = 1)
     AND NOT EXISTS (
       SELECT 1 FROM teams t
        WHERE n.shared_teams LIKE '%' || t.id || '%' AND t.members LIKE '%' || g.user_id || '%')`;

/** Every chat container: a removed person keeps none of them. */
const ANY_CHAT = `(g.target LIKE 'nodes/channels/%' OR g.target LIKE 'nodes/conversations/%')`;
/** The rows migration 120 may clear: conversations, private channels
 *  (tagged #private, chat/containers.ts PRIVATE_TAG), and a public channel's
 *  row the person made by joining it themselves (granted_by is their own
 *  address: nobody shares a channel to themselves, so it is never an owner's
 *  guest share). */
const BACKFILL_CHAT = `(g.target LIKE 'nodes/conversations/%' OR (g.target LIKE 'nodes/channels/%' AND (EXISTS (
       SELECT 1 FROM node_tag_index ti WHERE ti.nest_id = g.nest_id AND ti.node_id = g.target AND ti.tag_name = 'private')
     OR EXISTS (SELECT 1 FROM users WHERE id = g.user_id AND LOWER(email) = LOWER(g.granted_by)))))`;

/** Migrations 120 and 133: every orphan in BACKFILL_CHAT, on every private nest. */
export const ORPHAN_CHAT_MEMBERSHIPS_BACKFILL = `DELETE FROM grants WHERE id IN (${orphanIds(BACKFILL_CHAT, true)});`;

/** One person's orphans in one nest, regardless of visibility (po-2060). Params: (nestId, userId). */
const ORPHAN_CHAT_MEMBERSHIPS_OF = `DELETE FROM grants WHERE id IN (${orphanIds(ANY_CHAT, false)} AND g.nest_id = ? AND g.user_id = ?)`;

/** The orphans in one private nest that are never a guest share: BACKFILL_CHAT,
 *  as in migration 120 (po-2060). Params: (nestId). */
const ORPHAN_CHAT_MEMBERSHIPS_IN_NEST = `DELETE FROM grants WHERE id IN (${orphanIds(BACKFILL_CHAT, true)} AND g.nest_id = ?)`;

/** Drop one person's orphaned membership rows in a nest. Called only by
 *  settleLostAccess (nests/lost-access.ts), after the access change. */
export async function dropOrphanChatMemberships(
  q: Pick<Querier, "run">,
  who: { nestId: string; userId: string },
): Promise<void> {
  await q.run(ORPHAN_CHAT_MEMBERSHIPS_OF, [who.nestId, who.userId]);
}

/** Sweep the orphaned chat membership rows when a nest becomes private; an
 *  owner's guest share on a public channel stays (po-2060). */
export async function dropOrphanChatMembershipsInNest(
  q: Pick<Querier, "run">,
  nestId: string,
): Promise<void> {
  await q.run(ORPHAN_CHAT_MEMBERSHIPS_IN_NEST, [nestId]);
}
