/**
 * What the Teams adapter remembers from activities (surface_teams_refs):
 * channel → team, a person's aadObjectId → their Bot Framework id, and the
 * install's service URL. Ids and URLs only.
 */
import { getDb } from "../../../db/client.js";
import { allowedServiceUrl, botCall, seg } from "./api.js";

const now = () => new Date().toISOString();

async function upsert(installId: string, kind: "install" | "channel" | "user", refId: string, v: { team_id?: string | null; aad_group_id?: string | null; bf_id?: string | null; service_url?: string | null }) {
  await getDb().run(
    `INSERT INTO surface_teams_refs (install_id, kind, ref_id, team_id, aad_group_id, bf_id, service_url, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (install_id, kind, ref_id) DO UPDATE SET
       team_id = COALESCE(excluded.team_id, surface_teams_refs.team_id),
       aad_group_id = COALESCE(excluded.aad_group_id, surface_teams_refs.aad_group_id),
       bf_id = COALESCE(excluded.bf_id, surface_teams_refs.bf_id),
       service_url = COALESCE(excluded.service_url, surface_teams_refs.service_url),
       updated_at = excluded.updated_at`,
    [installId, kind, refId, v.team_id ?? null, v.aad_group_id ?? null, v.bf_id ?? null, v.service_url ?? null, now()],
  );
}

/** The card posted for a proposal (kind `card`): written right after the post, before anything else. */
export async function rememberCard(installId: string, proposalId: string, ref: { surface: "teams"; conversation: string; message_ref: string }): Promise<void> {
  await getDb().run(
    `INSERT INTO surface_teams_refs (install_id, kind, ref_id, card_ref, updated_at) VALUES (?, 'card', ?, ?, ?)
     ON CONFLICT (install_id, kind, ref_id) DO UPDATE SET card_ref = excluded.card_ref, updated_at = excluded.updated_at`,
    [installId, proposalId, JSON.stringify(ref), now()],
  );
}

/** The card already posted for a proposal, and its install. */
export async function cardOf(proposalId: string, installId?: string): Promise<{ install_id: string; ref: { surface: "teams"; conversation: string; message_ref: string } } | null> {
  const r = (await getDb().get(
    `SELECT install_id, card_ref FROM surface_teams_refs WHERE kind = 'card' AND ref_id = ?${installId ? " AND install_id = ?" : ""} ORDER BY updated_at DESC LIMIT 1`,
    installId ? [proposalId, installId] : [proposalId],
  )) as { install_id: string; card_ref: string | null } | undefined;
  if (!r?.card_ref) return null;
  try {
    const ref = JSON.parse(r.card_ref);
    return typeof ref?.message_ref === "string" && typeof ref?.conversation === "string" ? { install_id: r.install_id, ref: { surface: "teams", conversation: ref.conversation, message_ref: ref.message_ref } } : null;
  } catch {
    return null;
  }
}

export interface ChannelRef {
  channel_id: string;
  team_id: string | null;
  aad_group_id: string | null;
  service_url: string | null;
}

/** Everything a verified activity tells us about where it came from. */
export async function rememberActivity(installId: string, a: Record<string, any>): Promise<void> {
  const serviceUrl = allowedServiceUrl(a.serviceUrl) ? String(a.serviceUrl) : null;
  if (serviceUrl) await upsert(installId, "install", "", { service_url: serviceUrl });
  const from = a.from ?? {};
  if (typeof from.aadObjectId === "string" && typeof from.id === "string" && from.id.startsWith("29:")) {
    await upsert(installId, "user", from.aadObjectId, { bf_id: from.id });
  }
  const cd = a.channelData ?? {};
  const team = cd.team ?? {};
  const channel = cd.channel?.id ?? cd.teamsChannelId;
  if (typeof team.id === "string" && typeof channel === "string") {
    await upsert(installId, "channel", channel, { team_id: team.id, aad_group_id: typeof team.aadGroupId === "string" ? team.aadGroupId : null, service_url: serviceUrl });
  }
}

export async function rememberChannel(installId: string, channelId: string, teamId: string, aadGroupId: string | null, serviceUrl: string | null): Promise<void> {
  await upsert(installId, "channel", channelId, { team_id: teamId, aad_group_id: aadGroupId, service_url: serviceUrl });
}

export async function rememberUser(installId: string, aad: string, bfId: string): Promise<void> {
  if (aad && bfId.startsWith("29:")) await upsert(installId, "user", aad, { bf_id: bfId });
}

export async function channelRef(installId: string, channelId: string): Promise<ChannelRef | null> {
  const r = (await getDb().get("SELECT ref_id AS channel_id, team_id, aad_group_id, service_url FROM surface_teams_refs WHERE install_id = ? AND kind = 'channel' AND ref_id = ?", [
    installId,
    channelId,
  ])) as ChannelRef | undefined;
  return r ?? null;
}

/** The channels of a team this install has seen. */
export async function teamChannels(installId: string, teamId: string): Promise<string[]> {
  const rows = (await getDb().all("SELECT ref_id FROM surface_teams_refs WHERE install_id = ? AND kind = 'channel' AND team_id = ?", [installId, teamId])) as Array<{ ref_id: string }>;
  return rows.map((r) => r.ref_id);
}

export async function knownTeams(installId: string): Promise<string[]> {
  const rows = (await getDb().all("SELECT DISTINCT team_id FROM surface_teams_refs WHERE install_id = ? AND kind = 'channel' AND team_id IS NOT NULL", [installId])) as Array<{
    team_id: string;
  }>;
  return rows.map((r) => r.team_id);
}

export async function serviceUrlFor(installId: string, channelId?: string | null): Promise<string | null> {
  if (channelId) {
    const c = await channelRef(installId, channelId.split(";")[0]);
    if (c?.service_url) return c.service_url;
  }
  const r = (await getDb().get("SELECT service_url FROM surface_teams_refs WHERE install_id = ? AND kind = 'install' AND ref_id = ''", [installId])) as
    | { service_url: string | null }
    | undefined;
  return r?.service_url ?? null;
}

/** A person's Bot Framework id: remembered, else read from a team they are in. */
export async function bfIdFor(installId: string, aad: string): Promise<string | null> {
  const r = (await getDb().get("SELECT bf_id FROM surface_teams_refs WHERE install_id = ? AND kind = 'user' AND ref_id = ?", [installId, aad])) as { bf_id: string | null } | undefined;
  if (r?.bf_id) return r.bf_id;
  const url = await serviceUrlFor(installId);
  if (!url) return null;
  for (const team of (await knownTeams(installId)).slice(0, 5)) {
    try {
      const m = await botCall(installId, url, "GET", `v3/conversations/${seg(team)}/members/${seg(aad)}`);
      if (typeof m.id === "string") {
        await rememberUser(installId, aad, m.id);
        return m.id;
      }
    } catch {
      // not in this team: try the next
    }
  }
  return null;
}
