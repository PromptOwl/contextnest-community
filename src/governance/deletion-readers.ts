/**
 * Who may be told that a document was deleted (PO-2082).
 *
 * A delete purges the versions, approvals and shares that said who could read
 * the document, so its tombstone keeps the answer: the user ids of the people
 * who could read it at that moment. GET /changes names a deletion to a
 * read-tier member only from that list.
 */
import { getDb } from "../db/client.js";
import { isStewardshipEnabled } from "../nests/service.js";
import { isServerAdminUserId, resolveNestAccess } from "../shared/access.js";
import { isChannelId } from "../channels/channel-node.js";
import { isConversationId } from "../chat/containers.js";
import { HIDE_ALL, hiddenSurfaceDrafts, isHidden } from "../surfaces/draft-visibility.js";
import { isMemoryRuleDoc } from "./access-guard.js";
import { parseSharedTeams, sharedTeamRosters } from "./teams-service.js";
import { teamRoleToPermission } from "./roles.js";
import { getApprovedVersion, unpublishedNodeIds } from "./version-service.js";

/** In a stored list: the nest's visibility also opened the document to people
 *  who are not listed. */
const VISITORS = "*";

const WRITES = ["owner", "admin", "write"];
/** Sees an unpublished draft: may write, or edits or reviews as a steward. */
const SEES_DRAFTS = [...WRITES, "editor", "reviewer"];

/**
 * The people who can read this document now: `canReadNode` for everyone the
 * nest or the document was given to, in a fixed number of queries however many
 * they are. Keep in step with it. null = can't be said. Server admins are not
 * listed (`deletionsToldTo` leaves them out too).
 */
export async function readersOfNode(nestId: string, nodeId: string): Promise<string[] | null> {
  // A chat container's readers are its member list, not the nest's.
  if (isChannelId(nodeId) || isConversationId(nodeId)) return null;
  const db = getDb();
  const [nest, rows, hidden, approved] = await Promise.all([
    db.get<{ shared_teams: string | null; visibility: string }>("SELECT shared_teams, visibility FROM nests WHERE id = ?", [nestId]),
    // A share or a document steward row covers the id and everything under it (grants-service.ts).
    db.all<{ id: string; can: string }>(
      `SELECT user_id AS id, 'owner' AS can FROM nests WHERE id = ?
       UNION ALL
       SELECT user_id, permission FROM nest_collaborators WHERE nest_id = ?
       UNION ALL
       SELECT u.id, s.role FROM stewards s JOIN users u ON LOWER(u.email) = LOWER(s.user_email)
        WHERE s.nest_id = ? AND s.is_active = 1
          AND (s.scope = 'nest'
               OR (s.scope = 'document' AND (s.node_pattern = ? OR substr(?, 1, length(s.node_pattern) + 1) = s.node_pattern || '/'))
               OR (s.scope = 'tag' AND s.tag_name IN (SELECT tag_name FROM node_tag_index WHERE nest_id = ? AND node_id = ?)))
       UNION ALL
       SELECT user_id, CASE WHEN role = 'write' THEN 'editor' ELSE 'viewer' END FROM grants
        WHERE nest_id = ? AND (target = ? OR substr(?, 1, length(target) + 1) = target || '/')`,
      [nestId, nestId, nestId, nodeId, nodeId, nestId, nodeId, nestId, nodeId, nodeId],
    ),
    hiddenSurfaceDrafts(nestId),
    getApprovedVersion(nestId, nodeId),
  ]);
  if (!nest || hidden[HIDE_ALL]) return null;
  for (const m of (await sharedTeamRosters(parseSharedTeams(nest.shared_teams))).flat()) {
    rows.push({ id: m.userId, can: teamRoleToPermission(m.role) ?? "read" });
  }

  let readers = rows;
  if (isHidden(hidden, nodeId) || isMemoryRuleDoc(nodeId)) {
    readers = rows.filter((r) => WRITES.includes(r.can));
  } else if (approved === null && (await isStewardshipEnabled(nestId)) && (await unpublishedNodeIds(nestId, nodeId)).length > 0) {
    // Only ever a draft: a view-only member sees it when it is their own.
    const author = await db.get<{ id: string }>(
      `SELECT u.id FROM node_versions v JOIN users u ON LOWER(u.email) = LOWER(v.author)
        WHERE v.nest_id = ? AND v.node_id = ? ORDER BY v.version DESC LIMIT 1`,
      [nestId, nodeId],
    );
    readers = rows.filter((r) => SEES_DRAFTS.includes(r.can) || r.id === author?.id);
  } else if (approved !== null && nest.visibility !== "private") {
    readers = [...rows, { id: VISITORS, can: "read" }];
  }
  return [...new Set(readers.map((r) => r.id).filter(Boolean))].sort();
}

/**
 * The deletions this read-tier caller may be told about, or null for "can't
 * say: compare the ids yourself". Never a partial list: one deletion that they
 * may have been able to read, but that can't be settled, makes it null.
 */
export async function deletionsToldTo<T extends { readers_json: string | null }>(
  nestId: string,
  userId: string,
  deletions: T[],
): Promise<T[] | null> {
  const access = await resolveNestAccess(nestId, userId);
  // Here through visibility or a share only, or by a path the lists don't hold.
  if (access.permission === "none" || access.isPublicReader || access.agentHandle) return null;
  if (await isServerAdminUserId(userId)) return null;
  const told: T[] = [];
  for (const d of deletions) {
    const readers = d.readers_json === null ? null : (JSON.parse(d.readers_json) as string[]);
    if (readers?.includes(userId)) told.push(d);
    else if (!readers || readers.includes(VISITORS)) return null;
  }
  return told;
}
