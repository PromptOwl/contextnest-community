/**
 * A private channel's own nest (PO-1555, cold start 7).
 *
 * WHAT IT IS. A private channel can keep what its members save in a nest of
 * its own, so a decision made in #leads never lands where the rest of the
 * parent nest can read it. The nest is an ORDINARY nest (nests row, files,
 * versions, review); what makes it a channel nest is one row in
 * `container_nests` linking it to the channel node in the parent nest.
 *
 * WHO READS IT. The channel leads, in one direction. The nest's readers are
 * the channel's members, and nobody else, on every surface. The access rule
 * lives in the core resolver (shared/access.ts, `resolveChatNestAccess`) so
 * REST, MCP, keys, links, search and listings all answer the same:
 *
 *   permission = stored row (owner, or a nest_collaborators row this module
 *                keeps in step with the channel)
 *            AND live: a person added to the parent nest (isChatMember)
 *                      who holds the channel's member grant, on a channel
 *                      that still exists and is still private
 *   capped at:   write if they write in the parent nest, else read; read
 *                only while the channel (or the parent) is archived.
 *
 * Nothing else opens it: no server-admin override, no team, no steward, no
 * share grant, no visibility, no headless key, no hired agent. Every action
 * that would add someone some other way is refused with a line that says to
 * add them to the channel (`assertMembershipFollowsChannel`).
 *
 * WHY BOTH HALVES. The live half makes removal immediate (EX-2) and a race
 * safe (EX-4): a removed member fails it at once, whatever rows say. The
 * stored half makes an add wait for the sync, so a sync that fails halfway
 * leaves the smaller set (EX-9) and `sync_pending` set for an admin to see.
 *
 * THE RULE FOR AN EMPTY CHANNEL (EX-7, written before build). When the
 * channel has no member who can still reach the parent nest, or the channel
 * node is deleted, the nest is SEALED: nobody reads it, the owner included;
 * it stays private and keeps its owner row (it is not public and not
 * orphaned); a server admin sees its name and size and may delete it, as
 * with a sealed personal nest. It opens again, to exactly the channel's
 * members, if the channel gets members again. When the OWNER leaves the
 * channel and others remain, ownership passes to the member who joined
 * first; the old owner keeps nothing.
 *
 * WHAT A SERVER ADMIN SEES (D-N1, PROPOSED, built as proposed): the nest's
 * name and size (document count), when it was made, and whether a sync is
 * pending. Never titles, members or content. `GET /admin/chat-nests`.
 */
import { v4 as uuid } from "uuid";
import { getDb } from "../db/client.js";
import { config } from "../config.js";
import { ConflictError, ForbiddenError } from "../shared/errors.js";
import { isChatMember, permissionLevel, resolveNestAccess } from "../shared/access.js";

export interface ChatNestLink {
  nest_id: string;
  parent_nest_id: string;
  container_id: string;
  kind: "channel" | "dm";
  created_by: string;
  created_at: string;
  sync_pending: number;
  sync_error: string | null;
}

/** Tests only: make the next sync fail after its removals, before its adds (EX-9). */
export const chatNestTestHooks: { failSyncAfterRemovals?: boolean } = {};

export async function chatNestOf(nestId: string): Promise<ChatNestLink | null> {
  return ((await getDb().get("SELECT * FROM container_nests WHERE nest_id = ?", [nestId])) as ChatNestLink | undefined) ?? null;
}

export async function chatNestForContainer(parentNestId: string, containerId: string): Promise<ChatNestLink | null> {
  return (
    ((await getDb().get("SELECT * FROM container_nests WHERE parent_nest_id = ? AND container_id = ?", [parentNestId, containerId])) as
      | ChatNestLink
      | undefined) ?? null
  );
}

/** Container id → { id, name } of its own nest, for every linked container of a parent nest. */
export async function chatNestsOfParent(parentNestId: string): Promise<Map<string, { id: string; name: string }>> {
  const rows = (await getDb().all(
    "SELECT cn.container_id, n.id, n.name FROM container_nests cn JOIN nests n ON n.id = cn.nest_id WHERE cn.parent_nest_id = ?",
    [parentNestId],
  )) as Array<{ container_id: string; id: string; name: string }>;
  return new Map(rows.map((r) => [r.container_id, { id: r.id, name: r.name }]));
}

/** Where a channel's own nest belongs, as nest lists show it. */
export interface ChannelOf {
  nest_id: string;
  nest_name: string;
  /** The channel's name without "#"; null for a one-on-one conversation. */
  channel: string | null;
}

/**
 * Nest id → the channel (and parent nest) it belongs to, for the linked ones
 * among `nestIds`. Lists use it to show a channel's nest under its channel's
 * nest rather than as a nest of its own. Only call it with nests the caller
 * can already read: a reader of a channel nest is in the parent nest too.
 */
export async function channelOfNests(nestIds: string[]): Promise<Map<string, ChannelOf>> {
  if (nestIds.length === 0) return new Map();
  const rows = (await getDb()
    .all(
      `SELECT cn.nest_id, cn.parent_nest_id, cn.container_id, cn.kind, p.name AS parent_name
         FROM container_nests cn JOIN nests p ON p.id = cn.parent_nest_id
        WHERE cn.nest_id IN (${nestIds.map(() => "?").join(", ")})`,
      nestIds,
    )
    .catch(() => [])) as Array<{ nest_id: string; parent_nest_id: string; container_id: string; kind: string; parent_name: string }>;
  return new Map(
    rows.map((r) => [
      r.nest_id,
      {
        nest_id: r.parent_nest_id,
        nest_name: r.parent_name,
        channel: r.kind === "channel" ? (/^nodes\/channels\/(.+)$/.exec(r.container_id)?.[1] ?? null) : null,
      },
    ]),
  );
}

/**
 * A one-on-one's shared nest (PO-1556), for its Collaborators page (po-1774):
 * whether it was stopped, and the two people in the conversation. Its readers
 * are synced from the conversation, never listed as collaborators. Null for
 * any other nest.
 */
export async function oneOnOneOf(
  nestId: string,
): Promise<{ stopped: boolean; people: Array<{ email: string; name: string | null }> } | null> {
  const db = getDb();
  const link = (await db.get(
    `SELECT cn.parent_nest_id, cn.container_id, c.status
       FROM container_nests cn
       LEFT JOIN container_nest_consents c ON c.parent_nest_id = cn.parent_nest_id AND c.container_id = cn.container_id
      WHERE cn.nest_id = ? AND cn.kind = 'dm'`,
    [nestId],
  )) as { parent_nest_id: string; container_id: string; status: string | null } | undefined;
  if (!link) return null;
  const people = (await db.all(
    `SELECT u.email, u.name FROM grants g JOIN users u ON u.id = g.user_id
      WHERE g.nest_id = ? AND g.target_type = 'document' AND g.target = ?
      ORDER BY u.email`,
    [link.parent_nest_id, link.container_id],
  )) as Array<{ email: string; name: string | null }>;
  return { stopped: link.status === "stopped", people: people.map((p) => ({ email: p.email, name: p.name ?? null })) };
}

/** "#leads" for a channel container, "this conversation" for a dm. */
export function containerLabel(link: Pick<ChatNestLink, "container_id" | "kind">): string {
  if (link.kind === "dm") return "this conversation";
  const m = /^nodes\/channels\/(.+)$/.exec(link.container_id);
  return m ? `#${m[1]}` : "its channel";
}

/**
 * Refuse any change to who can reach a channel nest that does not go through
 * the channel (EX-5): adding or removing a collaborator, a share grant, a
 * steward, visibility, headless keys, a public page (a team share is refused as for any private nest). One line says why.
 */
export async function assertMembershipFollowsChannel(nestId: string): Promise<void> {
  // No catch: a failed lookup must refuse, not let the add through.
  const link = await chatNestOf(nestId);
  if (!link) return;
  const where = containerLabel(link);
  throw new ForbiddenError(
    link.kind === "dm"
      ? `This nest belongs to a one-on-one conversation. Only its two people can read it, and that cannot change here.`
      : `This nest belongs to the private channel ${where}. Its readers are the channel's members: add the person to the channel ${where} instead.`,
  );
}

/** Drop the channel nests this user cannot read right now (defence in depth for listings). */
export async function dropUnreadableChatNests<T extends { id: string }>(userId: string, nests: T[]): Promise<T[]> {
  if (nests.length === 0) return nests;
  const ids = nests.map((n) => n.id);
  const linked = new Set(
    (
      (await getDb()
        .all(`SELECT nest_id FROM container_nests WHERE nest_id IN (${ids.map(() => "?").join(", ")})`, ids)
        .catch(() => [])) as Array<{ nest_id: string }>
    ).map((r) => r.nest_id),
  );
  if (linked.size === 0) return nests;
  const keep = await Promise.all(
    nests.map(async (n) => !linked.has(n.id) || (await resolveNestAccess(n.id, userId)).permission !== "none"),
  );
  return nests.filter((_, i) => keep[i]);
}

/** The channel's effective members: a member grant on the node AND a person added to the parent nest. */
async function effectiveMembers(link: ChatNestLink): Promise<Array<{ userId: string; role: "read" | "write"; since: string }>> {
  const rows = (await getDb().all(
    `SELECT g.user_id, g.created_at FROM grants g
      WHERE g.nest_id = ? AND g.target_type = 'document' AND g.target = ?
      ORDER BY g.created_at ASC, g.user_id ASC`,
    [link.parent_nest_id, link.container_id],
  )) as Array<{ user_id: string; created_at: string }>;
  const out: Array<{ userId: string; role: "read" | "write"; since: string }> = [];
  for (const r of rows) {
    const access = await resolveNestAccess(link.parent_nest_id, r.user_id);
    if (!isChatMember(access)) continue;
    out.push({ userId: r.user_id, role: permissionLevel(access.permission) >= permissionLevel("write") ? "write" : "read", since: r.created_at });
  }
  return out;
}

/**
 * Bring the nest's stored members in line with the channel. Removals first,
 * then the owner, then adds and role changes — so a failure part-way leaves
 * the smaller set. Never throws: the channel action that triggered it has
 * already happened; a failure leaves `sync_pending` set, the error recorded,
 * and the next sync (any membership change, or a member opening the
 * channel) finishes it.
 */
export async function syncChatNest(link: ChatNestLink): Promise<boolean> {
  const db = getDb();
  try {
    await db.run("UPDATE container_nests SET sync_pending = 1, sync_error = NULL WHERE nest_id = ?", [link.nest_id]);
    const desired = await effectiveMembers(link);
    const want = new Map(desired.map((d) => [d.userId, d]));
    const nest = (await db.get("SELECT user_id, slug FROM nests WHERE id = ?", [link.nest_id])) as { user_id: string; slug: string } | undefined;
    if (!nest) return true;
    const rows = (await db.all("SELECT id, user_id, permission FROM nest_collaborators WHERE nest_id = ?", [link.nest_id])) as Array<{
      id: string;
      user_id: string;
      permission: string;
    }>;

    // 1. Removals: anyone stored who is not a channel member.
    for (const r of rows) {
      if (!want.has(r.user_id) || r.user_id === nest.user_id) {
        await db.run("DELETE FROM nest_collaborators WHERE id = ?", [r.id]);
      }
    }
    if (chatNestTestHooks.failSyncAfterRemovals) throw new Error("injected sync failure after removals");

    // 2. The owner left and others remain: the first member to join who may own
    //    one more nest owns it. None may: the old owner keeps the row, which opens nothing.
    let owner = nest.user_id;
    const next = want.has(owner) ? undefined : await firstWhoMayOwn(desired);
    if (next) {
      const taken = await db.get("SELECT 1 AS x FROM nests WHERE user_id = ? AND slug = ? AND id <> ?", [next, nest.slug, link.nest_id]);
      const slug = taken ? `${nest.slug}-${link.nest_id.slice(0, 8)}` : nest.slug;
      await db.transaction(async (tx) => {
        await tx.run("UPDATE nests SET user_id = ?, slug = ? WHERE id = ?", [next, slug, link.nest_id]);
        await tx.run("DELETE FROM nest_collaborators WHERE nest_id = ? AND user_id = ?", [link.nest_id, next]);
      });
      owner = next;
    }

    // 3. Adds and role changes.
    const stored = new Map(
      ((await db.all("SELECT id, user_id, permission FROM nest_collaborators WHERE nest_id = ?", [link.nest_id])) as Array<{
        id: string;
        user_id: string;
        permission: string;
      }>).map((r) => [r.user_id, r]),
    );
    for (const d of desired) {
      if (d.userId === owner) continue;
      const have = stored.get(d.userId);
      if (!have) {
        await db.run(
          `INSERT INTO nest_collaborators (id, nest_id, user_id, permission, granted_by)
           SELECT ?, ?, ?, ?, ?
            WHERE NOT EXISTS (SELECT 1 FROM nest_collaborators WHERE nest_id = ? AND user_id = ?)`,
          [uuid(), link.nest_id, d.userId, d.role, owner, link.nest_id, d.userId],
        );
      } else if (have.permission !== d.role) {
        await db.run("UPDATE nest_collaborators SET permission = ? WHERE id = ?", [d.role, have.id]);
      }
    }
    await db.run("UPDATE container_nests SET sync_pending = 0, sync_error = NULL, synced_at = ? WHERE nest_id = ?", [new Date().toISOString(), link.nest_id]);
    return true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error("[chat-nests] sync failed", link.nest_id, msg);
    await db.run("UPDATE container_nests SET sync_pending = 1, sync_error = ? WHERE nest_id = ?", [msg.slice(0, 500), link.nest_id]).catch(() => {});
    return false;
  }
}

async function firstWhoMayOwn(desired: Array<{ userId: string }>): Promise<string | undefined> {
  const { assertCanCreateNest } = await import("../nests/service.js");
  for (const d of desired) {
    if (config.AUTH_MODE === "open") return d.userId;
    if (await assertCanCreateNest(d.userId).then(() => true, () => false)) return d.userId;
  }
  return undefined;
}

/** Sync the nest of one container, if it has one. */
export async function syncContainerNest(parentNestId: string, containerId: string): Promise<void> {
  const link = await chatNestForContainer(parentNestId, containerId);
  if (link) await syncChatNest(link);
}

/** Sync every channel nest under a parent (its people changed: a collaborator removed, a role changed). */
export async function syncChatNestsOfParent(parentNestId: string): Promise<void> {
  const rows = (await getDb().all("SELECT * FROM container_nests WHERE parent_nest_id = ?", [parentNestId]).catch(() => [])) as ChatNestLink[];
  for (const link of rows) await syncChatNest(link);
}

/**
 * Make the nest for a new private channel. The checks that can refuse run
 * BEFORE the channel exists (EX-11): `assertCanCreateNest` here is called by
 * createChannel before it writes the channel node.
 */
export async function createChannelNest(
  parentNestId: string,
  containerId: string,
  channelName: string,
  creator: { userId: string },
): Promise<{ id: string; name: string }> {
  const { createNest, uniqueNestName, deleteNest } = await import("../nests/service.js");
  const name = await uniqueNestName(creator.userId, channelName);
  const nest = await createNest(creator.userId, name, `The private nest of the ${channelName} channel. Its readers are the channel's members.`, { general: false });
  try {
    await getDb().run(
      `INSERT INTO container_nests (nest_id, parent_nest_id, container_id, kind, created_by, created_at, sync_pending)
       VALUES (?, ?, ?, 'channel', ?, ?, 0)`,
      [nest.id, parentNestId, containerId, creator.userId, new Date().toISOString()],
    );
  } catch (err) {
    await deleteNest(nest.id).catch(() => {});
    throw err;
  }
  return { id: nest.id, name: nest.name };
}

/** Refusals for a channel that would get its own nest, before anything is written. */
export async function assertMayCreateChannelNest(parentNestId: string, userId: string): Promise<void> {
  if (await chatNestOf(parentNestId)) {
    throw new ConflictError("This nest already belongs to a private channel. Its channels cannot have nests of their own.");
  }
  if (config.AUTH_MODE === "open") return;
  const { assertCanCreateNest } = await import("../nests/service.js");
  try {
    await assertCanCreateNest(userId);
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    throw new ForbiddenError(`This channel needs a nest of its own, and you cannot make one: ${why} The channel was not made.`);
  }
}

/** What a person is told before they join a channel that keeps a nest (EX-3). */
export function nestNotice(channelName: string, nestName: string): string {
  return (
    `#${channelName} keeps its own nest, "${nestName}". When you are added, you can read everything saved there, ` +
    `including what was saved before you joined. You lose it when you leave the channel.`
  );
}

/** The inbox line the new member gets (EX-3). */
export function joinedNotice(channelName: string, nestName: string): string {
  return `You were added to #${channelName}. It keeps its own nest, "${nestName}": you can read everything saved there before you joined.`;
}

/** D-N1 (PROPOSED: name and size): what a server admin sees of every channel nest. */
export async function adminChatNests(): Promise<
  Array<{ nest_id: string; name: string; documents: number; created_at: string; sync_pending: boolean }>
> {
  const rows = (await getDb().all(
    `SELECT cn.nest_id, n.name, n.created_at, cn.sync_pending,
            (SELECT COUNT(*) FROM node_index ni WHERE ni.nest_id = cn.nest_id) AS documents
       FROM container_nests cn JOIN nests n ON n.id = cn.nest_id
      WHERE cn.kind = 'channel'
      ORDER BY n.created_at`,
  )) as Array<{ nest_id: string; name: string; created_at: string; sync_pending: number | string; documents: number | string }>;
  return rows.map((r) => ({
    nest_id: r.nest_id,
    name: r.name,
    documents: Number(r.documents),
    created_at: r.created_at,
    sync_pending: Number(r.sync_pending) === 1,
  }));
}

/**
 * Saving from a thread of a channel that keeps its own nest: anything but
 * that nest is refused (EX-12). Promote routes there itself; every other path
 * that writes from a thread into the parent nest (remember, correct, an
 * agent's proposal) is stopped by this.
 */
export async function assertNotSavedOutsideChannelNest(targetNestId: string, hostNodeId: string, parentNestId = targetNestId): Promise<void> {
  const link = await chatNestForContainer(parentNestId, hostNodeId).catch(() => null);
  if (!link || link.nest_id === targetNestId) return;
  const nest = (await getDb().get("SELECT name FROM nests WHERE id = ?", [link.nest_id])) as { name: string } | undefined;
  throw new ConflictError(
    `${containerLabel(link)} keeps its own nest${nest ? `, "${nest.name}"` : ""}. What is saved from it goes there only: use Promote in the thread.`,
  );
}
