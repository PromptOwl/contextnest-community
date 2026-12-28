/**
 * Access Guard — gates node reads with canUserAccess when the nest has
 * stewardship enabled. No-op otherwise, so existing ungoverned nests are
 * unaffected.
 */

import { hiddenSurfaceDrafts, seesSurfaceDrafts, isHidden, anyHidden, approvedOnlyForSurfaceEdit, surfaceEditsHiddenFor, HIDE_ALL, type HiddenSet } from "../surfaces/draft-visibility.js";

/**
 * A Forget rule's own agent document (Memory, src/memory/service.ts): its
 * scope, prompt and config are the rule, which only the nest's editors and
 * up may see (EX-1.16). A reader, a public reader or a non-member is not
 * served it, listed it or found it, the same way a pending Surfaces draft is
 * hidden (the same "write or above" check).
 */
const MEMORY_RULE_DOC = /^nodes\/agents\/memory\//;
export const isMemoryRuleDoc = (nodeId: string) => MEMORY_RULE_DOC.test(nodeId);

/**
 * A service request's document (src/email-nest/service-desk.ts) holds a
 * customer's email, name and the team's notes: only people added to the nest
 * read it — never a visibility-only reader or a server admin who wasn't added,
 * even after the desk is turned off and the nest opened. Matched on the last
 * segment, which a move keeps, with its comments node; the table decides.
 */
const SERVICE_REQUEST_DOC = /\/sr-\d+(--annotations)?$/;
const requestDocOf = (id: string) => id.replace(/--annotations$/, "");
export async function serviceRequestDocs(nestId: string, ids: string[]): Promise<Set<string>> {
  const candidates = ids.filter((id) => SERVICE_REQUEST_DOC.test(id));
  if (!candidates.length) return new Set();
  const rows = (await getDb().all(
    `SELECT node_id FROM service_requests WHERE nest_id = ? AND node_id IN (${candidates.map(() => "?").join(", ")})`,
    [nestId, ...candidates.map(requestDocOf)],
  )) as Array<{ node_id: string }>;
  const requests = new Set(rows.map((r) => r.node_id));
  return new Set(candidates.filter((id) => requests.has(requestDocOf(id))));
}
/** A person added to the nest (owner, collaborator, steward, team) — not a visibility-only reader or an unadded server admin. */
export const isNestMember = async (nestId: string, userId: string) => isChatMember(await resolveNestAccess(nestId, userId));
import { getDb } from "../db/client.js";
import { isStewardshipEnabled } from "../nests/service.js";
import {
  canUserAccess,
  canUserApprove,
  getPendingReviewRequester,
  resolveStewardsForNode,
  resolveNestWideRoles,
  stewardCoverageForUser,
} from "./stewardship-service.js";
import { isPublicReader, resolveNestPermission } from "../shared/access.js";
import { getApprovedVersion, getApprovedVersions, getVersion, unpublishedNodeIds } from "./version-service.js";
import {
  resolveNodeGrant,
  listUserGrants,
  grantCoversNode,
  grantRoleForNode,
} from "./grants-service.js";
import { isChannelDoc, isChannelId, isChannelNode } from "../channels/channel-node.js";
import { ownsWorkingDraft, ownWorkingDraftIds } from "./org-contribution.js";
// Team chat harness C2 (PO-1197): conversations and private channels have a
// member list that decides reads; everything else keeps its usual rule.
import { containerReadVerdict, hiddenContainersFor, isConversationId } from "../chat/containers.js";
import { isChatMember, resolveNestAccess } from "../shared/access.js";
import { isHeadlessIdentity } from "../auth/headless.js";

/**
 * Resolve the caller's email from the auth context.
 * Falls back to "admin@localhost" in open mode (anonymous).
 */
export async function resolveCallerEmail(userId: string | undefined): Promise<string> {
  if (!userId) return "admin@localhost";
  const db = getDb();
  const row = await db.get(
    "SELECT email FROM users WHERE id = ?",
    [userId],
  ) as { email: string } | undefined;
  return row?.email || "admin@localhost";
}

/**
 * `canReadNode` for a caller known only by id: resolves the email so route
 * handlers don't each repeat the lookup. Use this at the route layer.
 */
export async function callerCanReadNode(
  nestId: string,
  nodeId: string,
  userId: string,
): Promise<boolean> {
  return canReadNode(nestId, nodeId, userId, await resolveCallerEmail(userId));
}

/**
 * True when the caller can read this node.
 *
 * Resolution order:
 *   1. Public reader (visibility=public, no owner/collab grant) — only
 *      nodes that have an approved version. Drafts/pending stay private.
 *   2. Stewardship disabled — open read.
 *   3. Stewardship enabled — gate via canUserAccess, OR a share grant covering
 *      this node. A doc/folder grant confers read regardless of governance
 *      mode; without this the grants-blind steward check 403s a valid grantee
 *      on a governed nest (the middleware already let them in).
 */
export async function canReadNode(
  nestId: string,
  nodeId: string,
  userId: string,
  userEmail: string,
): Promise<boolean> {
  // A pending Surfaces draft (a new document proposed from chat) is unseen
  // until approved, except by the nest's editors and admins (AC-JDG-13).
  if (isHidden(await hiddenSurfaceDrafts(nestId), nodeId) && !(await seesSurfaceDrafts(nestId, userId))) return false;
  if (isMemoryRuleDoc(nodeId) && !(await seesSurfaceDrafts(nestId, userId))) return false;
  if ((await serviceRequestDocs(nestId, [nodeId])).size && !(await isNestMember(nestId, userId))) return false;
  // A conversation or a private channel (C2): the node's own shares decide
  // (its grants rows are its member list) — and the reader must still be a
  // person added to the nest, so a share outliving their access opens
  // nothing. A conversation's node is then readable on the share alone.
  const chat = await containerReadVerdict(nestId, nodeId, userId);
  if (chat === false) return false;
  if (chat === true) {
    const access = await resolveNestAccess(nestId, userId);
    if (!isChatMember(access)) return false;
    if (isConversationId(nodeId)) return true;
  }
  // Any chat container (a public channel too): a server admin who was never
  // added to the nest reads none of it (Misha 2026-11-28). Their document
  // access elsewhere in the nest is unchanged.
  if ((isChannelId(nodeId) || isConversationId(nodeId)) && (await resolveNestAccess(nestId, userId)).serverAdmin) return false;
  return canReadNodeBase(nestId, nodeId, userId, userEmail);
}

/**
 * Whether a review decision (approve, send back, withdraw) on this document
 * may be answered to this caller at all: they can read it, or they are party
 * to its open review: the person who submitted it, or someone who may decide
 * it. The second half is for a pending Surfaces draft, which a read-only
 * reviewer decides without the document being readable to them. Anyone else
 * gets the answer a missing document gets (PO-1722).
 */
export async function canSeeToDecide(
  nestId: string,
  nodeId: string,
  userId: string,
  userEmail: string,
): Promise<boolean> {
  if (await canReadNode(nestId, nodeId, userId, userEmail)) return true;
  // A DM or channel is never decided by someone outside it, admin or not:
  // the decider exception below is for Surfaces drafts only (red team R2-F1).
  if (isChannelId(nodeId) || isConversationId(nodeId)) return false;
  const requestedBy = await getPendingReviewRequester(nestId, nodeId);
  if (!requestedBy) return false;
  if (requestedBy.toLowerCase() === userEmail.toLowerCase()) return true;
  return (await canUserApprove(nestId, nodeId, userEmail, { requestedBy, ignoreAdminFolders: true })).allowed;
}

async function canReadNodeBase(
  nestId: string,
  nodeId: string,
  userId: string,
  userEmail: string,
): Promise<boolean> {
  if (await isPublicReader(nestId, userId)) {
    // Channels are members-only (PO-1190, AC-AX-10): someone who reaches the
    // nest only because it is public (or org-visible) never reads a channel
    // node, its purpose or its threads, approved or not.
    if (await isChannelNode(nestId, nodeId)) return false;
    return (
      (await getApprovedVersion(nestId, nodeId)) !== null ||
      (await seesOwnDraft(nestId, nodeId, userId, userEmail))
    );
  }
  // po-1568: a view-only member never opens a document that is only a draft.
  if ((await withheldDraft(nestId, nodeId, userId)) && (await getApprovedVersion(nestId, nodeId)) === null) return false;
  if (!(await isStewardshipEnabled(nestId))) return true;
  if ((await canUserAccess(nestId, nodeId, userEmail)).allowed) return true;
  return (await resolveNodeGrant(nestId, userId, nodeId)) !== null;
}

/**
 * A visibility-only reader (org/public nest, no collaborator row) normally sees
 * approved content only. Two exceptions, both for ONE document: they hold a
 * `write` share grant on it (they can edit it, so they must see the draft they
 * edit), or its working copy is their own unreviewed draft (an org
 * contributor's proposal). Neither widens what they see elsewhere in the nest.
 */
export async function seesOwnDraft(
  nestId: string,
  nodeId: string,
  userId: string,
  userEmail: string,
): Promise<boolean> {
  if ((await resolveNodeGrant(nestId, userId, nodeId)) === "write") return true;
  return !!userEmail && (await ownsWorkingDraft(nestId, nodeId, userEmail));
}

/** po-1568: an editor or reviewer steward row covers this one node. */
async function editStewardOf(nestId: string, nodeId: string, userEmail: string): Promise<boolean> {
  if (!userEmail) return false;
  const me = userEmail.toLowerCase();
  return (await resolveStewardsForNode(nestId, nodeId)).some(
    (r) => r.steward.userEmail.toLowerCase() === me && (r.steward.role === "editor" || r.steward.role === "reviewer"),
  );
}

/** po-1568: the one rule for "this view-only member sees this draft": a write
 *  grant, their own draft (seesOwnDraft), or an editor/reviewer steward row. */
async function seesDraftOf(nestId: string, nodeId: string, userId: string, userEmail: string): Promise<boolean> {
  return (await seesOwnDraft(nestId, nodeId, userId, userEmail)) || (await editStewardOf(nestId, nodeId, userEmail));
}

/**
 * po-1568: a view-only member (read at most) is served the approved version of
 * a node whose working copy is an unpublished draft — unless they edit it (a
 * write grant, an editor/reviewer steward row), it is their own draft, or it is
 * a chat container (a channel or DM starts as a draft and its members read it).
 */
export async function withheldDraft(nestId: string, nodeId: string, userId: string): Promise<boolean> {
  const access = await resolveNestAccess(nestId, userId);
  if (!access.viewOnly || isChannelId(nodeId) || isConversationId(nodeId)) return false;
  // Only governance has approval: an ungoverned nest keeps full read, leftover draft rows included.
  if (!(await isStewardshipEnabled(nestId))) return false;
  if ((await unpublishedNodeIds(nestId, nodeId)).length === 0) return false;
  const email = access.callerEmail ?? "";
  return !(await seesDraftOf(nestId, nodeId, userId, email));
}

/** List form of `withheldDraft`: one nest-wide query, plus two for the exceptions. */
export async function withheldDrafts(nestId: string, userId: string): Promise<Set<string>> {
  const access = await resolveNestAccess(nestId, userId);
  if (!access.viewOnly || !(await isStewardshipEnabled(nestId))) return new Set();
  const ids = (await unpublishedNodeIds(nestId)).filter((id) => !isChannelId(id) && !isConversationId(id));
  if (ids.length === 0) return new Set();
  const email = access.callerEmail ?? "";
  const own = await ownDraftIds(nestId, userId, email, ids.map((id) => ({ id })));
  const edits = email ? await stewardCoverageForUser(nestId, email, { roles: ["editor", "reviewer"] }) : null;
  if (edits?.nestWide) return new Set();
  return new Set(ids.filter((id) => !own.has(id) && !edits?.nodeIds.has(id)));
}

/** Serve this caller the approved body of this node: a pending Surfaces edit
 *  below write, or a draft withheld from a view-only member. */
export async function approvedOnlyFor(nestId: string, nodeId: string, userId: string): Promise<boolean> {
  return (await approvedOnlyForSurfaceEdit(nestId, nodeId, userId)) || (await withheldDraft(nestId, nodeId, userId));
}

/** Set form of `approvedOnlyFor`. A fail-closed Surfaces read (HIDE_ALL) stays as it is. */
export async function approvedOnlyIdsFor(nestId: string, userId: string): Promise<HiddenSet> {
  const surface = await surfaceEditsHiddenFor(nestId, userId);
  if (surface[HIDE_ALL]) return surface;
  const withheld = await withheldDrafts(nestId, userId);
  if (withheld.size === 0) return surface;
  return new Set([...surface, ...withheld]) as HiddenSet;
}

/** Version statuses that went through review (or never needed it): the only
 *  history rows a visibility-only reader may see. Same set the views route
 *  and the stream use. */
const SEALED_VERSION_STATUSES = new Set(["published", "approved"]);

/**
 * What one caller may see of one document's version history (PO-1465). The
 * node gate (`canReadNode`) answers "may they open this document at all"; this
 * answers "which of its versions, and may they see who wrote or reviewed them".
 *
 * - A visibility-only reader (public or org) sees sealed versions up to the
 *   approved one, plus the live working version when it is their own draft
 *   (`seesOwnDraft`). Never an unreviewed, pending or sent-back version.
 * - Everyone else follows the existing stewardship rules: every version.
 * - Editor and reviewer identities are hidden from visibility-only readers,
 *   headless keys and read-only keys (the #569 clamp: a read-only key reads,
 *   whatever its owner may do).
 */
export interface VersionHistoryScope {
  approvedOnly: boolean;
  approvedVersion: number | null;
  ownDraftVersion: number | null;
  identities: boolean;
}

export async function versionHistoryScope(
  nestId: string,
  nodeId: string,
  userId: string,
  userEmail: string,
  /** `liveVersion` is the live working copy's version, or a function that
   *  reads it — called only for a visibility-only reader, so a member's
   *  request does not pay for the document read. */
  opts: { readOnlyKey?: boolean; liveVersion?: number | null | (() => Promise<number | null>) } = {},
): Promise<VersionHistoryScope> {
  const access = await resolveNestAccess(nestId, userId);
  const publicReader = access.isPublicReader;
  const identities = !publicReader && !opts.readOnlyKey && !(await isHeadlessIdentity(userId));
  // po-1568: a view-only member sees the history a public reader sees (names
  // kept), unless they see this document's draft (the same rule as the body).
  const viewer =
    !!access.viewOnly &&
    (await isStewardshipEnabled(nestId)) &&
    !(await seesDraftOf(nestId, nodeId, userId, access.callerEmail ?? userEmail));
  if (!publicReader && !viewer) return { approvedOnly: false, approvedVersion: null, ownDraftVersion: null, identities };
  const approvedVersion = await getApprovedVersion(nestId, nodeId);
  const liveVersion = typeof opts.liveVersion === "function" ? await opts.liveVersion() : opts.liveVersion;
  const ownDraftVersion =
    liveVersion != null && (await seesOwnDraft(nestId, nodeId, userId, userEmail)) ? liveVersion : null;
  return { approvedOnly: true, approvedVersion, ownDraftVersion, identities };
}

/** The live working copy's version, or null when there is no live file. */
export async function liveVersionOf(
  storage: { readDocument(id: string): Promise<{ frontmatter: { version?: number } }> },
  nodeId: string,
): Promise<number | null> {
  try {
    return (await storage.readDocument(nodeId)).frontmatter.version ?? 1;
  } catch {
    return null;
  }
}

/**
 * May this caller read version `version` of the node by number? For the
 * routes that serve one version's body (`/versions/:n`, `/hosted?v=N`). A
 * member may ask for any version; a visibility-only reader only for one the
 * version list shows them.
 */
export async function canReadVersionNumber(
  nestId: string,
  nodeId: string,
  userId: string,
  userEmail: string,
  version: number,
  storage: Parameters<typeof liveVersionOf>[0],
): Promise<boolean> {
  const scope = await versionHistoryScope(nestId, nodeId, userId, userEmail, {
    liveVersion: () => liveVersionOf(storage, nodeId),
  });
  if (!scope.approvedOnly) return true;
  const row = await getVersion(nestId, nodeId, version);
  return row ? versionVisible(scope, row) : version === scope.ownDraftVersion;
}

/** May a caller with `scope` see this version row? */
export function versionVisible(
  scope: VersionHistoryScope,
  v: { version: number; status?: string | null },
): boolean {
  if (!scope.approvedOnly) return true;
  if (scope.ownDraftVersion != null && v.version === scope.ownDraftVersion) return true;
  return (
    scope.approvedVersion != null &&
    v.version <= scope.approvedVersion &&
    SEALED_VERSION_STATUSES.has(String(v.status ?? ""))
  );
}

/**
 * List form of `seesOwnDraft`: of `nodes`, the ids a visibility-only reader
 * sees as the live draft rather than the approved snapshot. Two queries for the
 * whole list, not one per node. Surfaces drafts stay hidden as in `canReadNode`.
 */
export async function ownDraftIds(
  nestId: string,
  userId: string,
  userEmail: string,
  nodes: Array<{ id: string }>,
): Promise<Set<string>> {
  const grants = (await listUserGrants(nestId, userId)).filter((g) => g.role === "write");
  const owned = userEmail ? await ownWorkingDraftIds(nestId, userEmail) : new Set<string>();
  const hidden = await hiddenSurfaceDrafts(nestId);
  const hideSurface = anyHidden(hidden) && !(await seesSurfaceDrafts(nestId, userId));
  return new Set(
    nodes
      .filter(
        (n) =>
          (owned.has(n.id) || grantRoleForNode(grants, n.id) === "write") &&
          !(hideSurface && isHidden(hidden, n.id)),
      )
      .map((n) => n.id),
  );
}

/**
 * May this caller ask for something to be deleted?
 *
 * Deletion — even only asking for one — is an editor's act. A viewer of any
 * kind (a `read` collaborator, a viewer steward, someone holding a read share
 * grant) has no business proposing that content disappear, so the action is
 * withheld from them entirely rather than offered and then refused.
 *
 * "Editor" is not one field: nest-wide `write`, an editor steward row covering
 * the target, or a `write` share grant on it all qualify — the same three
 * paths that let someone change the document in the first place.
 *
 * `nodeId` is the document for a per-node flag, or `""` for a folder/nest
 * flag — which requires a NEST-scope editor, not one scoped to some unrelated
 * document. Pass `permission` when the caller already resolved it (the REST
 * middleware promotes open-mode callers, which this would otherwise miss).
 *
 * Lives here, not in a route, so the REST and MCP paths share one rule — two
 * copies would drift, and the looser copy becomes the way in.
 */
export async function canRequestDeletion(params: {
  nestId: string;
  userId: string;
  userEmail: string;
  nodeId: string;
  permission?: string | null;
}): Promise<boolean> {
  const { nestId, userId, userEmail, nodeId } = params;
  const permission =
    params.permission ?? (await resolveNestPermission(nestId, userId));
  if (permission === "owner" || permission === "admin" || permission === "write") {
    return true;
  }
  const resolved = await resolveStewardsForNode(nestId, nodeId);
  const isEditorSteward = resolved.some(
    (r) =>
      r.steward.userEmail.toLowerCase() === userEmail.toLowerCase() &&
      r.steward.role === "editor" &&
      (nodeId !== "" || r.steward.scope === "nest"),
  );
  if (isEditorSteward) return true;
  if (nodeId === "") return false;
  return (await resolveNodeGrant(nestId, userId, nodeId)) === "write";
}

/** The folders chat containers live in (`nodes/conversations/<uuid>`,
 *  `nodes/channels/<name>`). */
const CHAT_FOLDERS = ["conversations", "channels"] as const;

/**
 * True for a chat container folder or anything under it. Such a folder is
 * named to a caller only by a chat they can read in it, never as an empty
 * folder: an empty "conversations" folder tells a member who is in no DM that
 * a DM exists (PO-1636, recording 04). Whole-nest folder trees (/folders,
 * /census) drop these from the directory walk.
 */
export function isChatFolder(path: string): boolean {
  return CHAT_FOLDERS.some((f) => path === f || path.startsWith(`${f}/`));
}

/** What a caller who reads every document in the nest still may not read. */
export interface WholeNestRead {
  /** Chat containers (conversations, private channels; every channel for a
   *  server admin never added to the nest) this caller is not in. Reading
   *  every document is not reading every chat: a whole-nest view drops these,
   *  from its rows and from its counts. Empty in a nest with no chat. */
  hiddenChat: Set<string>;
  /** The chat containers this caller is in: what may name a chat folder. */
  readableChat: Set<string>;
}

/** Every node id under a chat folder, from the index: one small indexed query. */
export async function chatContainerIds(nestId: string): Promise<string[]> {
  const rows = (await getDb().all(
    `SELECT node_id AS id FROM node_index
      WHERE nest_id = ? AND (${CHAT_FOLDERS.map(() => "node_id LIKE ?").join(" OR ")})`,
    [nestId, ...CHAT_FOLDERS.map((f) => `nodes/${f}/%`)],
  )) as Array<{ id: string }>;
  return rows.map((r) => r.id);
}

/**
 * Non-null when the caller can read every DOCUMENT in the nest — the cases
 * where `filterAccessible` keeps every document — answered without listing
 * the nest. null means "possibly narrowed", not "narrowed": callers fall back
 * to `filterAccessible` for the exact set. Lets whole-nest views (folder tree,
 * comment counts, the stream, the bundle export) stay cheap for members.
 *
 * The answer carries `hiddenChat`, the one thing `filterAccessible` still
 * drops for such a caller, so a view that skips the filter cannot skip the
 * chat member rule with it (PO-1636: comment counts, the bundle export and
 * folder counts did). Keep in step with `filterAccessible` below.
 */
export async function wholeNestRead(
  nestId: string,
  userId: string,
  userEmail: string,
): Promise<WholeNestRead | null> {
  if (!(await readsEveryDocument(nestId, userId, userEmail))) return null;
  // Service requests are for people added to the nest: anyone else is narrowed.
  const hasRequests = await getDb().get("SELECT 1 AS x FROM service_requests WHERE nest_id = ? LIMIT 1", [nestId]);
  if (hasRequests && !(await isNestMember(nestId, userId))) return null;
  // Only the chat containers are run past the guard, and nothing more in a
  // nest that has no chat.
  const chat = (await chatContainerIds(nestId)).map((id) => ({ id }));
  if (chat.length === 0) return { hiddenChat: new Set(), readableChat: new Set() };
  const readable = new Set((await filterAccessible(nestId, userId, userEmail, chat)).map((n) => n.id));
  return { hiddenChat: new Set(chat.map((n) => n.id).filter((id) => !readable.has(id))), readableChat: readable };
}

/** Not exported: on its own this is the shortcut that skipped the chat member
 *  rule. Ask `wholeNestRead`. */
async function readsEveryDocument(nestId: string, userId: string, userEmail: string): Promise<boolean> {
  if (await isPublicReader(nestId, userId)) return false;
  // po-1568: a view-only member with withheld drafts is narrowed by filterAccessible.
  if ((await withheldDrafts(nestId, userId)).size > 0) return false;
  if (!(await isStewardshipEnabled(nestId))) {
    if ((await listUserGrants(nestId, userId)).length === 0) return true;
    return (await resolveNestPermission(nestId, userId)) !== "none";
  }
  if ((await resolveNestWideRoles(nestId, userEmail)).length > 0) return true;
  return (await stewardCoverageForUser(nestId, userEmail)).nestWide;
}

/**
 * Filter a list of node-like objects (with .id) down to those the caller
 * can read. Mirrors `canReadNode` resolution: public readers see approved
 * nodes only; collaborators bypass the gate when stewardship is off; with
 * stewardship on, each node is gated via canUserAccess OR a share grant
 * covering it — so a doc/folder grantee's nodes survive the steward gate on a
 * governed nest (grants are read access independent of governance mode).
 */
export async function filterAccessible<T extends { id: string }>(
  nestId: string,
  userId: string,
  userEmail: string,
  nodes: T[],
  /** Approved versions already read by the caller, to avoid a second scan. */
  approvedVersions?: Map<string, number>,
): Promise<T[]> {
  const hidden = await hiddenSurfaceDrafts(nestId);
  const surfaceVisible =
    anyHidden(hidden) && nodes.some((n) => isHidden(hidden, n.id)) && !(await seesSurfaceDrafts(nestId, userId))
      ? nodes.filter((n) => !isHidden(hidden, n.id))
      : nodes;
  const memoryVisible =
    surfaceVisible.some((n) => isMemoryRuleDoc(n.id)) && !(await seesSurfaceDrafts(nestId, userId))
      ? surfaceVisible.filter((n) => !isMemoryRuleDoc(n.id))
      : surfaceVisible;
  const requests = await serviceRequestDocs(nestId, memoryVisible.map((n) => n.id));
  const visible = requests.size && !(await isNestMember(nestId, userId)) ? memoryVisible.filter((n) => !requests.has(n.id)) : memoryVisible;
  // Private channels and conversations this caller is not a member of are
  // not listed (C2): the node's shares are its member list.
  const hiddenChat = await hiddenContainersFor(nestId, userId, visible.map((n) => n.id));
  let shown = hiddenChat.size ? visible.filter((n) => !hiddenChat.has(n.id)) : visible;
  // A server admin never added to the nest is listed no chat container at all.
  if (shown.some((n) => isChannelId(n.id) || isConversationId(n.id)) && (await resolveNestAccess(nestId, userId)).serverAdmin) {
    shown = shown.filter((n) => !isChannelId(n.id) && !isConversationId(n.id));
  }
  return filterAccessibleBase(nestId, userId, userEmail, shown, approvedVersions);
}

async function filterAccessibleBase<T extends { id: string }>(
  nestId: string,
  userId: string,
  userEmail: string,
  nodes: T[],
  approvedVersions?: Map<string, number>,
): Promise<T[]> {
  if (await isPublicReader(nestId, userId)) {
    // One scan of the nest, not a sequential lookup per node — and none at all
    // when the caller has already read the map for its own use.
    const approved = approvedVersions ?? (await getApprovedVersions(nestId));
    // …and never a channel (see canReadNodeBase). Only ids under
    // nodes/channels/ are looked at; a listing row carries its tags, anything
    // else is read once.
    const channels = new Set<string>();
    for (const n of nodes) {
      if (!isChannelId(n.id) || !approved.has(n.id)) continue;
      const fm = (n as { frontmatter?: { tags?: unknown } }).frontmatter;
      const tagged = Array.isArray(fm?.tags) ? isChannelDoc({ id: n.id, frontmatter: fm }) : await isChannelNode(nestId, n.id);
      if (tagged) channels.add(n.id);
    }
    return nodes.filter((n) => approved.has(n.id) && !channels.has(n.id));
  }
  // po-1568: a view-only member does not see a document that is only a draft.
  const withheld = await withheldDrafts(nestId, userId);
  if (withheld.size && nodes.some((n) => withheld.has(n.id))) {
    const approved = approvedVersions ?? (await getApprovedVersions(nestId));
    nodes = nodes.filter((n) => !withheld.has(n.id) || approved.has(n.id));
  }
  const grants = await listUserGrants(nestId, userId);
  if (!(await isStewardshipEnabled(nestId))) {
    // Stewardship off is open read for MEMBERS. A doc/folder grantee reaches
    // this nest with no nest-wide permission at all, so returning everything
    // would hand them the whole vault off a single shared document — narrow to
    // what their grants cover. The permission lookup only runs for grantees,
    // so members still pay one indexed query and nothing more.
    if (grants.length === 0) return nodes;
    if ((await resolveNestPermission(nestId, userId)) !== "none") return nodes;
    return nodes.filter((n) => grantCoversNode(grants, n.id));
  }
  // Same rule as canUserAccess, resolved for the whole list instead of once
  // per node: view rights need ANY role, so a nest-wide role (owner, super,
  // collaborator, team) admits every document without touching steward rows.
  if ((await resolveNestWideRoles(nestId, userEmail)).length > 0) return nodes;
  const coverage = await stewardCoverageForUser(nestId, userEmail);
  if (coverage.nestWide) return nodes;
  return nodes.filter(
    (n) => coverage.nodeIds.has(n.id) || grantCoversNode(grants, n.id),
  );
}

/**
 * The deletion requests this caller may see. A request names what it targets
 * and carries who asked and why, so it follows its target: a document's
 * request is for callers who can read that document (`filterAccessible`), and
 * a folder's or the nest's own is for callers who read the whole nest.
 *
 * Lives here so the REST queue and MCP `context_deletion_queue` share one rule.
 */
export async function readableDeletionRequests<
  T extends { nodeId: string; targetType: string },
>(nestId: string, userId: string, userEmail: string, requests: T[]): Promise<T[]> {
  if (requests.length === 0) return requests;
  const documents = [
    ...new Set(requests.filter((r) => r.targetType === "document").map((r) => r.nodeId)),
  ].map((id) => ({ id }));
  const readable = new Set(
    (await filterAccessible(nestId, userId, userEmail, documents)).map((n) => n.id),
  );
  const whole =
    documents.length < requests.length &&
    requests.some((r) => r.targetType !== "document") &&
    (await wholeNestRead(nestId, userId, userEmail)) !== null;
  return requests.filter((r) =>
    r.targetType === "document" ? readable.has(r.nodeId) : whole,
  );
}

/**
 * Access requests about what this caller may read (red team R1-F1): a request
 * on a DM or a private channel names it (title, id, the asker's note), so a
 * nest owner outside it is not shown it, the same rule as deletion requests.
 * Node targets are run past the guard; a folder or nest target needs a
 * whole-nest read. Rows may span nests.
 */
export async function readableAccessRequests<
  T extends { nest_id: string; target_type: string; target_id: string },
>(userId: string, userEmail: string, requests: T[]): Promise<T[]> {
  if (requests.length === 0) return requests;
  const kept = new Set<T>();
  for (const nestId of new Set(requests.map((r) => r.nest_id))) {
    const rows = requests
      .filter((r) => r.nest_id === nestId)
      .map((r) => ({ r, nodeId: r.target_id, targetType: r.target_type === "node" ? "document" : r.target_type }));
    for (const row of await readableDeletionRequests(nestId, userId, userEmail, rows)) kept.add(row.r);
  }
  return requests.filter((r) => kept.has(r));
}
