import { Hono } from "hono";
import { agentPrincipalOf } from "../agents/principals.js";
import { settleLostAccess } from "./lost-access.js";
import { isSystemUser } from "../auth/systems.js";
import { getDb } from "../db/client.js";
import type { AuthEnv } from "../auth/middleware.js";
import {
  ForbiddenError,
  NotFoundError,
  ValidationError,
} from "../shared/errors.js";
import {
  resolveUserRoles,
  getStewardRolesForUser,
} from "../governance/stewardship-service.js";
import { resolveCallerEmail } from "../governance/access-guard.js";
import { addCollaborator } from "./sharing-service.js";
import { parseNote } from "../email-nest/share.js";
import { assertCanGrant, permissionClass } from "../auth/seats.js";
import { listNestPeople, mentionablePeople, mayNameByUserId } from "./people-service.js";
import { setReaderMode } from "./service.js";
import {
  isValidPublicCommentsMode,
  setNestPublicComments,
} from "../annotations/public-comments.js";
import type { PublicCommentsMode } from "../annotations/types.js";
import { setNestVisibility } from "./visibility-service.js";
import {
  isServerAdminUserId,
  resolveNestAccess,
  permissionLevel,
} from "../shared/access.js";
import { config } from "../config.js";
import { requestBaseUrl } from "../shared/base-url.js";
import type { NestCollaborator } from "../shared/types.js";

export const sharingRoutes = new Hono<AuthEnv>();

// GET /nests/:nestId/collaborators
sharingRoutes.get("/collaborators", async (c) => {
  const db = getDb();
  const nestId = c.req.param("nestId")!;
  const collabs = (await db.all(
    `SELECT nc.*, u.email, u.name,
            CASE WHEN EXISTS (SELECT 1 FROM system_accounts sa WHERE sa.user_id = nc.user_id)
                 THEN 'system' ELSE 'human' END AS principal_kind
       FROM nest_collaborators nc
       LEFT JOIN users u ON nc.user_id = u.id
       WHERE nc.nest_id = ?
       ORDER BY nc.granted_at`,
    [nestId],
  )) as Array<NestCollaborator & { email?: string }>;
  // Annotate with the user's steward roles + merged effective roles so the
  // UI shows the full picture (a collaborator may also be a reviewer steward).
  const enriched = [];
  for (const collab of collabs) {
    if (!collab.email) {
      enriched.push({ ...collab, stewardRoles: [], roles: [] });
      continue;
    }
    enriched.push({
      ...collab,
      stewardRoles: await getStewardRolesForUser(nestId, collab.email),
      roles: await resolveUserRoles(nestId, collab.email),
    });
  }
  // `collaborators` is the roster this nest's Collaborators tab manages —
  // nest_collaborators rows and nothing else. `people` is the wider question
  // the @mention picker asks: everyone who can reach this nest, including the
  // owner, shared-team members, stewards and grant holders, none of whom hold
  // a collaborator row. Same read, same write-tier gate, one round trip.
  return c.json({
    collaborators: enriched,
    people: await listNestPeople(nestId),
  });
});

// POST /nests/:nestId/collaborators — share by email
sharingRoutes.post("/collaborators", async (c) => {
  const body = await c.req.json<{
    user_id?: string;
    email?: string;
    permission?: string;
    welcome_email?: boolean;
    note?: string;
  }>();
  const note = parseNote(body.note);
  if ("error" in note) throw new ValidationError(note.error);

  // An id names only someone the caller already works with; any other id
  // answers as one that belongs to nobody (rollup 4 red team R-1).
  if (body.user_id && !(await mayNameByUserId(c.get("userId"), body.user_id))) {
    throw new ValidationError("User not found");
  }
  const { collaborator: collab, email } = await addCollaborator({
    nestId: c.req.param("nestId")!,
    email: body.email,
    userId: body.user_id,
    permission: body.permission ?? "",
    grantedByUserId: c.get("userId"),
    // Enforce the escalation cap against the caller's own nest permission
    // (set by the access guard) — a write collaborator can't grant admin.
    callerPermission: c.get("nestPermission"),
    baseUrl: requestBaseUrl(c.req.url),
    welcome: body.welcome_email !== false,
    note: note.note,
  });
  // A sealed personal nest (Surfaces): sharing it is the owner's choice — say
  // plainly that it is no longer private to them alone (re-review R3-L1).
  const { sealedNest } = await import("../surfaces/sealed.js");
  if (await sealedNest(c.req.param("nestId")!)) {
    return c.json(
      { collaborator: collab, email, warning: "This private nest is no longer private to you alone: the person you added can now open it." },
      201,
    );
  }
  return c.json({ collaborator: collab, email }, 201);
});

// PATCH /nests/:nestId/collaborators/:collabId — admin-only (access guard).
// Changing an existing collaborator's level stays an admin-tier action.
sharingRoutes.patch("/collaborators/:collabId", async (c) => {
  // A channel's own nest (PO-1555): roles follow the parent nest.
  await (await import("../chat/chat-nests.js")).assertMembershipFollowsChannel(c.req.param("nestId")!);
  const body = await c.req.json<{ permission?: string }>();
  if (!body.permission || !["read", "write", "admin"].includes(body.permission)) {
    throw new ValidationError("permission must be read, write, or admin");
  }

  const db = getDb();
  const row = (await db.get(
    "SELECT c.user_id, c.permission, u.email FROM nest_collaborators c LEFT JOIN users u ON u.id = c.user_id WHERE c.id = ? AND c.nest_id = ?",
    [c.req.param("collabId")!, c.req.param("nestId")!],
  )) as { user_id: string; permission: string; email?: string } | undefined;
  // A system stays a viewer or editor — never a nest admin (CU-wdqcq0538g).
  if (row && body.permission === "admin" && (await isSystemUser(row.user_id))) {
    throw new ValidationError("A system can be a viewer or an editor, never a nest admin.");
  }
  // A hired agent (agents/principals.ts) is never a nest admin either.
  if (row && body.permission === "admin" && (await agentPrincipalOf(row.user_id))) {
    throw new ValidationError("A hired agent can be a viewer or an editor, never a nest admin.");
  }
  // `from` is this collaborator's level here, never their seat elsewhere (PO-1637).
  if (row) {
    await assertCanGrant([
      { userId: row.user_id, next: permissionClass(body.permission), email: row.email, from: permissionClass(row.permission), nestId: c.req.param("nestId")! },
    ]);
  }
  // Scope to the nest in the URL — the guard authorised the caller against
  // THIS nest, so the row we touch must belong to it (a bare `id =` match
  // would let an admin of nest A mutate a collaborator row from nest B).
  const info = await db.run(
    "UPDATE nest_collaborators SET permission = ? WHERE id = ? AND nest_id = ?",
    [body.permission, c.req.param("collabId")!, c.req.param("nestId")!],
  );
  // No row matched → the collabId is unknown or belongs to another nest. Don't
  // claim success for a no-op.
  if (info.changes === 0) {
    throw new NotFoundError("Collaborator not found");
  }
  // A new tier here is a new tier in its channels' own nests (PO-1555).
  await (await import("../chat/chat-nests.js")).syncChatNestsOfParent(c.req.param("nestId")!);
  return c.json({ updated: true });
});

// DELETE /nests/:nestId/collaborators/:collabId — admin-only (access guard).
// Removing a collaborator stays an admin-tier action.
sharingRoutes.delete("/collaborators/:collabId", async (c) => {
  const db = getDb();
  const nestId = c.req.param("nestId")!;
  // A channel's own nest (PO-1555): remove the person from the channel instead.
  await (await import("../chat/chat-nests.js")).assertMembershipFollowsChannel(nestId);
  // Whose row it is, so their personal document pins here can go with it.
  const target = (await db.get(
    "SELECT user_id FROM nest_collaborators WHERE id = ? AND nest_id = ?",
    [c.req.param("collabId")!, nestId],
  )) as { user_id: string } | undefined;
  // Scope to the nest in the URL (see PATCH above) — never delete a row that
  // belongs to a different nest just because the UUID matches.
  const info = await db.run(
    "DELETE FROM nest_collaborators WHERE id = ? AND nest_id = ?",
    [c.req.param("collabId")!, nestId],
  );
  if (info.changes === 0) {
    throw new NotFoundError("Collaborator not found");
  }
  // They keep nothing here unless they still reach the nest another way: the
  // one rule every removal path runs (nests/lost-access.ts).
  if (target?.user_id) await settleLostAccess(nestId, [target.user_id]);
  return c.json({ removed: true });
});

// GET /nests/:nestId/mentionable — the roster the @mention pickers need.
//
// READ tier, unlike GET /collaborators (write tier, so a public nest's read
// tier can't enumerate member emails). Commenting is a read-tier action, and a
// read-only reviewer is the person most likely to tag someone — so the picker
// has to work for them. The property the write tier was protecting is kept by
// a narrower rule: you may see the roster if you are ON it. A caller who
// reaches this nest only through its visibility ('public' to anyone, 'org' to
// any signed-in user) is not on the roster and is refused.
sharingRoutes.get("/mentionable", async (c) => {
  const nestId = c.req.param("nestId")!;
  const userId = c.get("userId");
  // A server admin (and any write-tier caller) is not necessarily a listed
  // person — canSeeRoster doesn't lock them out of their own nest's picker.
  const people = await mentionablePeople(nestId, userId, await resolveCallerEmail(userId));
  if (!people) throw new ForbiddenError("Only people on this nest can see its roster");
  // Name + email only: the picker shows a person and inserts their address.
  // `source` (owner/collaborator/team/steward/grant) stays out — how someone
  // got access is not the mention picker's business. Nest people only, never
  // the server directory (PO-1228). A typed email off the nest reaches nobody (PO-1597).
  return c.json({
    people: people.map((p) => ({ email: p.email, name: p.name, member: true })),
  });
});

// PATCH /nests/:nestId/visibility — the rules (server cap, acknowledgement,
// headless) live in visibility-service.ts, shared with MCP context_set_visibility.
sharingRoutes.patch("/visibility", async (c) => {
  const body = await c.req.json<{
    visibility?: string;
    acknowledge_public?: boolean;
  }>();
  if (
    !body.visibility ||
    !["private", "org", "public"].includes(body.visibility)
  ) {
    throw new ValidationError("visibility must be private, org or public");
  }
  const r = await setNestVisibility(
    c.req.param("nestId")!,
    c.get("userId"),
    body.visibility,
    body.acknowledge_public === true,
  );
  if (r.ok) return c.json({ visibility: r.visibility });
  if (r.status === 404) throw new NotFoundError(r.error);
  const { ok: _ok, status, ...payload } = r;
  return c.json(payload, status);
});

// PATCH /nests/:nestId/reader-mode — configure Public Docs Reader Mode.
//
// The server admin can configure reader mode on ANY nest (same gate as
// /nests/unsynced and /admin/*), and — same rule as the steward roster above
// — so can the nest's own owner/admin: the access middleware already
// requires the "admin" tier for this resource, so this just stops short of
// widening past what that tier already grants instead of hard-gating past it
// to superadmin-only.
sharingRoutes.patch("/reader-mode", async (c) => {
  const userId = c.get("userId");
  const nestId = c.req.param("nestId")!;
  if (config.AUTH_MODE !== "open" && !(await isServerAdminUserId(userId))) {
    const access = await resolveNestAccess(nestId, userId);
    if (permissionLevel(access.permission) < permissionLevel("admin")) {
      throw new ForbiddenError(
        "Only the nest owner, a nest admin, or the server admin can configure reader mode",
      );
    }
  }

  const body = await c.req.json<{
    enabled?: boolean;
    home_node?: string | null;
    public_comments?: PublicCommentsMode;
  }>();

  if (body.enabled !== undefined && typeof body.enabled !== "boolean") {
    throw new ValidationError("enabled must be a boolean");
  }

  if (body.public_comments !== undefined && !isValidPublicCommentsMode(body.public_comments)) {
    throw new ValidationError("public_comments must be off or moderated");
  }

  // home_node is a soft pointer to the landing/hub node; null (or an empty /
  // whitespace string) clears it so resolution falls back to convention. Any
  // other non-string is rejected rather than silently coerced.
  let homeNode: string | null | undefined;
  if (body.home_node !== undefined) {
    if (body.home_node === null) {
      homeNode = null;
    } else if (typeof body.home_node === "string") {
      const trimmed = body.home_node.trim();
      homeNode = trimmed === "" ? null : trimmed;
    } else {
      throw new ValidationError("home_node must be a string or null");
    }
  }

  if (body.enabled === undefined && homeNode === undefined && body.public_comments === undefined) {
    throw new ValidationError(
      "provide enabled, home_node, and/or public_comments to update",
    );
  }

  const db = getDb();
  const exists = (await db.get("SELECT id FROM nests WHERE id = ?", [
    nestId,
  ])) as { id: string } | undefined;
  if (!exists) {
    throw new NotFoundError("Nest not found");
  }

  if (body.enabled !== undefined || homeNode !== undefined) {
    await setReaderMode(nestId, { enabled: body.enabled, homeNode });
  }
  if (body.public_comments !== undefined) {
    await setNestPublicComments(nestId, body.public_comments);
  }

  const saved = (await db.get(
    "SELECT reader_mode, reader_home_node, public_comments FROM nests WHERE id = ?",
    [nestId],
  )) as { reader_mode: number; reader_home_node: string | null; public_comments?: string | null };
  return c.json({
    reader_mode: saved.reader_mode,
    reader_home_node: saved.reader_home_node,
    public_comments: saved.public_comments ?? "off",
  });
});
