/**
 * Microsoft Teams (PO-1050): what the Teams adapter learns from the activities
 * Teams sends, so it can call Teams back. One row per thing it knows:
 *
 *  - kind `channel`: a channel id → its team id, the team's Microsoft 365 group
 *    id (for the Graph channel read) and the Bot Connector service URL;
 *  - kind `user`: an aadObjectId → the person's Bot Framework id ("29:…"), for
 *    1:1 messages and a card's refresh.userIds;
 *  - kind `install`: the install's last service URL.
 *
 * Ids and URLs only, never message text. Shared DDL for both drivers.
 */
export function teamsRefsDdl(now: string): string {
  return `
    CREATE TABLE IF NOT EXISTS surface_teams_refs (
      install_id TEXT NOT NULL REFERENCES surface_installs(id) ON DELETE CASCADE,
      kind TEXT NOT NULL CHECK(kind IN ('install', 'channel', 'user')),
      ref_id TEXT NOT NULL,
      team_id TEXT,
      aad_group_id TEXT,
      bf_id TEXT,
      service_url TEXT,
      updated_at TEXT NOT NULL DEFAULT ${now},
      PRIMARY KEY (install_id, kind, ref_id)
    );
    CREATE INDEX IF NOT EXISTS idx_surface_teams_refs_team ON surface_teams_refs(install_id, team_id);
  `;
}
