/**
 * Nest team-share routes — mounted at `/nests/:nestId/teams`. A "share" is a
 * {teamId, teamName} ref appended to `nests.shared_teams` (no join table); the
 * member roles that grant access live on the team, not the share. The nest
 * access middleware (app.ts) gates these: listing needs 'write' (member emails
 * are exposed, same as the collaborator roster); share, unshare and making a
 * team from the nest's people need 'admin' (createTeamFromNest checks it too).
 */
import { Hono } from "hono";
import type { AuthEnv } from "../auth/middleware.js";
import { isLicenseAdminUserId } from "../auth/license.js";
import { ValidationError } from "../shared/errors.js";
import { requestBaseUrl } from "../shared/base-url.js";
import { parseNote } from "../email-nest/share.js";
import {
  listNestTeams,
  shareTeamWithNest,
  createTeamFromNest,
  unshareTeamFromNest,
  getTeam,
} from "../governance/teams-service.js";

export const nestTeamRoutes = new Hono<AuthEnv>();

// GET /nests/:nestId/teams — shared teams, enriched with their members so the
// roster UI can show who each share brings in and at what role.
nestTeamRoutes.get("/", async (c) => {
  const nestId = c.req.param("nestId")!;
  const refs = await listNestTeams(nestId);
  const teams = [];
  for (const ref of refs) {
    const team = await getTeam(ref.teamId).catch(() => null);
    teams.push({
      teamId: ref.teamId,
      teamName: team?.name ?? ref.teamName,
      members: team?.members ?? [],
    });
  }
  return c.json({ teams });
});

// POST /nests/:nestId/teams — share a team onto the nest: `team_id`; or make
// one from people in the nest and share it (PO-1853 EX-10): `name` + `members`.
nestTeamRoutes.post("/", async (c) => {
  const body = await c.req.json<{ team_id?: string; name?: string; members?: unknown; welcome_email?: boolean; note?: string }>();
  const note = parseNote(body.note);
  if ("error" in note) throw new ValidationError(note.error);
  if (!body.team_id && body.members === undefined) {
    throw new ValidationError("team_id is required (or name and members, to make a team from this nest's people)");
  }
  const userId = c.get("userId");
  // A sealed personal nest can't be shared with a team (re-review R3-L1): a
  // license admin can edit any team's roster, which would reopen it to them.
  const { sealedNest } = await import("../surfaces/sealed.js");
  if (await sealedNest(c.req.param("nestId")!)) {
    return c.json({ error: "Private nests can't be shared with a team" }, 403);
  }
  if (!body.team_id) {
    const made = await createTeamFromNest({
      nestId: c.req.param("nestId")!,
      name: String(body.name ?? ""),
      members: body.members,
      callerUserId: userId,
      allowAdmin: await isLicenseAdminUserId(userId),
      baseUrl: requestBaseUrl(c.req.url),
    });
    return c.json(made, 201);
  }
  const { teams, email } = await shareTeamWithNest({
    nestId: c.req.param("nestId")!,
    teamId: body.team_id,
    callerUserId: userId,
    allowAdmin: await isLicenseAdminUserId(userId),
    baseUrl: requestBaseUrl(c.req.url),
    welcome: body.welcome_email !== false,
    note: note.note,
  });
  // `email`: what each member was sent, by user id (PRD §5.1.5).
  return c.json({ teams, email }, 201);
});

// DELETE /nests/:nestId/teams/:teamId — unshare a team
nestTeamRoutes.delete("/:teamId", async (c) => {
  const teams = await unshareTeamFromNest({
    nestId: c.req.param("nestId")!,
    teamId: c.req.param("teamId")!,
  });
  return c.json({ teams });
});
