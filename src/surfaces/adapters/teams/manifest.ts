/**
 * The Teams app manifest (AC-TMS-16) for a server's single-tenant bot. The
 * admin zips it with two icons and uploads it as a custom app.
 *
 *  - bots: the Azure bot (its App ID), in team and personal scope;
 *  - RSC ChannelMessage.Read.Group: every message in the team's standard
 *    channels, with no @mention; ChannelSettings.Read.Group: the channel's
 *    membership type (private and shared channels are refused);
 *    TeamMember.Read.Group: the team roster for the guard;
 *  - the personal tab: "My work" in ContextNest, under PUBLIC_BASE_URL;
 *  - webApplicationInfo: the app for Teams sign-in.
 * Group chats are not read in this version, so ChatMessage.Read.Chat is not asked for.
 */
export const TEAMS_MANIFEST_VERSION = "1.17";

export function messagingEndpoint(baseUrl: string, installId: string): string {
  return `${(baseUrl || "").replace(/\/+$/, "")}/surfaces/teams/${installId}/messages`;
}

export function buildTeamsManifest(opts: { baseUrl: string; appId: string; appName?: string }) {
  const base = opts.baseUrl.replace(/\/+$/, "");
  const host = new URL(base).host;
  const name = (opts.appName ?? "Nest").slice(0, 30);
  return {
    $schema: `https://developer.microsoft.com/en-us/json-schemas/teams/v${TEAMS_MANIFEST_VERSION}/MicrosoftTeams.schema.json`,
    manifestVersion: TEAMS_MANIFEST_VERSION,
    version: "1.0.0",
    id: opts.appId,
    developer: { name: "ContextNest", websiteUrl: base, privacyUrl: `${base}/about/surfaces`, termsOfUseUrl: `${base}/about/surfaces` },
    name: { short: name, full: `${name} (ContextNest)` },
    description: {
      short: "Keeps your team's decisions in your nest.",
      full: "Nest reads the channels your team connects, suggests what is worth keeping, and a named reviewer approves each suggestion on its card. Only approved summaries are kept.",
    },
    icons: { color: "color.png", outline: "outline.png" },
    accentColor: "#FF6B1A",
    bots: [{ botId: opts.appId, scopes: ["team", "personal"], supportsFiles: false, isNotificationOnly: false }],
    staticTabs: [{ entityId: "my-work", name: "My work", contentUrl: `${base}/my-work?embed=teams`, websiteUrl: `${base}/my-work`, scopes: ["personal"] }],
    permissions: ["identity", "messageTeamMembers"],
    validDomains: [host],
    webApplicationInfo: { id: opts.appId, resource: `api://${host}/${opts.appId}` },
    authorization: {
      permissions: {
        resourceSpecific: [
          { name: "ChannelMessage.Read.Group", type: "Application" },
          { name: "ChannelSettings.Read.Group", type: "Application" },
          { name: "TeamMember.Read.Group", type: "Application" },
        ],
      },
    },
  };
}
