/**
 * Document + folder access grants — sharing, distinct from stewardship.
 *
 * Stewardship is REVIEW governance (who approves changes). Grants are ACCESS:
 * "user U may read/write this document" or "…everything under this folder".
 * A grant lets an owner/admin share a single doc or a folder with someone who
 * is NOT a nest-wide collaborator — the recipient can reach exactly the
 * granted node(s) and nothing else.
 *
 * Resolution: a grant covers a node when the node's id equals the target
 * (exact) OR sits under it (`target + "/"` prefix). The same prefix test
 * serves both types — a document grant `nodes/foo` also covers its
 * sub-resources (`nodes/foo/versions`), and a folder grant `nodes/gtm`
 * covers `nodes/gtm/deals/x`. `write` outranks `read`.
 */
import { v4 as uuid } from "uuid";
import { getDb } from "../db/client.js";
import { ConflictError, ValidationError } from "../shared/errors.js";
import { assertCanGrant, billingConfirmed, permissionClass } from "../auth/seats.js";
import { insertNotification } from "../notify/inbox.js";
import { prettyFolderPath, titleForNode } from "./title-resolver.js";

export type GrantRole = "read" | "write";
export type GrantTargetType = "document" | "folder";

export interface GrantRow {
  id: string;
  nest_id: string;
  target_type: GrantTargetType;
  target: string;
  user_id: string;
  role: GrantRole;
  granted_by: string;
  created_at: string;
  updated_at: string;
}

const rank = (r: GrantRole): number => (r === "write" ? 2 : 1);

/**
 * The caller's share grants PLUS their document/tag steward rows, as the same
 * (target, role) pairs (po-1569): a scoped steward reads only what its rows
 * cover, exactly like a grantee. A tag row expands to each tagged node id; an
 * editor steward is `write`, reviewer/viewer `read`. Nest-scope rows are left
 * out — they get nest-wide read in resolveNestAccess. Params: (nestId, userId) ×3.
 */
const STEWARD_ROLE = "CASE WHEN s.role = 'editor' THEN 'write' ELSE 'read' END";
const GRANT_ROWS_SQL = `
  SELECT target, role FROM grants WHERE nest_id = ? AND user_id = ?
  UNION ALL
  SELECT s.node_pattern AS target, ${STEWARD_ROLE} AS role
    FROM stewards s JOIN users u ON LOWER(u.email) = LOWER(s.user_email)
   WHERE s.nest_id = ? AND u.id = ? AND s.is_active = 1
     AND s.scope = 'document' AND s.node_pattern IS NOT NULL
  UNION ALL
  SELECT t.node_id AS target, ${STEWARD_ROLE} AS role
    FROM stewards s JOIN users u ON LOWER(u.email) = LOWER(s.user_email)
    JOIN node_tag_index t ON t.nest_id = s.nest_id AND t.tag_name = s.tag_name
   WHERE s.nest_id = ? AND u.id = ? AND s.is_active = 1 AND s.scope = 'tag'`;
const grantRowParams = (nestId: string, userId: string) => [
  nestId, userId, nestId, userId, nestId, userId,
];

/** Highest grant role the user holds over `nodeId` in this nest, or null.
 *  An archived nest is read-only for everyone, so a `write` grant reads back
 *  as `read` there — the same cap resolveNestAccess puts on nest permission.
 *  It has to land here: a grantee has no collaborator row for that cap to
 *  clamp, and every grant path (middleware, canRequestDeletion, myGrant)
 *  routes through this one resolver. */
export async function resolveNodeGrant(
  nestId: string,
  userId: string,
  nodeId: string,
): Promise<GrantRole | null> {
  if (!userId || !nodeId) return null;
  const rows = (await getDb().all(
    `SELECT g.target, g.role, n.archived_at
       FROM (${GRANT_ROWS_SQL}) g
       JOIN nests n ON n.id = ?`,
    [...grantRowParams(nestId, userId), nestId],
  )) as Array<{
    target: string;
    role: GrantRole;
    archived_at: string | null;
  }>;
  let best: GrantRole | null = null;
  for (const r of rows) {
    if (nodeId === r.target || nodeId.startsWith(r.target + "/")) {
      if (!best || rank(r.role) > rank(best)) best = r.role;
    }
  }
  if (best === "write" && rows[0]?.archived_at) return "read";
  return best;
}

// "Does this user hold ANY grant here?" — the question that gates nest-shell
// visibility — is answered by `hasGrant` on resolveNestAccess (shared/access.ts),
// which folds it into the permission fetch rather than paying a query of its own.

/** The user's grants in this nest — used to filter the node list to what they
 *  can see when they have no nest-wide permission. */
export async function listUserGrants(
  nestId: string,
  userId: string,
): Promise<Array<{ target: string; role: GrantRole }>> {
  if (!userId) return [];
  return (await getDb().all(GRANT_ROWS_SQL, grantRowParams(nestId, userId))) as Array<{
    target: string;
    role: GrantRole;
  }>;
}

/** True if any of the user's grants covers this node id. */
export function grantCoversNode(
  grants: Array<{ target: string }>,
  nodeId: string,
): boolean {
  return grants.some(
    (g) => nodeId === g.target || nodeId.startsWith(g.target + "/"),
  );
}

/** Highest role among the already-loaded grants covering this node, or null.
 *  The in-memory twin of resolveNodeGrant, for lists that hold the whole set. */
export function grantRoleForNode(
  grants: Array<{ target: string; role: GrantRole }>,
  nodeId: string,
): GrantRole | null {
  let best: GrantRole | null = null;
  for (const g of grants) {
    if (nodeId === g.target || nodeId.startsWith(g.target + "/")) {
      if (!best || rank(g.role) > rank(best)) best = g.role;
    }
  }
  return best;
}

// ─── Management (owner/admin only — gated at the route) ──────────────────

export async function createGrant(params: {
  nestId: string;
  targetType: GrantTargetType;
  target: string;
  userId: string;
  role: GrantRole;
  grantedBy: string;
  /** The address the caller named, echoed in a billing confirm. */
  email?: string;
  /** Request origin for the email link; falls back to PUBLIC_BASE_URL. */
  baseUrl?: string;
  /** Set only by the chat membership routes (chat/containers.ts addPersonMember). */
  chatMembership?: boolean;
  /** false: no "shared with you" email (#general joins: the nest share told them). */
  notify?: boolean;
}): Promise<GrantRow> {
  const { nestId, targetType, target, userId, role, grantedBy } = params;
  await (await import("../nests/system-nest-guard.js")).assertNotSystemNest(nestId, "share");
  // A channel's own nest (PO-1555): no share grants into it.
  await (await import("../chat/chat-nests.js")).assertMembershipFollowsChannel(nestId);
  // A grant on a conversation or a private channel node IS its membership
  // (team chat C2), and through it the reader list of a channel's own nest
  // (PO-1555). Only the chat routes make one: a share from MCP context_grant
  // or an approved access request would let a nest admin who is not in the
  // channel add themselves (PO-1555 review R1).
  if (!params.chatMembership && targetType === "document") {
    const { isConversationId, isPrivateContainer } = await import("../chat/containers.js");
    const { isChannelId } = await import("../channels/channel-node.js");
    const t = target.trim();
    if (isConversationId(t) || (isChannelId(t) && (await isPrivateContainer(nestId, t)))) {
      throw new ConflictError(
        "This document is a chat conversation or a private channel: its members are managed through the chat routes (invite, join, leave), not as shares.",
      );
    }
  }
  if (!["document", "folder"].includes(targetType)) {
    throw new ValidationError("target_type must be document | folder");
  }
  if (!["read", "write"].includes(role)) {
    throw new ValidationError("role must be read | write");
  }
  if (!target.trim()) throw new ValidationError("target is required");
  // A folder target must name a subfolder, not the `nodes` root: every node id
  // is `nodes/…`, so a bare `nodes` prefix would match ALL of them and silently
  // share the whole nest. Require at least one segment past the root.
  if (targetType === "folder") {
    const t = target.trim().replace(/\/+$/, "");
    if (t === "nodes" || t === "") {
      throw new ValidationError("folder target must name a subfolder, not the nest root");
    }
  }
  const db = getDb();
  // Never shadow the nest owner (they already have everything) — but that's a
  // route-level concern; here we just upsert by (nest, type, target, user).
  const existing = (await db.get(
    "SELECT id, role FROM grants WHERE nest_id = ? AND target_type = ? AND target = ? AND user_id = ?",
    [nestId, targetType, target, userId],
  )) as { id: string; role: string } | undefined;
  // `from` is this grant's own level, never the person's seat elsewhere (PO-1637).
  // A channel with its own nest: membership also opens that nest, which bills
  // by itself under a public parent.
  const ownNest =
    targetType === "document"
      ? ((await db.get("SELECT nest_id FROM container_nests WHERE parent_nest_id = ? AND container_id = ?", [nestId, target])) as
          | { nest_id: string }
          | undefined)?.nest_id
      : undefined;
  const change = { userId, next: permissionClass(role), email: params.email, from: existing ? permissionClass(existing.role) : undefined };
  // A channel membership is bookkeeping for someone already in the nest: no
  // confirm to ask, but a private nest's plan still holds (PO-1868). The
  // channel's own nest under a public parent takes a new seat, so that one asks.
  const own = ownNest ? [{ ...change, nestId: ownNest }] : [];
  if (params.chatMembership) {
    if (own.length) await assertCanGrant(own);
    await billingConfirmed.run(true, () => assertCanGrant([{ ...change, nestId }]));
  } else await assertCanGrant([{ ...change, nestId }, ...own]);
  const now = new Date().toISOString();
  if (existing) {
    await db.run(
      "UPDATE grants SET role = ?, granted_by = ?, updated_at = ? WHERE id = ?",
      [role, grantedBy, now, existing.id],
    );
    return (await db.get("SELECT * FROM grants WHERE id = ?", [existing.id])) as GrantRow;
  }
  const id = uuid();
  await db.run(
    `INSERT INTO grants (id, nest_id, target_type, target, user_id, role, granted_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, nestId, targetType, target, userId, role, grantedBy, now, now],
  );
  if (params.notify !== false) await emailGrantee(params);
  return (await db.get("SELECT * FROM grants WHERE id = ?", [id])) as GrantRow;
}

/**
 * One inbox row per new share (`doc_shared`), which the email gate puts in
 * the grantee's next digest (prd-s4 §3.1: no direct person email). A role
 * change on an existing grant writes nothing, and a nest member gets nothing:
 * the nest share already told them. Best-effort, never throws.
 */
async function emailGrantee(p: {
  nestId: string;
  targetType: GrantTargetType;
  target: string;
  userId: string;
  role: GrantRole;
  grantedBy: string;
  baseUrl?: string;
}): Promise<void> {
  try {
    const db = getDb();
    const member = await db.get(
      `SELECT 1 FROM nests WHERE id = ? AND user_id = ?
       UNION SELECT 1 FROM nest_collaborators WHERE nest_id = ? AND user_id = ?`,
      [p.nestId, p.userId, p.nestId, p.userId],
    );
    if (member) return;
    const user = (await db.get("SELECT email FROM users WHERE id = ?", [p.userId])) as
      | { email?: string }
      | undefined;
    if (!user?.email) return;
    const isDoc = p.targetType === "document";
    const what = isDoc ? await titleForNode(p.nestId, p.target) : prettyFolderPath(p.target);
    await insertNotification(
      {
        nestId: p.nestId,
        userEmail: user.email,
        kind: "doc_shared",
        subjectId: p.target,
        message: `${p.grantedBy || "Someone"} shared "${what}" with you (${p.role}).`,
      },
      { from: p.grantedBy || null },
    );
  } catch (err) {
    // A lost notice must never fail the share, but it must be debuggable.
    console.error("[grants] share notice failed", p.nestId, p.target, err);
  }
}

export async function listGrants(nestId: string): Promise<GrantRow[]> {
  return (await getDb().all(
    "SELECT * FROM grants WHERE nest_id = ? ORDER BY target_type, target",
    [nestId],
  )) as GrantRow[];
}

export async function deleteGrant(nestId: string, id: string): Promise<boolean> {
  const db = getDb();
  const row = await db.get("SELECT id FROM grants WHERE id = ? AND nest_id = ?", [id, nestId]);
  if (!row) return false;
  await db.run("DELETE FROM grants WHERE id = ?", [id]);
  return true;
}
