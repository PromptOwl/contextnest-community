import { serveWorkEvents } from "./me/work-events.js";
import { signInAlertSoon } from "./surfaces/signin-alerts.js";
import { Hono } from "hono";
import type { Context, MiddlewareHandler } from "hono";
import { getSessionIdFromRequest } from "./auth/sessions.js";
import { LinearRouter } from "hono/router/linear-router";
import { createMiddleware } from "hono/factory";
import { cors } from "hono/cors";
import { mergeFrameAncestors } from "./shared/artifact-sandbox.js";
import { authRoutes } from "./auth/routes.js";
import { nestRoutes } from "./nests/routes.js";
import { sharingRoutes } from "./nests/sharing-routes.js";
import { boardRoutes } from "./nests/board-routes.js";
import { fieldRoutes } from "./nests/field-routes.js";
import { pinRoutes } from "./nests/pin-routes.js";
import { agentHandleRoutes, channelRoutes } from "./channels/routes.js";
import { meChatRoutes, messageLookupRoutes } from "./channels/message-routes.js";
import { messageHitsForDocumentSearch } from "./channels/message-search.js";
// Team chat harness C2 (PO-1197): conversations, channel membership, chat
// settings/presence/typing/events, /me/chat.
import { channelMembershipRoutes, chatRoutes, conversationRoutes, meChatRoutes as meTeamChatRoutes } from "./chat/routes.js";
import { nestChatEnabled } from "./chat/settings.js";
import { conversationIdOf, hiddenContainersFor, isContainerMember, isPrivateContainer } from "./chat/containers.js";
import { cardRoutes } from "./stream/card-routes.js";
import { agentWebhookRoutes } from "./stream/agent-webhook-routes.js";
import { hireRoutes, recommendationRoutes } from "./hire/routes.js";
import { promoteRoutes } from "./stream/promote-routes.js";
import { approveAlwaysRoutes, decisionRoutes, memoryChannelRoutes, memoryThreadRoutes, nestAgentRoutes } from "./memory/routes.js";
import { mountMemoryRuleRoutes } from "./memory/rule-routes.js";
import { agentRoutes } from "./agents/routes.js";
import { buildMyWork, clientGone, countMyWork, parseMyWorkIssues, parseMyWorkPaging, parseMyWorkSections } from "./me/my-work.js";
import { actingAgentHandle, markMentionDone } from "./mentions/mention-index.js";
import { readClient } from "./shared/client-metadata.js";
import { DOC_PINS_OFF, listHomePins } from "./nodes/doc-pins.js";
import { headlessRoutes } from "./nests/headless-routes.js";
import { countPeople } from "./auth/headless.js";
import { brandingRoutes } from "./nests/branding-routes.js";
import { instructionsRoutes } from "./nests/instructions-routes.js";
import { grantRoutes } from "./nests/grant-routes.js";
import { publishRoutes } from "./nests/publish-routes.js";
import { publishRenderRoutes } from "./nests/publish-render-routes.js";
import {
  siteRoutes,
  docsDomainMiddleware,
  robotsTxt,
  sitemapIndex,
  legacySiteRedirect,
  siteDomainCheck,
} from "./site/routes.js";
import { siteSettingsRoutes } from "./site/settings-routes.js";
import { nestTeamRoutes } from "./nests/nest-team-routes.js";
import { emailPublicRoutes, emailMeRoutes, emailAccountRoutes } from "./email-nest/routes.js";
import { serviceDeskRoutes } from "./email-nest/service-desk-routes.js";
import { peopleRoutes } from "./nests/people-routes.js";
import { teamRoutes } from "./governance/team-routes.js";
import { hostedSubscriptionRoutes } from "./auth/hosted-subscription-routes.js";
import { listVisibleNests } from "./nests/service.js";
import { listMyDrafts } from "./governance/version-service.js";
import { streamForCaller } from "./governance/stream-read.js";
import { addStreamPostReaction, parseStreamItemId, removeStreamPostReaction } from "./channels/reactions.js";
import { attributeRequest } from "./shared/client-metadata.js";
import { folderForNode } from "./governance/title-resolver.js";
import { engineCache } from "./nodes/engine.js";
import {
  matchDocuments,
  toSearchHit,
  discoverForSearch,
  titleScore,
} from "./nodes/search.js";
import { resolveCallerEmail, filterAccessible, canReadNode } from "./governance/access-guard.js";
import { swapSurfaceEditBodies } from "./nodes/readable-body.js";
import { assertSoleNodePatchRoute, credentialMayContribute } from "./governance/org-contribution.js";
import { contributionRoutes } from "./nests/contribution-routes.js";
import {
  resolveStewardsForNode,
  canManageStewards,
} from "./governance/stewardship-service.js";
import { resolveNodeGrant } from "./governance/grants-service.js";
import { nodeRoutes } from "./nodes/routes.js";
import { annotationRoutes } from "./annotations/routes.js";
import { viewRoutes } from "./views/routes.js";
import { viewWriteGuard } from "./views/guard.js";
import { tableRowRoutes } from "./tables/row-routes.js";
import { queryRoutes } from "./nodes/query-routes.js";
import { pushRoutes } from "./nests/push-routes.js";
import { hootieRoutes, homeHootieRoutes } from "./hootie/routes.js";
import { instructionsRoutes as hootieInstructionsRoutes } from "./hootie/instructions-routes.js";
import { briefingRoute } from "./hootie/briefing-routes.js";
import { verifyModelKey } from "./hootie/model.js";
import {
  HOOTIE_BRAND_FIELDS,
  changedHootieBrandFields,
  effectiveHootieBrand,
  hootieBrandingAvailable,
  storedHootieSettings,
  validateHootieBrandFields,
} from "./hootie/brand.js";
import { navColor, validateAppearanceFields } from "./shared/appearance.js";
import { mcpRoutes } from "./mcp/routes.js";
import { edgeTypeRoutes } from "./workflow/edge-type-routes.js";
import { edgeRoutes } from "./workflow/edge-routes.js";
import {
  runTriggerRoutes,
  runListRoutes,
  runDetailRoutes,
} from "./workflow/run-routes.js";
import { scheduleRoutes } from "./workflow/schedule-routes.js";
import { metacognitionRoutes } from "./metacognition/routes.js";
import { envRoutes, storedEnvValues } from "./workflow/env-routes.js";
import { connectorRoutes } from "./notify/connector-routes.js";
import { onboardingRoutes } from "./onboarding/routes.js";
import { distillRoutes, distillScheduleRoutes, nestDistillScheduleRoutes } from "./distill/routes.js";
import { connectionCallbackRoutes, connectionRoutes } from "./connections/routes.js";
import { githubEnabled, validPrivateKey } from "./connections/github/app.js";
import { driveEnabled } from "./connections/google/drive.js";
import { recipeRoutes } from "./nests/recipe-routes.js";
import { templateRoutes } from "./nests/template-routes.js";
import { surfacesRoutes, linkPageRoutes, signedOutLinkPage } from "./surfaces/routes.js";
import { slackPublicRoutes } from "./surfaces/adapters/slack/routes.js";
import { aboutSurfacesRoutes, ABOUT_SURFACES_PATH } from "./surfaces/about-page.js";
import { surfacesEnabled } from "./surfaces/flags.js";
import { getSettings as getSurfaceSettings, updateSettings as updateSurfaceSettings } from "./surfaces/services/settings-service.js";
import { applySettingsPatch, DEFAULT_SETTINGS as DEFAULT_SURFACE_SETTINGS } from "./surfaces/core/settings.js";
import { createSlackConnector } from "./surfaces/adapters/slack/connector.js";
import { registerConnector, getConnector } from "./surfaces/registry.js";
import { parseKey } from "./surfaces/services/buffer-crypto.js";
import { registerSurfacesLifecycle } from "./surfaces/services/lifecycle-service.js";
import { messageLogRoutes } from "./notify/message-log-routes.js";
import { sendTestNotification } from "./notify/dispatch.js";
import { hookNestRoutes, hookFireRoutes } from "./workflow/hook-routes.js";
import {
  listNotifications,
  markNotificationsRead,
} from "./governance/notify-service.js";
import { definitionRoutes } from "./definitions/routes.js";
import { structureRoutes } from "./structure/routes.js";
import { ContextNestError } from "@promptowl/contextnest-engine";
import { forPeople } from "./structure/writes.js";
import { isDerivedAnnotationsNode, ACCEPTED_NODE_TYPES } from "./nodes/service.js";
import { assetRoutes, ASSET_MAX_REQUEST_BYTES } from "./nests/asset-routes.js";
import {
  officeNodeRoutes,
  originalRoutes,
  OFFICE_UPLOAD_PATH,
  officeMaxRequestBytes,
  officeTooLargeMessage,
} from "./nodes/office-routes.js";
import {
  pdfNodeRoutes,
  PDF_UPLOAD_PATH,
  pdfMaxRequestBytes,
  pdfTooLargeMessage,
} from "./nodes/pdf-routes.js";
import { logTraceEvent, listTraceEvents } from "./telemetry/trace-log.js";
import { flushAccessLog } from "./governance/access-log.js";
import {
  ACTIVITY_TYPES,
  getScopedActivity,
  normalizeFolder,
  type ActivityType,
} from "./governance/scoped-activity-service.js";
import {
  isSuperAdmin,
  isConfigSuperAdmin,
  getAccessConfig,
  loadGrantedSuperAdmins,
} from "./governance/access-service.js";
import { communitySiteRoutes } from "./auth/community-sites-routes.js";
import { ssoCandidates } from "./auth/community-sites.js";
import {
  llmsTxtRoutes,
  nestIndexRoutes,
  serverMcpRoutes,
} from "./mcp/server-routes.js";
import { governanceRoutes, governanceNodeRoutes } from "./governance/routes.js";
import {
  agentRegisterRoutes,
  nestLedgerRoutes,
  nestRollupRoutes,
  orgLedgerRoutes,
  orgRollupRoutes,
} from "./governance/ledger-routes.js";
import { accessRequestRoutes } from "./governance/access-request-routes.js";
import {
  accessRequestHint,
  writeTargetForPath,
} from "./governance/access-request-service.js";
import { authMiddleware, isOAuthApp, type AuthEnv } from "./auth/middleware.js";
import { nestScopedKeyGuard, nestKeyVerdict, NEST_SCOPED_KEY_CODE } from "./auth/nest-scope-guard.js";
import { isValidTicketSub } from "./auth/sso-token.js";
import { resolveMcpTicketUser, mcpTicketSecrets } from "./auth/mcp-ticket.js";
import { systemRoutes, nestSystemRoutes } from "./auth/system-routes.js";
import { assertSafeNodeId } from "./shared/node-id.js";
import {
  resolveNestPermission,
  resolveNestAccess,
  isNestArchived,
  permissionLevel,
  isServerAdminUserId,
  serverAdminAllowed as serverAdminAllowedFor,
  type NestPermission,
} from "./shared/access.js";
import {
  AppError,
  ValidationError,
  VaultBusyError,
  HostedInviteError,
  PlanLimitError,
  BillingConfirmError,
  CodedError,
  isVaultLockTimeout,
} from "./shared/errors.js";
import { config, isEmailish, isEmailListish, isInternalRunnerHost, OPENAI_APPS_CHALLENGE_RE } from "./config.js";
import {
  verifyEmailTransport,
  isEmailConfigured,
  transportSettings,
} from "./notify/email.js";
import { getDb } from "./db/client.js";
import { ensureAnonymousUser } from "./auth/anonymous.js";
import {
  isSuspended,
  getSuspensionReason,
  getOfflineLock,
  getCurrentLicense,
  installLicenseKey,
  getLastLicenseCheck,
  getLicenseOwnerEmail,
  getPendingRejections,
  getEntitlement,
  getOwnGateway,
  getModelGateway,
  getCreditState,
  setOwnProviderKey,
  validateLicense,
  OWN_KEY_PROVIDERS,
  DEFAULT_LICENSE_CONTACT,
  type LicenseInfo,
} from "./auth/license.js";
import { OutOfCreditsError, outOfCreditsBody } from "./shared/out-of-credits.js";
import { markOAuthAppUser, runWithRequestCache } from "./shared/request-cache.js";
import { runWithServerTiming, serverTimingHeader, startPhase } from "./shared/server-timing.js";
import { countBilled, assertCanGrant, assertCanAddAccountOwner, planLimitText, billingConfirmed, withSeatLock } from "./auth/seats.js";
import { hasEntitlement } from "./auth/entitlements.js";
import {
  resolveModelCredential,
  hootieModel,
  listCredentialModels,
  bareModelName,
  modelProvider,
} from "./shared/model-credential.js";
import { NEUTRAL_READ_ONLY, canSeeLicenseDetail, isLicenseOwnerUser, offlineLockMessage } from "./auth/license-copy.js";
import { tryConsume, retryAfterSeconds } from "./shared/rate-limit.js";
import { clientIp } from "./shared/request-ip.js";
import { FREE_TIER_EXCEEDED_MESSAGE, licensedReadsAllowed, withinFreeTier, writesAllowed } from "./auth/free-tier.js";
import { SERVICE_VERSION } from "./shared/version.js";
import { applySettings } from "./db/settings.js";
import { posthogKeyError } from "./shared/posthog-key.js";
import { publicBaseUrlError } from "./shared/public-base-url.js";
import { documentWebPath, nestWebPath } from "./shared/web-links.js";
import {
  protectedResourceMetadata,
  authorizationServerMetadata,
  mcpChallenge,
  audienceOf,
  SCOPE_READ,
  SCOPE_WRITE,
  type Audience,
} from "./auth/oauth-metadata.js";
import { oauthRoutes } from "./auth/oauth-routes.js";
import { appAttribution, isRegisteredClientOrigin, resolveAccessToken } from "./auth/oauth-store.js";
import { isEnterpriseIssuer, isOidcReady } from "./auth/oidc.js";
import { serveStatic } from "@hono/node-server/serve-static";
import { fileURLToPath } from "node:url";
import { dirname, join, relative } from "node:path";
import { existsSync } from "node:fs";
import { noModelKeyReason } from "./shared/model-key-copy.js";
import { docLink } from "./governance/title-resolver.js";
import { requestBaseUrl } from "./shared/base-url.js";

// Resolve UI static files. In built mode this file lives at dist/index.js,
// so siblings of __dirname include dist/web3. In dev (`tsx src/index.ts`)
// __dirname is src/, which has no web3 — fall back to <cwd>/dist/web3
// (vite build output) so `npm run dev` serves the freshly-built bundle.
// serveStatic wants a path relative to CWD.
const HERE = dirname(fileURLToPath(import.meta.url));

const UI_DIR_CANDIDATES = [
  join(HERE, "web3"),
  join(process.cwd(), "dist", "web3"),
];
const UI_DIR_ABS =
  UI_DIR_CANDIDATES.find((p) => existsSync(p)) || UI_DIR_CANDIDATES[0];
const UI_DIR_REL = relative(process.cwd(), UI_DIR_ABS) || ".";

/** Whole days until an ISO date (negative once past); null = no date. */
function daysUntil(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso) - Date.now();
  return isNaN(ms) ? null : Math.ceil(ms / 86_400_000);
}

/** License-term fields shared by /license/status, /admin/license and a
 *  rejected install: what the license is, when it ends, why PromptOwl last
 *  refused it, and who to talk to. */
function licenseTerms(lic: LicenseInfo | null | undefined) {
  return {
    trial: !!lic?.trial,
    expires_at: lic?.expiresAt ?? null,
    days_left: daysUntil(lic?.expiresAt),
    reason: lic?.reason ?? null,
    grace_ends_at: lic?.graceEndsAt ?? null,
    contact: lic?.contact ?? DEFAULT_LICENSE_CONTACT,
  };
}

/** Operator-facing message for a key PromptOwl refused at install time. */
function rejectedKeyMessage(info: LicenseInfo): string {
  const contact = info.contact ?? DEFAULT_LICENSE_CONTACT;
  const talk = `Talk to PromptOwl (${contact.url} or ${contact.email}) to renew or get a new key.`;
  switch (info.reason) {
    case "expired": {
      const when = info.expiresAt
        ? ` on ${new Date(info.expiresAt).toDateString()}`
        : "";
      return `This ${info.trial ? "trial" : "license"} ended${when}, so the key wasn't saved. ${talk}`;
    }
    case "deactivated":
      return `This license key has been deactivated, so it wasn't saved. ${talk}`;
    case "suspended":
      return `This license is suspended, so it wasn't saved. ${talk}`;
    default:
      return "PromptOwl rejected this license key. It wasn't saved. Verify the key is correct and active, then try again.";
  }
}
// True for a browser loading this URL as a page (hard reload, typed/bookmarked
// link), false for the app's own fetch()es and other programmatic callers.
// Sec-Fetch-Mode is sent by every current browser on navigation; the Accept
// sniff is the fallback for older ones. Non-browser clients send neither (the
// MCP SDK's discovery fetch sets no Accept header at all), and this app's own
// API client (ui/src/lib/api.ts) never sets an HTML Accept either.
const isDocumentNavigation = (c: { req: { header(n: string): string | undefined } }) =>
  c.req.header("Sec-Fetch-Mode") === "navigate" ||
  (c.req.header("Accept") || "").includes("text/html");

// Narrower than isDocumentNavigation, for redirecting an API address to its
// page in the app: a top-level browser page load that carries no API
// credentials. Sec-Fetch-Dest says "document" only for the address bar, a link
// or a reload (never fetch/XHR, an iframe or a download); browsers too old to
// send it are recognised by an HTML Accept. Anything with an Authorization
// header is a program, whatever it accepts.
const isCredentialFreePageLoad = (c: { req: { header(n: string): string | undefined } }) => {
  if (c.req.header("Authorization")) return false;
  const dest = c.req.header("Sec-Fetch-Dest");
  if (dest !== undefined) return dest === "document";
  return (c.req.header("Accept") || "").includes("text/html");
};

// The SPA shell, shared by the catch-all below and the /teams guard — same
// file, same no-cache policy (index.html is unhashed and must always
// revalidate so a deploy's new bundle is picked up on next load).
const serveIndexShell = serveStatic({
  root: UI_DIR_REL,
  path: "index.html",
  onFound: (_p, c) => c.header("Cache-Control", "no-cache"),
});

// In open mode, assign the anonymous admin user to every request.
// This gives full access without requiring auth headers.
const openModeMiddleware = createMiddleware<AuthEnv>(async (c, next) => {
  const anonId = await ensureAnonymousUser();
  c.set("userId", anonId);
  c.set("nestScope", null);
  c.set("keyCapability", "write");
  await next();
});

/** Nest surfaces a named system key (CU-wdqcq0538g) never reaches, whatever
 *  its collaborator standing: people, sharing, settings, publishing,
 *  credentials and automation wiring. A system syncs content; it doesn't
 *  administer the nest (and can't confirm its own held pushes). */
const SYSTEM_DENIED_RESOURCES = new Set([
  "collaborators",
  "teams",
  "visibility",
  "settings",
  "reader-mode",
  "site",
  "grants",
  "systems",
  "headless",
  "publications",
  "branding",
  "metacognition",
  // Registering an agent mints a governed agent node (po-1186): automation.
  "agents",
  "schedules",
  "hooks",
  "env",
  "connectors",
  // Where a nest's agent @mentions are POSTed (PO-1181): automation wiring.
  "agent-webhooks",
  // Hiring an agent (PO-1201) creates webhooks, keys and metacognition
  // agents: the same automation wiring.
  "hire",
  "trace",
  "stewards",
  "archive",
  "restore",
  "push-allowlist",
  "pending-pushes",
  // Document pins (CU-wdqcq02crw) are curation and personal bookmarks — a
  // person's acts, not content a sync carries.
  "pins",
]);

/** A live view's page or one of its block frames; group 1 is the nest id. */
const VIEW_PAGE_PATH = /^\/nests\/([^/]+)\/nodes\/.+\/view\/(?:hosted|blocks\/[^/]+\/hosted)$/;
/** What an app signed in with OAuth (PO-1969) may read but never change —
 *  each one steers the nest's agents or runs them, and would outlive
 *  disconnecting the app: the standing instructions every agent loads, the
 *  nest agent, agent profiles, and a channel's watch (a scheduled agent) and
 *  approve-always (needs a person signed in in a browser, SF-8). The resource
 *  segment: /nests/:id/<it>, or /nests/:id/channels/:name/<it>. */
const APP_REFUSED_WRITES = new Set(["instructions", "nest-agent", "agent-profiles", "watch", "approve-always"]);

// Unauth GETs in key mode: allow read-only access to a specific nest
// (/nests/:id and its sub-routes) so public nests work without login.
// The bare /nests list is excluded — anon callers must not discover the
// nest inventory. Admin paths and writes still 401.
function isPublicReadEligiblePath(method: string, path: string): boolean {
  if (method !== "GET") return false;
  if (!/^\/nests\/[^/]+(\/.*)?$/.test(path)) return false;
  // The nest steward roster (/nests/:id/stewards) is admin-gated, never
  // public — keep it behind real auth. Without this, an anonymous caller on
  // an anon-owned nest (nests.user_id === ANON_USER_ID, e.g. created under a
  // previous AUTH_MODE=open run) is treated as the anon owner, so the
  // roster gate below resolves "owner" and leaks emails/roles. The
  // node-level resolve (/nests/:id/nodes/:nid/stewards) stays public so the
  // editor UI can still resolve a caller's per-node role.
  if (/^\/nests\/[^/]+\/stewards/.test(path)) return false;
  return !/\/(collaborators|visibility|settings|mcp)/.test(path);
}

/**
 * Presence of a session cookie, not its value. Kept in one place so the two
 * middlewares that ask cannot drift; extracting the id is
 * getSessionIdFromRequest's job.
 */
function hasSessionCookie(c: Context<AuthEnv>): boolean {
  return !!getSessionIdFromRequest(c);
}

/**
 * The OAuth challenge on /mcp. Runs ahead of every other auth path.
 *
 * An MCP client's first request carries no credential on purpose: it expects a
 * 401 whose WWW-Authenticate header points at the protected-resource metadata,
 * and that is the ONLY thing that starts the authorization flow. Claude does
 * not honour the header on a 200 and treats a tool-level error as a tool
 * error, so the status and the header have to be exactly this.
 *
 * Deliberately narrow:
 * - Only when a credential is entirely absent. A stale OAuth access token is
 *   answered by oauthBearer with `error="invalid_token"`, which tells the
 *   client to refresh or re-authorize; other bad credentials get the
 *   ordinary rejection.
 * - Never in open mode, where there is no credential to ask for.
 * - Never while MCP_OAUTH_ENABLED is off, so the flag-off behaviour of this
 *   endpoint is byte-identical to before.
 */
/** A nest deep link's path (`/mcp/nests/<uuid>`), the shape the route serves. */
const NEST_MCP_PATH = /^\/mcp\/nests\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The MCP path a challenge or metadata document describes. */
function mcpPathOf(path: string): string {
  const p = path.replace(/\/+$/, "");
  return NEST_MCP_PATH.test(p) ? p : "/mcp";
}

/**
 * In front of every `/mcp/*` path (the nest deep link, §5.9): anything that
 * isn't `/mcp/nests/<uuid>` is 404 before any auth, and a person who opens the
 * link in a browser lands on the nest with the Connect panel open — the same
 * rule as nestPageRedirect, ahead of the challenge.
 */
const nestMcpLinkGate = createMiddleware<AuthEnv>(async (c, next) => {
  const path = c.req.path.replace(/\/+$/, "");
  if (path === "/mcp") return next();
  if (!NEST_MCP_PATH.test(path)) return c.json({ error: "Not found" }, 404);
  if (c.req.method === "GET" && isCredentialFreePageLoad(c)) {
    const nestId = path.slice("/mcp/nests/".length);
    const link = docLink(nestId, undefined, requestBaseUrl(c.req.url));
    return c.redirect(link ? `${link}&connect=1` : `${nestWebPath(nestId)}?connect=1`, 302);
  }
  return next();
});

const mcpOAuthChallenge = createMiddleware<AuthEnv>(async (c, next) => {
  if (!config.MCP_OAUTH_ENABLED || config.AUTH_MODE === "open")
    return next();
  if (!config.PUBLIC_BASE_URL) return next();
  const hasAuth = !!c.req.header("Authorization");
  if (hasAuth || hasSessionCookie(c)) return next();
  // A nest deep link points at its own metadata document (§5.9). The same
  // answer for any UUID: it says nothing about which nests exist.
  c.header("WWW-Authenticate", mcpChallenge(config.PUBLIC_BASE_URL, undefined, mcpPathOf(c.req.path)));
  return c.json(
    {
      error: "Authentication required — authorize this client to continue.",
      code: "missing_credentials",
    },
    401,
  );
});

/** Our OAuth access tokens are 64 hex chars and share no prefix with cnst_
 *  keys or the dotted JWT tickets. null = not one of ours. */
function oauthAccessToken(c: Context<AuthEnv>): string | null {
  const header = c.req.header("Authorization") || "";
  if (!header.startsWith("Bearer ")) return null;
  const token = header.slice("Bearer ".length);
  return /^[0-9a-f]{64}$/.test(token) ? token : null;
}

/** 403 insufficient_scope (RFC 6750 §3.1) for an app whose grant lacks
 *  `scope`, pointing at the REST resource's metadata when there is a base URL. */
function insufficientScope(c: Context<AuthEnv>, scope: string, error: string) {
  const base = config.PUBLIC_BASE_URL.replace(/\/+$/, "");
  c.header(
    "WWW-Authenticate",
    `Bearer error="insufficient_scope", scope="${scope}"` +
      (base ? `, resource_metadata="${base}/.well-known/oauth-protected-resource"` : ""),
  );
  return c.json({ error, code: "insufficient_scope" }, 403);
}

/** The metadata a refused token is pointed at: the REST API's own document on
 *  /nests and /me/stream (not a nest's MCP transport), else the MCP one. */
function challengePathOf(path: string): string {
  const rest = /^\/(nests(\/|$)|me\/stream$)/.test(path) && !/^\/nests\/[^/]+\/mcp\/?$/.test(path);
  return rest ? "" : mcpPathOf(path);
}

/** Requests per minute one app may make for one person on REST (SF-12). */
const OAUTH_REST_RATE_LIMIT = { max: 1000, windowMs: 60_000 };
export const OAUTH_NEST_LIMITED = "This connection is limited to one nest.";

/**
 * Accept an access token this server issued, for the audiences this mount
 * serves (RFC 8707; PO-1969), and resolve it to its user.
 *
 * A credential that is not 64 hex goes to `fallThrough` untouched, so `cnst_`
 * keys, MCP tickets and cookies keep working exactly as before. A 64-hex token
 * DECIDES: the cookie riding along is never consulted, and a token that does
 * not resolve, or was minted for another audience, is a 401 with
 * `error="invalid_token"` — never a fall back to the cookie (SF-4).
 *
 * - MCP audience (`/mcp`, `/index`): the person, person-wide, narrowed by
 *   oauthScope at tool dispatch.
 * - REST audience (`/nests/*`, `/index`, `/me/stream`): the person, with the
 *   key capability its scope gives (nests:read → the read-only key gate), a
 *   nest-bound token fenced by the nest-key allowlist (nestKeyVerdict), a
 *   per-app rate limit, and "via <app>" attribution. Never a browser session:
 *   principalKind and apiKeyId stay unset, so session-only acts refuse it
 *   (SF-8).
 */
function oauthBearer(accepts: ReadonlyArray<Audience["kind"]>, fallThrough: MiddlewareHandler<AuthEnv>) {
  return createMiddleware<AuthEnv>(async (c, next) => {
    if (!config.MCP_OAUTH_ENABLED) return fallThrough(c, next);
    const token = oauthAccessToken(c);
    if (!token) return fallThrough(c, next);

    // Stale, revoked, foreign or wrong-audience: the challenge, so the client
    // refreshes or re-authorizes (MCP authorization spec; RFC 6750 §3.1).
    const refuse = (error: string) => {
      if (config.PUBLIC_BASE_URL)
        c.header("WWW-Authenticate", mcpChallenge(config.PUBLIC_BASE_URL, "invalid_token", challengePathOf(c.req.path)));
      return c.json({ error, code: "invalid_token" }, 401);
    };
    const grant = await resolveAccessToken(token);
    if (!grant) return refuse("This connection has expired or was revoked — reconnect to continue.");
    const audience = audienceOf(grant.resource, config.PUBLIC_BASE_URL);
    if (!audience || !accepts.includes(audience.kind))
      return refuse(
        audience?.kind === "mcp" && accepts.includes("rest")
          ? "This token is for /mcp. Ask for the REST resource."
          : audience?.kind === "rest"
            ? "This token is for the REST API, not MCP. Ask for the /mcp resource."
            : "This token was not issued for this endpoint.",
      );

    const scopes = grant.scope.split(" ").filter(Boolean);
    c.set("userId", grant.userId);
    // What the person actually consented to — a consent screen that says
    // "read" while writes still work is a lie.
    c.set("oauthScope", scopes);
    if (audience.kind === "mcp") {
      // An MCP app reaches nests as the person is in them, never through the
      // admin override (SF-10), in every tool. REST applies it per route at
      // the nest gate, so an admin's app keeps nest metadata there (EX-7).
      markOAuthAppUser(grant.userId);
      // MCP grants are person-wide (a deep link only points the client at a
      // nest) and narrowed by oauthScope at tool dispatch, not a capability.
      c.set("nestScope", null);
      c.set("keyCapability", "write");
      return next();
    }

    // REST needs nests:read or nests:write; a grant of offline_access alone
    // reads nothing (RV-4).
    if (!scopes.includes(SCOPE_READ) && !scopes.includes(SCOPE_WRITE))
      return insufficientScope(c, SCOPE_READ, "This app was not given access to your nests. Reconnect it with nests:read.");
    // Per process: the limiter is an in-memory Map, so N instances behind a
    // load balancer allow up to N × the limit. Enforce a global cap at the proxy.
    const bucket = `oauth-rest:${grant.userId}:${grant.clientId}`;
    if (!tryConsume(bucket, OAUTH_REST_RATE_LIMIT)) {
      c.header("Retry-After", String(retryAfterSeconds(bucket, OAUTH_REST_RATE_LIMIT)));
      return c.json({ error: "Too many requests from this app. Retry later.", code: "rate_limited" }, 429);
    }
    // A nest-bound token is a nest key in everything but its shape: the same
    // allowlist, so the nest-level routes (create, rename, delete, the list)
    // are fenced before any route sees them (SF-1). One addition: the
    // document stream, which narrows itself to the token's nest.
    if (
      audience.nestId &&
      c.req.path !== "/me/stream" &&
      !nestKeyVerdict(c.req.method, c.req.path, audience.nestId).allowed
    )
      return c.json({ error: OAUTH_NEST_LIMITED, code: NEST_SCOPED_KEY_CODE }, 403);
    c.set("nestScope", audience.nestId);
    c.set("keyCapability", scopes.includes(SCOPE_WRITE) ? "write" : "read");
    // Who did it, in the trace and the version history (SF-9). The name is the
    // client's own choice, so the client id rides along, and a name claiming
    // to be ContextNest/PromptOwl is marked unverified (as on the consent page).
    c.set("apiKeyLabel", appAttribution(grant.clientName, grant.clientId));
    return next();
  });
}

const flexAuthMiddleware = createMiddleware<AuthEnv>(async (c, proceed) => {
  const signedIn = startPhase("auth");
  const next = () => {
    signedIn();
    return proceed();
  };
  const hasBearer = c.req.header("Authorization")?.startsWith("Bearer cnst_");
  if (hasBearer || hasSessionCookie(c)) {
    return authMiddleware(c, next);
  }

  if (config.AUTH_MODE === "open") {
    const anonId = await ensureAnonymousUser();
    c.set("userId", anonId);
    c.set("nestScope", null);
    c.set("keyCapability", "write");
    return next();
  }

  if (isPublicReadEligiblePath(c.req.method, c.req.path)) {
    const anonId = await ensureAnonymousUser();
    // A live view's page and frames, on a nest that isn't public, ask an
    // anonymous caller to sign in (Tracker 0 EX-70) instead of the not-found
    // the nest gate would give. A public nest's views stay open to everyone.
    const viewNest = VIEW_PAGE_PATH.exec(c.req.path)?.[1];
    if (viewNest && (await resolveNestAccess(viewNest, anonId)).visibility !== "public") {
      return c.json(
        { error: "Authentication required — sign in or provide an API key.", code: "missing_credentials" },
        401,
      );
    }
    c.set("userId", anonId);
    c.set("nestScope", null);
    c.set("keyCapability", "write");
    return next();
  }

  // Same shape as authMiddleware's own missing_credentials fallback (below) —
  // this is the far more common path there: no Authorization header and no
  // session cookie at all, vs. authMiddleware's narrower "had a cnst_-shaped
  // credential that didn't validate" case.
  return c.json(
    { error: "Authentication required — sign in or provide an API key.", code: "missing_credentials" },
    401,
  );
});

// MCP bearer tickets — /index and /mcp additionally accept a short-lived HS256
// service ticket, minted either by the official PromptOwl deployment (the
// shared OFFICIAL_COMMUNITY_SSO_SECRET the /auth/sso login flow trusts) or by
// this server's own SSO token-exchange (MCP_SIGNING_SECRET). Either secret
// verifies — see the constant-time loop below. Distinctions from a login ticket: `scope: "mcp"` is
// REQUIRED here (a leaked one-time SSO login ticket can't double as a bearer
// credential) and there's no jti (this ticket can't be redeemed for a login
// session). The user is resolved by email and must ALREADY exist — native
// access never auto-provisions; PromptOwl relies on that to only auto-connect
// users who hold accounts on both sides. Non-JWT bearers (cnst_ keys),
// cookies, and open mode fall through to flexAuthMiddleware unchanged.
/** Path segments under /nests, e.g. "/nests/abc/mcp" → ["abc", "mcp"]. Shared
 *  by the ticket-eligibility gate and the access-control gate so their view of
 *  the route can't silently drift (the ticket allowlist must always describe
 *  the same paths the access boundary enforces). */
function nestPathParts(path: string): string[] {
  return path.replace(/^\/nests\//, "").split("/").filter(Boolean);
}

const flexAuthWithPromptowlTicket = createMiddleware<AuthEnv>(
  async (c, next) => {
    const header = c.req.header("Authorization") || "";
    const token = header.startsWith("Bearer ")
      ? header.slice("Bearer ".length)
      : "";
    // An MCP bearer may be signed by PromptOwl (the shared official secret) OR,
    // on a self-hosted deployment, by this server's own MCP_SIGNING_SECRET (the
    // key the SSO token-exchange mints with). Accept a ticket that verifies
    // under EITHER — each attempt is an independent constant-time HMAC check,
    // and a ticket matching neither is rejected. Order is irrelevant: a forged
    // token fails both; a genuine one matches exactly the secret that signed it.
    const secrets = mcpTicketSecrets();
    const looksLikeJwt =
      !!token && !token.startsWith("cnst_") && token.split(".").length === 3;
    if (!looksLikeJwt || secrets.length === 0) {
      return flexAuthMiddleware(c, next);
    }

    // Verification (either secret, expiry code, scope:"mcp", no jti,
    // audience, existing person) lives in auth/mcp-ticket.ts, shared with
    // POST /auth/keys/exchange so the two ticket consumers can't drift.
    const resolved = await resolveMcpTicketUser(token, secrets);
    if (!resolved.ok) {
      return c.json(
        resolved.code ? { error: resolved.error, code: resolved.code } : { error: resolved.error },
        resolved.status,
      );
    }
    const { claims, sub } = resolved;

    c.set("userId", resolved.userId);
    c.set("nestScope", null);
    // PromptOwl service tickets act as the full user (never read-only).
    c.set("keyCapability", "write");
    // Shared agent driven by someone else: label held pushes with who asked.
    const act = typeof claims.act === "string" ? claims.act.trim() : "";
    if (isValidTicketSub(act) && act.toLowerCase() !== sub.toLowerCase()) {
      c.set("apiKeyLabel", `${act} via ${sub}'s agent`);
    }
    // Round 9 (R5-M1): an agent acting as a sealed-nest owner is a sign-in they
    // hear about (once per 24 h, at once for a new agent identity).
    {
      const cl = claims as unknown as Record<string, unknown>;
      const client = [act, cl.azp, cl.client_id, cl.iss].filter((v) => typeof v === "string" && v).join("|");
      signInAlertSoon(resolved.userId, "agent", { client });
    }
    return next();
  },
);

/**
 * The review actions on a document that the nest middleware admits at read
 * tier — POST /nests/:id/nodes/<node id…>/<action> — because a reviewer steward
 * may hold only read collaborator access. Each handler decides who may act
 * (canUserApprove, the submitter, canDecideExternalEdit). The external-edit
 * decisions end in approve/reject too. Adding a name here loosens a route:
 * its handler must check the caller itself.
 */
const STEWARD_NODE_ACTIONS = new Set([
  "approve",
  "approve-with-edits",
  "reject",
  "submit-review",
  "cancel-review",
  // Archive is a steward's call like approving (PO-1527): the handler's
  // canArchiveNode gates it, so a read-access reviewer must get that far.
  "archive",
  "unarchive",
]);

export function createApp(): Hono<AuthEnv> {
  // LinearRouter, not the default SmartRouter — parity with upstream
  // development (bb96ca8), which hit the same bug class this branch fixed
  // structurally: greedy `/:nodeId{.+}` params vs suffix routes. SmartRouter
  // picks RegExpRouter (catch-all shadows suffix routes) or, when any route
  // pattern is unsupported, silently falls back to TrieRouter (suffix routes
  // dead for ids nested 3+ segments). LinearRouter matches in registration
  // order with per-route backtracking, so mount order = specificity order and
  // both failure modes disappear. Route count is small; the scan is cheap.
  const app = new Hono<AuthEnv>({ router: new LinearRouter() });

  // Prometheus metrics (METRICS_ENABLED). First, so every request is timed;
  // loaded only when on, so a default server never imports prom-client.
  if (config.METRICS_ENABLED) {
    const metrics = import("./ops/metrics.js");
    app.use("*", async (c, next) => (await metrics).httpMetrics(c, next));
    app.get("/metrics", async (c) => (await metrics).metricsHandler(c));
  }

  // Hono request logger disabled — keep terminal clean. Re-enable by
  // restoring `app.use("*", logger())` if request tracing is needed.
  // CORS allowlist — see config.CORS_ORIGINS. In key mode we default to a
  // locked-down localhost-only list and set credentials:true so Bearer
  // tokens work. In open mode there are no credentials to exfiltrate, so
  // "*" is acceptable.
  const corsOrigins = config.CORS_ORIGINS;
  // Apps signed in with OAuth (PO-1969 SF-4) call the REST API from their own
  // origin with a bearer token. That origin is answered by a separate,
  // bearer-only policy: only the REST paths, only an origin some registered
  // client redirects to, and never with credentials — so the person's cookie
  // is never readable cross-origin, and no app origin ever has to be added to
  // CORS_ORIGINS (which grants credentialed access to everything).
  app.use("*", async (c, next) => {
    const origin = c.req.header("Origin");
    if (
      !origin ||
      !config.MCP_OAUTH_ENABLED ||
      corsOrigins === "*" ||
      corsOrigins.includes(origin) ||
      origin === config.PUBLIC_BASE_URL.replace(/\/+$/, "") ||
      !/^\/(nests(\/|$)|index$|me\/stream$)/.test(c.req.path) ||
      !(await isRegisteredClientOrigin(origin))
    )
      return next();
    const allow = (h: Headers) => {
      h.set("Access-Control-Allow-Origin", origin);
      h.delete("Access-Control-Allow-Credentials");
      h.append("Vary", "Origin");
    };
    if (c.req.method === "OPTIONS" && c.req.header("Access-Control-Request-Method")) {
      const res = new Response(null, { status: 204 });
      allow(res.headers);
      res.headers.set("Access-Control-Allow-Methods", "GET, HEAD, POST, PUT, PATCH, DELETE");
      res.headers.set("Access-Control-Allow-Headers", "Authorization, Content-Type, Range, If-Range");
      res.headers.set("Access-Control-Max-Age", "600");
      return res;
    }
    await next();
    allow(c.res.headers);
    c.res.headers.set("Access-Control-Expose-Headers", "WWW-Authenticate, Content-Range, Accept-Ranges, Retry-After, ETag");
  });
  app.use(
    "*",
    corsOrigins === "*"
      ? cors({ origin: "*" })
      : cors({ origin: corsOrigins, credentials: true }),
  );

  // Pricing spec v21: a role change that raises someone's billed class needs
  // explicit confirmation; apps and scripts give it with this header.
  app.use("*", (c, next) => withSeatLock(() => billingConfirmed.run(c.req.header("X-Confirm-Billing") === "true", next)));
  // Where the time went (po-1998). Not on a refusal: its timings could hint
  // that something the caller may not see exists.
  app.use("*", (c, next) =>
    runWithServerTiming(async () => {
      await next();
      const timing = c.res.status < 400 && !c.req.path.startsWith("/assets/") ? serverTimingHeader() : null;
      if (timing) c.header("Server-Timing", timing);
    }),
  );
  // One access lookup per (nest, user) per request (PO-2025).
  app.use("*", (_c, next) => runWithRequestCache(next));

  // Clickjacking guard — only the origins in config.FRAME_ANCESTORS may frame
  // this server. CORS does not cover this: it governs who may *read* our
  // responses, not who may *embed* us, so without this any site could iframe
  // the UI invisibly and harvest a signed-in operator's clicks.
  //
  // Appended rather than assigned, because artifact responses already ship
  // their own strict CSP (see shared/artifact-sandbox.ts) — overwriting it
  // would drop the sandbox that keeps attacker-authored artifact HTML off the
  // session. Skipped entirely when a handler set frame-ancestors itself.
  const frameAncestors = `frame-ancestors ${config.FRAME_ANCESTORS}`;
  app.use("*", async (c, next) => {
    await next();
    const existing = c.res.headers.get("Content-Security-Policy");
    const merged = mergeFrameAncestors(existing, frameAncestors);
    if (merged !== existing) c.header("Content-Security-Policy", merged);
  });

  // Request body size cap — prevents DoS via giant POST payloads before
  // a handler ever gets to parse JSON. Only applies when Content-Length
  // is declared; streamed bodies fall through (uncommon on this API).
  // The asset-upload route gets a higher ceiling (video uploads, per-type
  // caps enforced in the handler), and so does the PDF upload route (up to
  // PDF_MAX_MB, enforced again in its handler) — the global cap is untouched.
  const ASSET_UPLOAD_PATH = /^\/nests\/[^/]+\/assets\/?$/;
  app.use("*", async (c, next) => {
    const lenStr = c.req.header("Content-Length");
    if (lenStr) {
      const len = parseInt(lenStr, 10);
      const isPost = c.req.method === "POST";
      const isPdf = isPost && PDF_UPLOAD_PATH.test(c.req.path);
      const isOffice = isPost && OFFICE_UPLOAD_PATH.test(c.req.path);
      const cap =
        isPost && ASSET_UPLOAD_PATH.test(c.req.path)
          ? Math.max(config.MAX_BODY_BYTES, ASSET_MAX_REQUEST_BYTES)
          : isPdf
            ? Math.max(config.MAX_BODY_BYTES, pdfMaxRequestBytes())
            : isOffice
              ? Math.max(config.MAX_BODY_BYTES, officeMaxRequestBytes())
              : config.MAX_BODY_BYTES;
      if (Number.isFinite(len) && len > cap) {
        return c.json(
          {
            // A PDF or Office file gets the same message as its route's own gates.
            error: isPdf
              ? pdfTooLargeMessage(len)
              : isOffice
                ? officeTooLargeMessage(len)
                : `Request body too large (${len} bytes, max ${cap})`,
          },
          413,
        );
      }
    }
    return next();
  });

  // Activity trace — one row per API request (MCP tool calls log separately
  // in mcp/routes.ts with the tool name). Registered before the routes so it
  // wraps everything; userId is read AFTER next() because the per-group auth
  // middleware sets it downstream. Static assets, the SPA shell, and /health
  // are noise, not activity — skipped.
  app.use("*", async (c, next) => {
    const path = c.req.path;
    const traced =
      /^\/(nests|auth|admin|stats|license|index|mcp)(\/|$)/.test(path) &&
      !path.endsWith("/mcp"); // MCP transport rows come from the tool logger
    const started = Date.now();
    await next();
    if (!traced) return;
    void logTraceEvent({
      kind: "api",
      method: c.req.method,
      path,
      nestId: /^\/nests\/([^/]+)/.exec(path)?.[1] ?? null,
      userId: c.get("userId") ?? null,
      status: c.res.status,
      durationMs: Date.now() - started,
      // The request's `client` block (§9.4), else what the transport knows
      // (the API key's label): a keyed REST read is attributed, so the
      // onboarding connect proof can count it. A browser session stays unattributed.
      client: readClient(c),
    });
  });

  // Nest-scoped API keys are deny-by-default outside their nest. Registered
  // ahead of every route (and every route's own auth) so a route added later
  // is closed to nest keys until it is allowlisted on purpose — see
  // auth/nest-scope-guard.ts for what a nest key may reach.
  // A docs domain (verified custom domain or DOCS_SITES) is entirely its docs
  // site — answered before any key guard or app route sees it (CU-wdqcq05jhm).
  app.use("*", docsDomainMiddleware);

  app.use("*", nestScopedKeyGuard);

  // Health check (public)
  app.get("/health", (c) => {
    const oidcReady = isOidcReady();
    return c.json({
      status: isSuspended() ? "suspended" : "ok",
      service: "contextnest-community",
      version: SERVICE_VERSION,
      auth_mode: config.AUTH_MODE,
      // Lets a client know this server can run the OAuth flow before it tries.
      mcp_oauth_enabled: config.MCP_OAUTH_ENABLED,
      logo_url: config.LOGO_URL,
      // The server's display name (Settings → Community name), or null. Public
      // like the logo: the All nests page is headed with it (PO-1642).
      community_name: config.COMMUNITY_NAME,
      // Presence only, never the value: lets the UI stop prompting for a
      // runner key once runs have a credential (own key or PromptOwl's).
      runner_key_configured: !!resolveModelCredential(),
      // PO-1633: when nothing resolves, the one sentence every surface shows
      // (Hootie's panel, Settings, agent runs). null once a credential does.
      model_key_reason: resolveModelCredential() ? null : noModelKeyReason(hasEntitlement("byok")),
      // Presence only: the publish dialog hides the email/invite gates when
      // this server cannot send mail, because their only way in is a mailed link.
      email_configured: isEmailConfigured(),
      // The share dialog's daily-limit notice names the sharer's welcome cap.
      welcome_emails_per_sharer_day: config.WELCOME_EMAILS_PER_SHARER_DAY,
      // Who may create nests (admins | everyone) — the Nests page hides the
      // create buttons from non-admins when it's admins-only.
      nest_creation: config.NEST_CREATION,
      // Who may widen a nest to public / org (owners | admins) — the
      // visibility pickers disable an admins-only tier for everyone else.
      nest_public_visibility: config.NEST_PUBLIC_VISIBILITY,
      nest_org_visibility: config.NEST_ORG_VISIBILITY,
      // Product analytics for the SPA. The PostHog project key is a public
      // client key, but it only ships while usage telemetry is on — one switch
      // covers everything this server sends outward.
      posthog_key: config.TELEMETRY_ENABLED ? config.POSTHOG_KEY || null : null,
      posthog_host: config.POSTHOG_HOST,
      promptowl_sign_in_gate: config.PROMPTOWL_SIGN_IN_GATE,
      // Manual (email/password) sign-in mode (open | invite-only | disabled).
      // The login page reads this to show/hide the credential form, and to
      // switch the Register link to an "activate invite" affordance.
      manual_sign_in: config.MANUAL_SIGN_IN,
      // OIDC SSO — true only when enabled AND fully configured, so the login
      // page never shows a button that would bounce with an error. The issuer
      // is exposed (when live) so the client can label the button by IdP
      // (login.microsoftonline.com → Microsoft, accounts.google.com → Google).
      oidc_enabled: oidcReady,
      ...(oidcReady && { oidc_issuer: config.OIDC_ISSUER }),
      // "Sign in with Google" via PromptOwl: the button sends the browser to
      // PromptOwl's community-sso route, which signs the user in (Google
      // creates the PromptOwl account) and returns a ticket to GET /auth/sso.
      // Live only when this server can verify that ticket.
      ...(ssoCandidates().length > 0 && {
        promptowl_google_url: `${config.PROMPTOWL_API_URL.replace(/\/$/, "")}/api/auth/community-sso?provider=google`,
      }),
      // Public feature flags the SPA needs before auth to decide what to
      // render. Mirrors the server-side route gate so UI and API agree:
      // flag off → the plane's routes 404 AND its UI stays hidden.
      workflow_plane_enabled: config.FEATURE_WORKFLOW_PLANE,
      // The Graph view's context pull replay (po-1252): GET /nests/:id/pulls
      // and MCP context_pull_log. Presence tells the e2e suite this server
      // ships it.
      pull_replay: true,
      // Import teams from PromptOwl (default OFF). Off → /teams/promptowl 404s
      // and the UI hides the PromptOwl Teams panel.
      promptowl_teams_enabled: config.PROMPTOWL_TEAMS_ENABLED,
      // Content-type toggles (default ON). The editor's type picker mirrors
      // these so a disabled type disappears from creation exactly when the
      // API would refuse it — existing nodes of the type stay readable.
      type_artifact_enabled: config.TYPE_ARTIFACT_ENABLED,
      type_table_enabled: config.TYPE_TABLE_ENABLED,
      // Project-board tasks — on once the engine knows the type (see
      // ACCEPTED_NODE_TYPES). Off → the board's "+ Add task" makes documents.
      type_task_enabled: ACCEPTED_NODE_TYPES.has("task"),
      type_view_enabled: ACCEPTED_NODE_TYPES.has("view"),
      // Hootie in the nest (default OFF — admins opt in). Off → POST
      // /nests/:id/chat 404s and the UI hides the launcher. Whether it can
      // actually answer is runner_key_configured above — the UI shows the
      // launcher whenever the feature is on and explains the missing key,
      // rather than hiding it.
      hootie_enabled: config.HOOTIE_ENABLED,
      // Metacognition agents (default OFF; needs the workflow plane too). Off →
      // /nests/:id/metacognition 404s and the Workflows view hides its tab.
      metacognition_enabled: config.FEATURE_WORKFLOW_PLANE && config.FEATURE_METACOGNITION,
      // Surfaces (Slack → nest; needs the plane and metacognition, never in
      // open mode). Off → /surfaces/* 404s and the Control room page hides.
      surfaces_enabled: surfacesEnabled(),
      // Experimental features, one key each (default OFF; superadmin switches
      // under Settings → Features). Off → the feature's routes 404 and the UI
      // renders none of it. Add new experimental switches as keys here.
      experimental: {
        doc_pins: config.EXPERIMENTAL_DOC_PINS,
        doc_stream: config.EXPERIMENTAL_DOC_STREAM,
        agent_stream: config.EXPERIMENTAL_AGENT_STREAM,
      },
      // The team chat harness (PO-1197; TEAM_CHAT_ENABLED, superadmin
      // `team_chat_enabled`). `experimental.agent_stream` above is its alias.
      team_chat: config.TEAM_CHAT_ENABLED,
      // The identity every surface shows: the admin's custom name/logo/
      // colour/greeting on an enterprise licence, the default Hootie
      // otherwise (enforced here, not in the client). Public: the launcher
      // renders before sign-in, and none of it is secret.
      // The navigation rail's color (PO-1430): the admin's hex, or null for
      // the built-in navy. Public: the rail renders before sign-in too.
      nav_color: navColor(),
      hootie_brand: effectiveHootieBrand(),
      hootie_branding_available: hootieBrandingAvailable(),
      // Own model key / gateway allowed (licence feature byok, Enterprise).
      byok_available: hasEntitlement("byok"),
      // This server hosts several organizations (PromptOwl-hosted) rather than
      // one. The visibility picker words 'Organization' and 'Public' by it and
      // confirms before 'org'; the server enforces the same in
      // PATCH /nests/:id/visibility.
      shared_deployment: config.SHARED_DEPLOYMENT,
      // Sub-agent runs gate its own recursion surface separately (env-only,
      // must clear a security review — NOT a UI toggle). Exposed read-only so
      // the Runs page shows the "spawn sub-agent" option only when it's live.
      subagent_runs_enabled: config.FEATURE_SUBAGENT_RUNS,
      // Recursion bounds (env-overridable in config.ts). Exposed so the Runs
      // page validates a spawn against the SERVER's real caps instead of
      // duplicating the defaults — an operator raising/lowering these stays
      // in sync with the picker's grey-outs.
      subagent_max_depth: config.SUBAGENT_MAX_DEPTH,
      subagent_max_children: config.SUBAGENT_MAX_CHILDREN,
      ...(isSuspended() && { suspended_reason: getSuspensionReason() }),
    });
  });

  // Kubernetes-style probes (public). Liveness is "the process answers";
  // readiness also needs the database and nest storage, so an outage takes the
  // pod out of rotation without restarting it.
  app.get("/livez", (c) => c.json({ status: "ok" }));
  app.get("/readyz", async (c) => {
    const { readiness } = await import("./ops/status.js");
    const { ready, checks } = await readiness();
    return c.json({ status: ready ? "ok" : "unavailable", checks }, ready ? 200 : 503);
  });

  // Admin-features gate: teammate management is blocked until a valid
  // license is installed, unless the server is within the Free tier.
  // Login/register/device/promptowl/admin-status stay public so users can
  // sign in and reach the setup flow.
  app.use("/auth/invite", async (c, next) => {
    if (!getCurrentLicense()?.valid && !(await withinFreeTier())) {
      return c.json(
        {
          error: "License required",
          reason: FREE_TIER_EXCEEDED_MESSAGE,
        },
        503,
      );
    }
    return next();
  });
  app.use("/auth/teammates", async (c, next) => {
    if (!getCurrentLicense()?.valid && !(await withinFreeTier())) {
      return c.json(
        {
          error: "License required",
          reason: FREE_TIER_EXCEEDED_MESSAGE,
        },
        503,
      );
    }
    return next();
  });

  // Auth routes (always available — admin can create keys even in open mode)
  app.route("/auth", authRoutes);

  // ─── License setup endpoints (public — needed before unlock) ──────────
  // Public, so it says nothing about WHY a license lapsed (trial ended,
  // deactivated…) — that is between PromptOwl and the admin, on
  // GET /admin/license. `setup_required` is true only for a server that has
  // never been licensed; a workspace whose license lapsed stays usable
  // read-only instead of dropping everyone onto the activation screen.
  app.get("/license/status", (c) => {
    const lic = getCurrentLicense();
    return c.json({
      valid: !!lic?.valid,
      tier: lic?.tier || "none",
      org: lic?.org || null,
      owner_email: lic?.ownerEmail || null,
      suspended: !!lic?.suspended,
      suspended_reason: lic?.suspendedReason || null,
      limits: lic?.limits || null,
      setup_required: !lic?.valid && !getLicenseOwnerEmail(),
      // Out of PromptOwl credits (PO-1865). No balance or links: this is public.
      ai_paused: getCreditState()?.state === "out",
    });
  });

  // License detail for the people who can act on it — server admins and the
  // key's owner (even once it lapsed): the Settings → License tab and the
  // admin banner, including the live seat count.
  app.use("/admin/license", flexAuthMiddleware);
  app.get("/admin/license", async (c) => {
    if (!(await canSeeLicenseDetail(c.get("userId"))))
      return c.json({ error: "Only the server admin can view this." }, 403);
    const lic = getCurrentLicense();
    const ent = getEntitlement();
    const licensed = ent.maxUsers;
    const billed = await countBilled();
    const used = billed.users;
    const isOwner = await isLicenseOwnerUser(c.get("userId"));
    return c.json({
      plan: ent.plan,
      max_account_owners: ent.maxAccountOwners,
      valid: !!lic?.valid,
      tier: lic?.tier || "none",
      org: lic?.org || null,
      owner_email: lic?.ownerEmail || null,
      suspended: !!lic?.suspended,
      suspended_reason: lic?.suspendedReason || null,
      ...licenseTerms(lic),
      seats: {
        licensed,
        used,
        over_limit: licensed != null && used > licensed,
        at_limit: licensed != null && used >= licensed,
      },
      // Consecutive rejections PromptOwl has sent that haven't been acted on
      // yet (3 drop the license) — the "we're checking your license" banner.
      pending_rejections: getPendingRejections(),
      // Set while PromptOwl has been unreachable past the 24h offline limit
      // (the last good check); the server is read-only until it answers.
      offline_since: getOfflineLock(),
      last_checked_at: getLastLicenseCheck(),
      // Own model keys / LLM gateway (licence feature byok), for the License tab.
      byok: hasEntitlement("byok"),
      // The billing links below open PromptOwl as whoever is signed in there,
      // so only the key's owner gets them. A server admin who is not the owner
      // gets a read-only view (PO-1865, PO-1867, PO-1871).
      // PromptOwl's page for this key (plan, Upgrade); ?key= is the last 4 only.
      manage_url:
        isOwner && config.PROMPTOWL_KEY
          ? `${config.PROMPTOWL_API_URL.replace(/\/$/, "")}/community-license?key=${config.PROMPTOWL_KEY.slice(-4)}`
          : null,
      // Free or trial: "Upgrade to Self-Hosted" / "Buy seats" opens the checkout for this key (PO-1869 EX-3).
      upgrade_url:
        isOwner && config.PROMPTOWL_KEY && (ent.plan === "free" || ent.plan === "trial")
          ? `${config.PROMPTOWL_API_URL.replace(/\/$/, "")}/community-license?plan=self-hosted&key=${config.PROMPTOWL_KEY.slice(-4)}`
          : null,
      // The key owner's PromptOwl credits (PO-1865, PO-1871): balance, auto top-up, links.
      credits: (() => {
        const c = getCreditState();
        if (!c || isOwner) return c;
        const { top_up_url: _t, manage_billing_url: _m, fix_payment_url: _f, ...rest } = c;
        return rest;
      })(),
      // Credit warnings and "Change on PromptOwl" are the key owner's (PO-1865 EX-5).
      is_owner: isOwner,
      auto_top_up_url: isOwner && getCreditState() ? `${config.PROMPTOWL_API_URL.replace(/\/$/, "")}/credits?autotopup=1` : null,
    });
  });

  // Installing the FIRST key is public — that's how a fresh server gets set
  // up. Once the server has a license owner, replacing the key is theirs (or
  // a server admin's) to do: a lapsed license must not let any visitor paste
  // their own key and become this server's admin.
  app.use("/license/install", async (c, next) =>
    getLicenseOwnerEmail() ? flexAuthMiddleware(c, next) : next(),
  );
  app.post("/license/install", async (c) => {
    if (getLicenseOwnerEmail() && !(await canSeeLicenseDetail(c.get("userId")))) {
      return c.json(
        { error: "Only the server admin can replace this server's license key." },
        403,
      );
    }
    let body: { key?: string };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }
    const key = body?.key?.trim();
    if (!key || !key.startsWith("pk_")) {
      return c.json(
        { error: "Invalid license key. Must start with pk_." },
        400,
      );
    }
    try {
      const info = await installLicenseKey(key);
      if (!info.valid) {
        return c.json(
          {
            valid: false,
            error: rejectedKeyMessage(info),
            ...licenseTerms(info),
          },
          400,
        );
      }
      return c.json({
        valid: true,
        tier: info.tier,
        org: info.org,
        limits: info.limits,
        // The key validated and is live now, but if it couldn't be saved to the
        // database it'll be lost on restart — surface that instead of pretending
        // the setup is durable (the old behavior silently swallowed this).
        persisted: info.persisted,
        ...(info.persisted
          ? {}
          : {
              warning: `License validated, but it could not be saved to the database (${
                info.persistError || "unknown error"
              }). It will be LOST on the next restart. Check the database connection, or provide PROMPTOWL_KEY via the container environment.`,
            }),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to install key";
      return c.json({ error: msg }, 500);
    }
  });

  // Server-admin guard shared by the /admin/* operator surfaces: open mode,
  // the license admin, or a superadmin (access.yaml ∪ DB grants).
  const serverAdminAllowed = (c: any) => serverAdminAllowedFor(c.get("userId"));

  // /admin/settings — server-wide settings the admin edits from the Settings
  // page. Each setting takes effect live (config getters read process.env) and
  // persists durably so it survives a restart. In open mode the anonymous
  // admin may edit; in key mode it's the server admin (license admin or
  // superadmin) only.
  app.use("/admin/settings", flexAuthMiddleware);
  app.use("/admin/settings/*", flexAuthMiddleware);
  // The last Slack load test report (dev only; the same line is in the server log as `[load] report`).
  app.use("/admin/load-test/*", flexAuthMiddleware);
  app.get("/admin/load-test/report", async (c) => {
    if (!(await serverAdminAllowed(c))) return c.json({ error: "Only the server admin can see this." }, 403);
    const { lastLoadReport, loadTestRunning } = await import("./surfaces/load/runner.js");
    return c.json({ allowed: config.SLACK_LOAD_TEST_ALLOWED, running: loadTestRunning(), last: lastLoadReport() });
  });
  const currentServerSettings = async () => ({
    promptowl_sign_in_gate: config.PROMPTOWL_SIGN_IN_GATE,
    manual_sign_in: config.MANUAL_SIGN_IN,
    // True while password self-registration is open alongside live SSO —
    // the Settings page shows a warning on the Manual sign-in card.
    manual_sign_in_open_with_sso: config.MANUAL_SIGN_IN_OPEN_WITH_SSO,
    community_name: config.COMMUNITY_NAME,
    logo_url: config.LOGO_URL,
    // Navigation rail color (PO-1430); "" = the default navy.
    nav_color: navColor() ?? "",
    telemetry_enabled: config.TELEMETRY_ENABLED,
    posthog_key: config.POSTHOG_KEY,
    posthog_host: config.POSTHOG_HOST,
    public_base_url: config.PUBLIC_BASE_URL,
    max_body_bytes: config.MAX_BODY_BYTES,
    workflow_plane_enabled: config.FEATURE_WORKFLOW_PLANE,
    promptowl_teams_enabled: config.PROMPTOWL_TEAMS_ENABLED,
    type_artifact_enabled: config.TYPE_ARTIFACT_ENABLED,
    type_table_enabled: config.TYPE_TABLE_ENABLED,
    type_task_enabled: ACCEPTED_NODE_TYPES.has("task"),
    type_view_enabled: ACCEPTED_NODE_TYPES.has("view"),
    hootie_enabled: config.HOOTIE_ENABLED,
    // First-run onboarding (PO-1185).
    onboarding_enabled: config.ONBOARDING_ENABLED,
    distill_enabled: config.DISTILL_ENABLED,
    surfaces_slack_self_serve: config.SURFACES_SLACK_SELF_SERVE,
    agent_webhook_internal_hosts: config.AGENT_WEBHOOK_INTERNAL_HOSTS.join(", "),
    // The model in use: the admin's pick, else the efficient default (see hootieModel).
    hootie_model: hootieModel(resolveModelCredential()),
    // Custom identity (enterprise). The stored values are returned even when
    // the licence doesn't allow them, so a lapsed licence shows what would
    // come back on renewal; `hootie_branding_available` says whether they
    // are in effect and whether edits are accepted.
    ...storedHootieSettings(),
    hootie_branding_available: hootieBrandingAvailable(),
    // Own model keys are in effect and editable only with byok.
    byok_available: hasEntitlement("byok"),
    // Own-provider keys PromptOwl holds for this licence (masked tails only).
    own_providers: hasEntitlement("byok") ? getOwnGateway()?.providers ?? {} : {},
    // The server's own model gateway (byok): URL + key used as a pair, ahead of
    // PromptOwl's gateway. The key is NEVER returned — masked tail only.
    anthropic_base_url: config.ANTHROPIC_BASE_URL,
    anthropic_api_key_masked: process.env.ANTHROPIC_API_KEY
      ? `••••${process.env.ANTHROPIC_API_KEY.slice(-4)}`
      : null,
    // Which key Hootie's calls use: own (the server's gateway) or promptowl (credits).
    model_source: resolveModelCredential()?.source ?? null,
    // PO-1633: the same sentence /health carries, null while a credential resolves.
    model_key_reason: resolveModelCredential() ? null : noModelKeyReason(hasEntitlement("byok")),
    // po-1419: an own key that fails (billing, auth, rate limit, outage) is
    // retried once on PromptOwl's gateway. Default on; it acts only when the
    // licence has a gateway (model_fallback_available).
    model_fallback_promptowl: config.MODEL_FALLBACK_PROMPTOWL,
    // PO-1654: Hootie speaks first on Home, by default.
    hootie_proactive: config.HOOTIE_PROACTIVE,
    model_fallback_available: !!getModelGateway(),
    subagent_runs_enabled: config.FEATURE_SUBAGENT_RUNS,
    metacognition_enabled: config.FEATURE_METACOGNITION,
    // Surfaces (Slack → nest). The buffer key is write-only: presence only.
    surfaces_enabled: config.FEATURE_SURFACES,
    surfaces_buffer_key_set: !!config.SURFACES_BUFFER_KEY,
    surfaces_judge_model: config.SURFACES_JUDGE_MODEL ?? "",
    surfaces_default_cap_usd: config.SURFACES_DEFAULT_CAP_MICROS ? config.SURFACES_DEFAULT_CAP_MICROS / 1_000_000 : null,
    surfaces_org_name: config.SURFACES_ORG_NAME ?? "",
    ...(await getSurfaceSettings().then((s) => ({ surfaces_quiet_minutes: s.quiet_minutes, surfaces_max_auto_judges: s.max_auto_judges }))),
    // The server's one Slack app; secrets are presence only.
    surfaces_slack_hosted_client_id: config.SURFACES_SLACK_HOSTED_CLIENT_ID ?? "",
    surfaces_slack_hosted_client_secret_set: !!config.SURFACES_SLACK_HOSTED_CLIENT_SECRET,
    surfaces_slack_hosted_signing_secret_set: !!config.SURFACES_SLACK_HOSTED_SIGNING_SECRET,
    // The GitHub App for the Distill page; the secrets are presence only.
    github_app_ready: githubEnabled(),
    github_app_id: config.GITHUB_APP_ID ?? "",
    github_app_slug: config.GITHUB_APP_SLUG ?? "",
    github_app_client_id: config.GITHUB_APP_CLIENT_ID ?? "",
    github_app_client_secret_set: !!config.GITHUB_APP_CLIENT_SECRET,
    github_app_private_key_set: !!config.GITHUB_APP_PRIVATE_KEY,
    // The Google OAuth client for Drive on the Distill page; the secret is presence only.
    google_drive_ready: driveEnabled(),
    google_drive_client_id: config.GOOGLE_DRIVE_CLIENT_ID ?? "",
    google_drive_client_secret_set: !!config.GOOGLE_DRIVE_CLIENT_SECRET,
    experimental_doc_stream_enabled: config.EXPERIMENTAL_DOC_STREAM,
    experimental_doc_pins: config.EXPERIMENTAL_DOC_PINS,
    experimental_agent_stream_enabled: config.EXPERIMENTAL_AGENT_STREAM,
    // The team chat harness (PO-1197). The agent-stream field above is its alias.
    team_chat_enabled: config.TEAM_CHAT_ENABLED,
    // Cold start story 2 (PO-1550, decision D3 PROPOSED): new public channels start with the nest agent on.
    channel_agent_default_on: config.CHANNEL_AGENT_DEFAULT_ON,
    subagent_max_depth: config.SUBAGENT_MAX_DEPTH,
    subagent_max_children: config.SUBAGENT_MAX_CHILDREN,
    trace_retention_days: config.TRACE_RETENTION_DAYS,
    // Unset shows the engine's default bound.
    import_io_concurrency: config.IMPORT_IO_CONCURRENCY ?? 32,
    message_log_retention_days: config.MESSAGE_LOG_RETENTION_DAYS,
    message_log_store_bodies: config.MESSAGE_LOG_STORE_BODIES,
    run_retention_days: config.RUN_RETENTION_DAYS,
    // OIDC SSO. The client secret is WRITE-ONLY: only its presence is
    // reported, never the value.
    oidc_enabled: config.OIDC_ENABLED,
    oidc_issuer: config.OIDC_ISSUER,
    oidc_client_id: config.OIDC_CLIENT_ID,
    oidc_client_secret_set: !!config.OIDC_CLIENT_SECRET,
    oidc_allowed_domains: config.OIDC_ALLOWED_DOMAINS.join(", "),
    oidc_auto_provision: config.OIDC_AUTO_PROVISION,
    oidc_department_tagging: config.OIDC_DEPARTMENT_TAGGING,
    // Enterprise identity providers allowed (licence feature sso). Google is on every plan.
    sso_available: hasEntitlement("sso"),
    nest_creation: config.NEST_CREATION,
    nest_public_visibility: config.NEST_PUBLIC_VISIBILITY,
    nest_org_visibility: config.NEST_ORG_VISIBILITY,
    people_suggest_all_users: config.PEOPLE_SUGGEST_ALL_USERS,
    shared_deployment: config.SHARED_DEPLOYMENT,
    mcp_oauth_enabled: config.MCP_OAUTH_ENABLED,
    // Public by design: OpenAI reads it from /.well-known/openai-apps-challenge.
    openai_apps_challenge: config.OPENAI_APPS_CHALLENGE ?? "",
    // Agent SSO / token-exchange. MCP_SIGNING_SECRET is WRITE-ONLY — only its
    // presence is reported, never the value (same discipline as the OIDC secret).
    sso_token_exchange_enabled: config.SSO_TOKEN_EXCHANGE_ENABLED,
    mcp_signing_secret_set: !!config.MCP_SIGNING_SECRET,
    mcp_token_ttl_seconds: config.MCP_TOKEN_TTL_SECONDS,
    ms_token_exchange_enabled: config.MS_TOKEN_EXCHANGE_ENABLED,
    ms_client_id: config.MS_CLIENT_ID,
    ms_tenant_id: config.MS_TENANT_ID,
    google_token_exchange_enabled: config.GOOGLE_TOKEN_EXCHANGE_ENABLED,
    google_client_id: config.GOOGLE_CLIENT_ID,
    // Live readiness (enabled AND issuer+id+secret present) — the SAVED state,
    // i.e. whether the login button is currently live. The Settings UI derives
    // its own "enabled but not configured" warning from the unsaved draft
    // instead, so this is for API consumers (and tests) rather than that badge.
    oidc_ready: isOidcReady(),
    slack_webhook_url: config.SLACK_WEBHOOK_URL ?? "",
    msteams_webhook_url: config.MSTEAMS_WEBHOOK_URL ?? "",
    email_provider: config.EMAIL_PROVIDER,
    smtp_url: config.SMTP_URL ?? "",
    ses_region: config.SES_REGION ?? "",
    ses_access_key_id: config.SES_ACCESS_KEY_ID ?? "",
    // Write-only, like the OIDC secret — presence only, never the value.
    ses_secret_access_key_set: !!config.SES_SECRET_ACCESS_KEY,
    notify_email_from: config.NOTIFY_EMAIL_FROM ?? "",
    notify_email_to: config.NOTIFY_EMAIL_TO ?? "",
  });

  app.get("/admin/settings", async (c) => {
    if (!(await serverAdminAllowed(c)))
      return c.json({ error: "Only the server admin can view this." }, 403);
    return c.json(await currentServerSettings());
  });

  // Private channels' own nests (PO-1555, D-N1 PROPOSED): a server admin
  // sees each one's name and size, when it was made and whether a member
  // sync is pending. Never titles, members or content; they cannot open it.
  app.use("/admin/chat-nests", flexAuthMiddleware);
  app.get("/admin/chat-nests", async (c) => {
    if (!(await serverAdminAllowed(c)))
      return c.json({ error: "Only the server admin can view this." }, 403);
    const { adminChatNests } = await import("./chat/chat-nests.js");
    return c.json({ nests: await adminChatNests() });
  });

  // Newer release on npm, and the command that updates this install.
  app.use("/admin/update-status", flexAuthMiddleware);
  app.get("/admin/update-status", async (c) => {
    if (!(await serverAdminAllowed(c)))
      return c.json({ error: "Only the server admin can view this." }, 403);
    const { updateStatus } = await import("./ops/update-check.js");
    return c.json(updateStatus());
  });

  // Models the current credential can reach — the Hootie model picker. On the
  // PromptOwl gateway that is PromptOwl's team catalog (team model names); on
  // an own key (byok), whatever that key's provider/gateway lists. With byok,
  // the licence's own-provider models are added and named in `own_models`.
  app.use("/admin/models", flexAuthMiddleware);
  app.get("/admin/models", async (c) => {
    if (!(await serverAdminAllowed(c)))
      return c.json({ error: "Only the server admin can view this." }, 403);
    // With a nest, what that nest's calls can reach: its own key comes first.
    const forNest = c.req.query("nest_id");
    const credential = resolveModelCredential(forNest ? await storedEnvValues(forNest) : {});
    const current = hootieModel(credential);
    // On the server's own gateway every call stays there, so PromptOwl-held
    // own-provider models aren't offered.
    const own = hasEntitlement("byok") && credential?.source !== "own" ? getOwnGateway()?.models ?? [] : [];
    // `providers`: name → provider, read before PromptOwl's prefix comes off,
    // so the picker can group the list (OpenAI, Anthropic, …).
    const reply = (ids: string[], names: string[], extra: Record<string, unknown> = {}) => {
      const providers: Record<string, string> = {};
      names.forEach((n, i) => (providers[n] = modelProvider(ids[i])));
      for (const m of own) providers[m] = modelProvider(m);
      return c.json({
        models: [...new Set([...names, ...own])].sort(),
        current,
        source: credential?.source ?? null,
        providers,
        ...(own.length ? { own_models: own } : {}),
        ...extra,
      });
    };
    if (!credential) return reply([], []);
    try {
      const ids = await listCredentialModels(credential);
      // People pick plain names; PromptOwl's instance prefix is added per call.
      return reply(ids, credential.source === "promptowl" ? ids.map(bareModelName) : ids);
    } catch (err) {
      console.warn("[admin/models] could not list models:", err instanceof Error ? err.message : err);
      return reply([], [], { error: "Could not list models right now." });
    }
  });

  // Send a test notification to the saved Slack/Teams webhook so the admin can
  // confirm the connector works without waiting for a real governance event.
  app.post("/admin/settings/test-notification", async (c) => {
    if (!(await serverAdminAllowed(c)))
      return c.json({ error: "Only the server admin can do this." }, 403);
    let body: { channel?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }
    if (body.channel !== "slack" && body.channel !== "teams")
      return c.json({ error: "channel must be 'slack' or 'teams'" }, 400);
    const result = await sendTestNotification(body.channel);
    return result.ok ? c.json({ ok: true }) : c.json({ error: result.error }, 502);
  });

  // Network & status (Settings → Network & status). Admin-only, secret-free:
  // see src/ops/status.ts. The probes only ever dial hosts derived from this
  // server's own config (never a URL from the request), are rate-limited, and
  // never follow redirects.
  app.use("/admin/status", flexAuthMiddleware);
  app.use("/admin/status/*", flexAuthMiddleware);
  const OPS_PROBE_LIMIT = { max: 10, windowMs: 60_000 };
  const opsProbeAllowed = (c: any) =>
    tryConsume(`ops-probe:${c.get("userId") ?? clientIp(c)}`, OPS_PROBE_LIMIT);

  app.get("/admin/status", async (c) => {
    if (!(await serverAdminAllowed(c)))
      return c.json({ error: "Only the server admin can view this." }, 403);
    const { buildStatusReport } = await import("./ops/status.js");
    return c.json(await buildStatusReport(c.req.url, (name) => c.req.header(name)));
  });

  for (const [path, run] of [
    ["egress", async () => (await import("./ops/egress.js")).runEgressChecks()],
    ["inbound", async () => (await import("./ops/egress.js")).runInboundCheck()],
    ["oidc-discovery", async () => (await import("./ops/egress.js")).runOidcDiscoveryCheck()],
  ] as const) {
    app.post(`/admin/status/${path}`, async (c) => {
      if (!(await serverAdminAllowed(c)))
        return c.json({ error: "Only the server admin can do this." }, 403);
      if (!opsProbeAllowed(c))
        return c.json({ error: "Too many checks — wait a minute and try again." }, 429);
      return c.json(await run());
    });
  }

  app.patch("/admin/settings", async (c) => {
    if (!(await serverAdminAllowed(c)))
      return c.json({ error: "Only the server admin can change this." }, 403);
    let body: Record<string, unknown>;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }
    // Validate every supplied field FIRST and stage the changes. Nothing is
    // applied (live env or disk) until all fields pass, so a single bad field
    // can't leave the server in a half-updated state that disagrees with the
    // 400 response. null value deletes the line (setting falls to its default).
    // Validation failures are keyed by the request field name (the same key the
    // UI sends and groups under a tab) so the client can focus the offending
    // field's tab deterministically instead of scraping the message text.
    const fieldErrors: Record<string, string> = {};
    const addError = (field: string, message: string) => {
      fieldErrors[field] = message;
    };
    const pending: Array<{ name: string; value: string | null }> = [];
    // Kept with the Surfaces settings, not as a server setting; saved with the rest.
    const surfacePatch: Record<string, number> = {};

    // Custom assistant identity is an enterprise entitlement. A request that
    // would CHANGE it is refused whole — nothing written, not even its other
    // fields — so a non-enterprise server never holds a half-applied edit.
    // Branding fields that only echo the stored values are dropped, so a
    // client that sends a whole form can still save unrelated settings.
    if (!hootieBrandingAvailable()) {
      if (changedHootieBrandFields(body).length > 0) {
        return c.json(
          {
            error:
              "Custom assistant name and branding are an Enterprise feature. Upgrade the licence to change them.",
            code: "enterprise_required",
            settings: await currentServerSettings(),
          },
          403,
        );
      }
      for (const k of Object.keys(HOOTIE_BRAND_FIELDS)) delete body[k];
    }

    // Own provider keys: Enterprise only (pricing spec §9.3, licence feature
    // byok). Setting one is refused whole; clearing is always allowed. The
    // model gateway (anthropic_*) is open on every plan: the distill uses it
    // on every plan (distillCredential), Hootie and agent runs only with byok.
    const providerKeysIn =
      body.provider_keys && typeof body.provider_keys === "object" && !Array.isArray(body.provider_keys)
        ? (body.provider_keys as Record<string, unknown>)
        : null;
    if (
      !hasEntitlement("byok") &&
      Object.values(providerKeysIn ?? {}).some((v) => String(v ?? "").trim() !== "")
    ) {
      return c.json(
        {
          error:
            "Models on this server are supplied by PromptOwl. Using your own provider key is an Enterprise feature.",
          code: "byok_required",
          settings: await currentServerSettings(),
        },
        403,
      );
    }

    // Enterprise IdPs (Entra, Okta, custom OIDC): Enterprise only (licence
    // feature sso). Only switching to one or turning it on is refused, so a
    // server already on one keeps signing in. Google is on every plan.
    if (!hasEntitlement("sso")) {
      const issuer =
        "oidc_issuer" in body ? String(body.oidc_issuer ?? "").trim().replace(/\/$/, "") : config.OIDC_ISSUER;
      const turningOn = "oidc_enabled" in body && !!body.oidc_enabled && !config.OIDC_ENABLED;
      if (isEnterpriseIssuer(issuer) && (issuer !== config.OIDC_ISSUER || turningOn)) {
        return c.json(
          {
            error:
              "Single sign-on with Entra ID, Okta or another identity provider is an Enterprise feature. Google sign-in works on every plan.",
            code: "sso_required",
            settings: await currentServerSettings(),
          },
          403,
        );
      }
    }

    if ("promptowl_sign_in_gate" in body) {
      const v = String(body.promptowl_sign_in_gate ?? "").trim().toLowerCase();
      if (!["open", "admin-only", "disabled"].includes(v))
        addError("promptowl_sign_in_gate", "PromptOwl sign-in must be set to Everyone, Admins only, or Off.");
      else pending.push({ name: "PROMPTOWL_SIGN_IN_GATE", value: v });
    }
    if ("manual_sign_in" in body) {
      const v = String(body.manual_sign_in ?? "").trim().toLowerCase();
      if (!["open", "invite-only", "disabled"].includes(v))
        addError("manual_sign_in", "Manual sign-in must be set to Everyone, Invite only, or Off.");
      else pending.push({ name: "MANUAL_SIGN_IN", value: v });
    }
    if ("logo_url" in body) {
      const v = String(body.logo_url ?? "").trim();
      pending.push({ name: "LOGO_URL", value: v || null });
    }
    if ("community_name" in body) {
      const v = String(body.community_name ?? "").trim();
      if (v.length > 100 || /[\r\n]/.test(v))
        addError("community_name", "Community name must be one line, 100 characters or fewer.");
      else pending.push({ name: "COMMUNITY_NAME", value: v || null });
    }
    // Validated, not just trimmed. This value is spliced into the copy-paste
    // snippets the Connecting-agents panel renders — a `bash` block for the
    // Claude Code and Codex commands, and quoted strings in config.toml,
    // config.yaml and mcp.json — which people paste verbatim into their own
    // terminal and config files. Stored unchecked, a shell metacharacter or a
    // quote here would turn "can edit server settings" into code execution on
    // every teammate's machine. It is also the audience a minted MCP ticket is
    // bound to, so junk in it silently breaks token verification.
    if ("public_base_url" in body) {
      const v = String(body.public_base_url ?? "").trim().replace(/\/$/, "");
      const err = v ? publicBaseUrlError(v) : null;
      if (err) addError("public_base_url", err);
      else pending.push({ name: "PUBLIC_BASE_URL", value: v || null });
    }
    if ("telemetry_enabled" in body) {
      pending.push({ name: "TELEMETRY_ENABLED", value: body.telemetry_enabled ? "true" : "false" });
    }
    // Slack load test (dev only, SLACK_LOAD_TEST_ALLOWED): a nest id starts one run (src/surfaces/load/runner.ts).
    for (const [field, name] of [
      ["slack_load_test_nest", "SLACK_LOAD_TEST_NEST"],
      ["slack_load_test_per_min", "SLACK_LOAD_TEST_PER_MIN"],
      ["slack_load_test_minutes", "SLACK_LOAD_TEST_MINUTES"],
    ] as const) {
      if (!(field in body)) continue;
      const v = String(body[field] ?? "").trim();
      const n = Number(v);
      if (!config.SLACK_LOAD_TEST_ALLOWED) addError(field, "The Slack load test is not allowed on this server.");
      else if (v && field === "slack_load_test_per_min" && !(Number.isInteger(n) && n >= 1 && n <= 1000)) addError(field, "Events per minute must be a whole number from 1 to 1000.");
      else if (v && field === "slack_load_test_minutes" && !(Number.isFinite(n) && n > 0 && n <= 60)) addError(field, "Minutes must be more than 0 and at most 60.");
      else pending.push({ name, value: v || null });
    }
    // PostHog: empty key clears the row and turns analytics off. Both fields
    // are checked here because a typo'd key or host fails silently in the
    // browser; a project key is "phc_" plus a long alphanumeric token. The
    // message names the rule that failed so a near-miss is not a mystery.
    if ("posthog_key" in body) {
      const v = String(body.posthog_key ?? "").trim();
      const keyError = posthogKeyError(v);
      if (keyError) addError("posthog_key", keyError);
      else pending.push({ name: "POSTHOG_KEY", value: v || null });
    }
    if ("posthog_host" in body) {
      const v = String(body.posthog_host ?? "").trim().replace(/\/$/, "");
      if (v && !/^https?:\/\/[^\s]+$/i.test(v))
        addError("posthog_host", "PostHog host must be a http(s) URL, e.g. https://us.i.posthog.com");
      else pending.push({ name: "POSTHOG_HOST", value: v || null });
    }
    if ("workflow_plane_enabled" in body) {
      pending.push({
        name: "FEATURE_WORKFLOW_PLANE",
        value: body.workflow_plane_enabled ? "true" : null,
      });
    }
    // Import teams from PromptOwl. Default OFF — enabling writes "true",
    // disabling clears the row (falls back to the default).
    if ("promptowl_teams_enabled" in body) {
      pending.push({
        name: "PROMPTOWL_TEAMS_ENABLED",
        value: body.promptowl_teams_enabled ? "true" : null,
      });
    }
    // Content-type toggles. Default ON — an explicit "false" is the only
    // disabled state, so enabling clears the row (falls to the default) and
    // env-set values gate identically to UI-set ones.
    if ("type_artifact_enabled" in body) {
      pending.push({
        name: "TYPE_ARTIFACT_ENABLED",
        value: body.type_artifact_enabled ? null : "false",
      });
    }
    if ("type_table_enabled" in body) {
      pending.push({
        name: "TYPE_TABLE_ENABLED",
        value: body.type_table_enabled ? null : "false",
      });
    }
    // Default OFF (CU-wdqcq03ewc). Both states are written explicitly so a
    // UI choice beats a deploy env of either value (db/settings.ts precedence).
    // First-run onboarding toggles (PO-1185). Both states are written
    // explicitly so a UI choice beats a deploy env of either value.
    if ("onboarding_enabled" in body) {
      pending.push({ name: "ONBOARDING_ENABLED", value: body.onboarding_enabled ? "true" : "false" });
    }
    if ("distill_enabled" in body) {
      pending.push({ name: "DISTILL_ENABLED", value: body.distill_enabled ? "true" : "false" });
    }
    if ("surfaces_slack_self_serve" in body) {
      pending.push({ name: "SURFACES_SLACK_SELF_SERVE", value: body.surfaces_slack_self_serve ? "true" : "false" });
    }
    // Internal agent runner hosts: refused out loud here, where the getter drops a bad entry silently.
    if ("agent_webhook_internal_hosts" in body) {
      const hosts = String(body.agent_webhook_internal_hosts ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
      const bad = hosts.filter((h) => !isInternalRunnerHost(h));
      if (bad.length)
        addError("agent_webhook_internal_hosts", `Use bare host names such as runner, not IP addresses or localhost: ${bad.join(", ")}.`);
      else pending.push({ name: "AGENT_WEBHOOK_INTERNAL_HOSTS", value: hosts.length ? [...new Set(hosts)].join(",") : null });
    }
    if ("hootie_enabled" in body) {
      pending.push({
        name: "HOOTIE_ENABLED",
        value: body.hootie_enabled ? "true" : "false",
      });
    }
    // PO-1654: Hootie speaks first on Home unless a person turns it off.
    if ("hootie_proactive" in body) {
      if (typeof body.hootie_proactive !== "boolean") addError("hootie_proactive", "Must be true or false.");
      else pending.push({ name: "HOOTIE_PROACTIVE", value: body.hootie_proactive ? "true" : "false" });
    }
    if ("model_fallback_promptowl" in body) {
      if (typeof body.model_fallback_promptowl !== "boolean") addError("model_fallback_promptowl", "Must be true or false.");
      // Both states written, so the choice beats a deploy env of either value.
      else pending.push({ name: "MODEL_FALLBACK_PROMPTOWL", value: body.model_fallback_promptowl ? "true" : "false" });
    }
    if ("hootie_model" in body) {
      const v = String(body.hootie_model ?? "").trim();
      if (!v) addError("hootie_model", "Model is required — e.g. claude-sonnet-5.");
      else if (v.length > 200 || /\s/.test(v))
        addError("hootie_model", "Model must be a single identifier with no spaces.");
      else pending.push({ name: "HOOTIE_MODEL", value: v === "claude-sonnet-5" ? null : v });
    }
    // Name, logo, accent colour, greeting (enterprise — gated above).
    pending.push(...validateHootieBrandFields(body, addError));
    pending.push(...validateAppearanceFields(body, addError));
    // The server's own model gateway (byok, gated above): an http(s) URL with
    // no trailing slash, so the SDK joins /v1/messages onto it; empty clears.
    if ("anthropic_base_url" in body) {
      const v = String(body.anthropic_base_url ?? "").trim().replace(/\/$/, "");
      if (!v) {
        // The key goes with it: left alone, a bare key would be handed to
        // PromptOwl's gateway at the next boot (moveStoredAnthropicKey).
        pending.push({ name: "ANTHROPIC_BASE_URL", value: null });
        // Only a key that WAS paired with a URL: a bare key waits for hand-over.
        if (config.ANTHROPIC_BASE_URL && !("anthropic_api_key" in body))
          pending.push({ name: "ANTHROPIC_API_KEY", value: null });
      } else {
        let ok = false;
        try {
          const u = new URL(v);
          ok = (u.protocol === "http:" || u.protocol === "https:") && !!u.host;
        } catch {
          ok = false;
        }
        if (!ok)
          addError(
            "anthropic_base_url",
            "Model gateway URL must be an http(s) URL, e.g. http://litellm:4000 — or empty to turn it off.",
          );
        else if (v !== config.ANTHROPIC_BASE_URL && process.env.ANTHROPIC_API_KEY && !("anthropic_api_key" in body))
          // The stored key is write-only: never send it to a host it wasn't checked against.
          addError("anthropic_api_key", "Paste the gateway key again: a new gateway URL needs its key re-entered.");
        else pending.push({ name: "ANTHROPIC_BASE_URL", value: v });
      }
    }
    // The gateway's key (a LiteLLM virtual key, or an Anthropic key behind a
    // proxy). Any non-empty string: gateways mint their own formats. Checked
    // against the gateway THIS patch leaves in place before it is saved.
    if ("anthropic_api_key" in body) {
      const v = body.anthropic_api_key;
      if (v === null || v === "") {
        pending.push({ name: "ANTHROPIC_API_KEY", value: null });
      } else if (typeof v !== "string" || !v.trim() || /\s/.test(v.trim()) || v.trim().length > 512) {
        addError("anthropic_api_key", "Gateway key must be a single token with no spaces, up to 512 characters (or empty to clear it).");
      } else {
        const key = v.trim();
        const patchedBase = pending.find((p) => p.name === "ANTHROPIC_BASE_URL");
        const baseUrl = patchedBase ? patchedBase.value : config.ANTHROPIC_BASE_URL || null;
        if (!baseUrl) {
          addError("anthropic_api_key", "Set the model gateway URL too: the key is only used with it.");
        } else {
          const rejected = await verifyModelKey(key, baseUrl);
          if (rejected) addError("anthropic_api_key", rejected);
          else pending.push({ name: "ANTHROPIC_API_KEY", value: key });
        }
      }
    }
    // Own-provider keys (byok): checked and stored by PromptOwl, in LiteLLM
    // only — sent after every other field validates, never kept here.
    const providerKeys: Array<[string, string | null]> = [];
    if ("provider_keys" in body) {
      if (!providerKeysIn) addError("provider_keys", "provider_keys must be an object of provider → key.");
      else
        for (const [p, v] of Object.entries(providerKeysIn)) {
          const field = `provider_keys.${p}`;
          if (!(OWN_KEY_PROVIDERS as readonly string[]).includes(p)) addError(field, `Unknown model provider "${p}".`);
          else if (v === null || v === "") providerKeys.push([p, null]);
          else if (typeof v !== "string" || !v.trim() || /\s/.test(v.trim()) || v.trim().length > 512)
            addError(field, "Paste the provider's API key as one line.");
          else providerKeys.push([p, v.trim()]);
        }
    }
    if ("subagent_runs_enabled" in body) {
      // Depends on the plane: enabling recursion without the plane's run routes
      // is inert (they'd 404). Honour the plane state THIS request sets, so a
      // single patch can turn both on together. This flag opens a recursion
      // surface — it's gated separately by design and should only be flipped
      // after the security review the feature ships behind.
      const planeOn =
        "workflow_plane_enabled" in body
          ? !!body.workflow_plane_enabled
          : config.FEATURE_WORKFLOW_PLANE;
      if (body.subagent_runs_enabled && !planeOn) {
        addError(
          "subagent_runs_enabled",
          "Sub-agent runs require the Workflow plane to be turned on.",
        );
      } else {
        pending.push({
          name: "FEATURE_SUBAGENT_RUNS",
          value: body.subagent_runs_enabled ? "true" : null,
        });
      }
    }
    // Metacognition agents run on the plane's runs and schedules, so they
    // need it on, same as sub-agent runs. Off clears the row (falls to env).
    if ("metacognition_enabled" in body) {
      const planeOn =
        "workflow_plane_enabled" in body ? !!body.workflow_plane_enabled : config.FEATURE_WORKFLOW_PLANE;
      if (body.metacognition_enabled && !planeOn) {
        addError("metacognition_enabled", "Metacognition agents require the Workflow plane to be turned on.");
      } else {
        pending.push({ name: "FEATURE_METACOGNITION", value: body.metacognition_enabled ? "true" : null });
      }
    }
    // Surfaces (Slack → nest) reuses the plane and metacognition, so it needs both on.
    if ("surfaces_enabled" in body) {
      const planeOn = "workflow_plane_enabled" in body ? !!body.workflow_plane_enabled : config.FEATURE_WORKFLOW_PLANE;
      const metaOn = "metacognition_enabled" in body ? !!body.metacognition_enabled : config.FEATURE_METACOGNITION;
      if (body.surfaces_enabled && !(planeOn && metaOn)) {
        addError("surfaces_enabled", "Surfaces requires the Workflow plane and Metacognition agents to be turned on.");
      } else {
        pending.push({ name: "FEATURE_SURFACES", value: body.surfaces_enabled ? "true" : null });
      }
    }
    // Write-only secret (encrypted at rest); empty or null clears it.
    if ("surfaces_buffer_key" in body) {
      const v = typeof body.surfaces_buffer_key === "string" ? body.surfaces_buffer_key.trim() : "";
      if (!v) pending.push({ name: "SURFACES_BUFFER_KEY", value: null });
      else {
        try {
          parseKey(v);
          pending.push({ name: "SURFACES_BUFFER_KEY", value: v });
        } catch {
          addError("surfaces_buffer_key", "Buffer key must be 32 bytes, base64 or hex — e.g. the output of: openssl rand -base64 32");
        }
      }
    }
    if ("surfaces_judge_model" in body) {
      const v = String(body.surfaces_judge_model ?? "").trim();
      if (/\s/.test(v)) addError("surfaces_judge_model", "Model must be a single identifier with no spaces (or empty for the default).");
      else pending.push({ name: "SURFACES_JUDGE_MODEL", value: v || null });
    }
    if ("surfaces_default_cap_usd" in body) {
      const raw = body.surfaces_default_cap_usd;
      const n = raw === null || raw === "" ? 0 : Number(raw);
      if (!Number.isFinite(n) || n < 0 || n > 10_000) addError("surfaces_default_cap_usd", "Monthly cap must be between $0 and $10,000 (empty or 0 uses the default).");
      else pending.push({ name: "SURFACES_DEFAULT_CAP_MICROS", value: n > 0 ? String(Math.round(n * 1_000_000)) : null });
    }
    if ("surfaces_org_name" in body) {
      const v = String(body.surfaces_org_name ?? "").trim();
      if (v.length > 100) addError("surfaces_org_name", "Organization name must be 100 characters or fewer.");
      else pending.push({ name: "SURFACES_ORG_NAME", value: v || null });
    }
    if ("surfaces_quiet_minutes" in body) {
      const raw = body.surfaces_quiet_minutes;
      const n = raw === null || String(raw).trim() === "" ? DEFAULT_SURFACE_SETTINGS.quiet_minutes : Number(raw);
      const now = await getSurfaceSettings();
      try {
        applySettingsPatch(now, { quiet_minutes: n });
        surfacePatch.quiet_minutes = n;
      } catch {
        addError("surfaces_quiet_minutes", `Quiet window must be a whole number of minutes from 5 to 240 (empty uses the default, ${DEFAULT_SURFACE_SETTINGS.quiet_minutes}).`);
      }
    }
    if ("surfaces_max_auto_judges" in body) {
      const raw = body.surfaces_max_auto_judges;
      const n = raw === null || String(raw).trim() === "" ? DEFAULT_SURFACE_SETTINGS.max_auto_judges : Number(raw);
      try {
        applySettingsPatch(DEFAULT_SURFACE_SETTINGS, { max_auto_judges: n }); // range only: no cross-field rule
        surfacePatch.max_auto_judges = n;
      } catch {
        addError("surfaces_max_auto_judges", `Judge runs at once must be a whole number from 1 to 20 (empty uses the default, ${DEFAULT_SURFACE_SETTINGS.max_auto_judges}).`);
      }
    }
    // The server's Slack app id and secrets: single tokens; the secrets are write-only.
    const slackKeys: Record<string, string> = {};
    for (const [key, name] of [
      ["surfaces_slack_hosted_client_id", "SURFACES_SLACK_HOSTED_CLIENT_ID"],
      ["surfaces_slack_hosted_client_secret", "SURFACES_SLACK_HOSTED_CLIENT_SECRET"],
      ["surfaces_slack_hosted_signing_secret", "SURFACES_SLACK_HOSTED_SIGNING_SECRET"],
    ] as const) {
      if (!(key in body)) continue;
      const v = typeof body[key] === "string" ? body[key].trim() : "";
      if (/\s/.test(v) || v.length > 256) addError(key, "Must be a single value with no spaces, up to 256 characters (or empty to clear it).");
      else {
        pending.push({ name, value: v || null });
        slackKeys[key] = v;
      }
    }
    // A new Client ID or secret is checked with Slack before it is saved, so a wrong key fails here, not at approval.
    if (slackKeys.surfaces_slack_hosted_client_id || slackKeys.surfaces_slack_hosted_client_secret) {
      const id = slackKeys.surfaces_slack_hosted_client_id ?? config.SURFACES_SLACK_HOSTED_CLIENT_ID;
      const secret = slackKeys.surfaces_slack_hosted_client_secret ?? config.SURFACES_SLACK_HOSTED_CLIENT_SECRET;
      const { refusedClientPair } = await import("./surfaces/adapters/slack/api.js");
      const refused = id && secret ? await refusedClientPair(id, secret) : null;
      // The refused key may be the saved one, from the app's previous keys: say so, so both get pasted.
      const fromStore = refused && !slackKeys[`surfaces_slack_hosted_${refused.field}`];
      if (refused)
        addError(
          `surfaces_slack_hosted_${refused.field}`,
          fromStore
            ? `The saved ${refused.field === "client_id" ? "Client ID" : "Client secret"} doesn't match the value you entered. Paste this app's ${refused.field === "client_id" ? "Client ID" : "Client secret"} too and save both.`
            : refused.error,
        );
    }
    // The GitHub App of the Distill page. Each value goes into a GitHub URL or
    // a JWT, so each has its own form. Empty or null clears it.
    for (const [key, name, form, message] of [
      ["github_app_id", "GITHUB_APP_ID", /^\d{1,20}$/, "The App ID is a number."],
      ["github_app_slug", "GITHUB_APP_SLUG", /^[a-z0-9][a-z0-9-]{0,99}$/i, "The slug is the last part of github.com/apps/<slug>."],
      ["github_app_client_id", "GITHUB_APP_CLIENT_ID", /^[A-Za-z0-9._-]{1,100}$/, "The client ID is a single value with no spaces."],
      ["github_app_client_secret", "GITHUB_APP_CLIENT_SECRET", /^\S{1,256}$/, "The client secret is a single value with no spaces."],
      // The Google OAuth client of the Drive source.
      ["google_drive_client_id", "GOOGLE_DRIVE_CLIENT_ID", /^[A-Za-z0-9._-]{1,200}$/, "The client ID is a single value with no spaces, such as 1234-abc.apps.googleusercontent.com."],
      ["google_drive_client_secret", "GOOGLE_DRIVE_CLIENT_SECRET", /^\S{1,256}$/, "The client secret is a single value with no spaces."],
    ] as const) {
      if (!(key in body)) continue;
      const v = typeof body[key] === "string" ? body[key].trim() : "";
      if (v && !form.test(v)) addError(key, message);
      else pending.push({ name, value: v || null });
    }
    if ("github_app_private_key" in body) {
      const v = typeof body.github_app_private_key === "string" ? body.github_app_private_key.trim() : "";
      if (v && (v.length > 16_384 || !validPrivateKey(v))) addError("github_app_private_key", "Paste the complete private key that GitHub made (an RSA key in PEM form).");
      else pending.push({ name: "GITHUB_APP_PRIVATE_KEY", value: v || null });
    }
    // Experimental: the cross-nest document stream. Its own switch, no
    // dependencies. Off writes a tombstone (null): the switch is off now and
    // stays off across a restart with the same deploy env, even if that env
    // says true (db/settings.ts precedence) — same as FEATURE_METACOGNITION.
    if ("experimental_doc_stream_enabled" in body) {
      pending.push({
        name: "EXPERIMENTAL_DOC_STREAM",
        value: body.experimental_doc_stream_enabled ? "true" : null,
      });
    }

    // Experimental: agent team stream channels (PO-1179). Same tombstone rule
    // as the doc stream: off writes null, so it stays off across a restart.
    // Since the team chat harness (PO-1197) this is an alias of
    // team_chat_enabled: either field writes BOTH keys, so turning the
    // harness off through one name cannot leave it on through the other.
    if ("experimental_agent_stream_enabled" in body || "team_chat_enabled" in body) {
      const on = "team_chat_enabled" in body ? !!body.team_chat_enabled : !!body.experimental_agent_stream_enabled;
      pending.push({ name: "TEAM_CHAT_ENABLED", value: on ? "true" : null });
      pending.push({ name: "EXPERIMENTAL_AGENT_STREAM", value: on ? "true" : null });
    }
    // Cold start story 2 (PO-1550, decision D3 PROPOSED). Default OFF; off clears the row.
    if ("channel_agent_default_on" in body) {
      pending.push({ name: "CHANNEL_AGENT_DEFAULT_ON", value: body.channel_agent_default_on ? "true" : null });
    }

    // Experimental: document pins (CU-wdqcq02crw). Default OFF — enabling
    // writes "true", disabling clears the row (falls back to the default).
    if ("experimental_doc_pins" in body) {
      pending.push({
        name: "EXPERIMENTAL_DOC_PINS",
        value: body.experimental_doc_pins ? "true" : null,
      });
    }
    // Sub-agent recursion caps. Same [min,max] the config getters clamp to, so
    // a UI-set value gates identically to an env-set one. null clears → default.
    if ("subagent_max_depth" in body) {
      const v = body.subagent_max_depth;
      if (v === null || v === "") {
        pending.push({ name: "SUBAGENT_MAX_DEPTH", value: null });
      } else {
        const n = Number(v);
        if (!Number.isInteger(n) || n < 1 || n > 32)
          addError("subagent_max_depth", "Max sub-agent depth must be a whole number between 1 and 32.");
        else pending.push({ name: "SUBAGENT_MAX_DEPTH", value: String(n) });
      }
    }
    if ("subagent_max_children" in body) {
      const v = body.subagent_max_children;
      if (v === null || v === "") {
        pending.push({ name: "SUBAGENT_MAX_CHILDREN", value: null });
      } else {
        const n = Number(v);
        if (!Number.isInteger(n) || n < 1 || n > 128)
          addError("subagent_max_children", "Max sub-agents per run must be a whole number between 1 and 128.");
        else pending.push({ name: "SUBAGENT_MAX_CHILDREN", value: String(n) });
      }
    }
    // Activity-trace retention window in days. Same [0, 3650] range the config
    // getter caps to, so a UI-set value gates identically to an env-set one.
    // 0 = keep forever (pruning skipped). null clears → default (14).
    if ("trace_retention_days" in body) {
      const v = body.trace_retention_days;
      if (v === null || v === "") {
        pending.push({ name: "TRACE_RETENTION_DAYS", value: null });
      } else {
        const n = Number(v);
        if (!Number.isInteger(n) || n < 0 || n > 3650)
          addError("trace_retention_days", "Trace retention must be a whole number of days between 0 and 3650 (0 keeps activity forever).");
        else pending.push({ name: "TRACE_RETENTION_DAYS", value: String(n) });
      }
    }
    // Import I/O bound (engine limits.ioConcurrency). Capped: each in-flight
    // file is held in memory. null clears → engine default (32).
    if ("import_io_concurrency" in body) {
      const v = body.import_io_concurrency;
      const n = Number(v);
      if (v === null || v === "") pending.push({ name: "IMPORT_IO_CONCURRENCY", value: null });
      else if (!Number.isInteger(n) || n < 1 || n > 256)
        addError("import_io_concurrency", "Import concurrency must be a whole number between 1 and 256.");
      else pending.push({ name: "IMPORT_IO_CONCURRENCY", value: String(n) });
    }
    // Message-log retention (outbound_messages). Same [0, 3650] range as the
    // getter; 0 keeps messages forever, null clears → default (30).
    if ("message_log_retention_days" in body) {
      const v = body.message_log_retention_days;
      if (v === null || v === "") {
        pending.push({ name: "MESSAGE_LOG_RETENTION_DAYS", value: null });
      } else {
        const n = Number(v);
        if (!Number.isInteger(n) || n < 0 || n > 3650)
          addError("message_log_retention_days", "Message log retention must be a whole number of days between 0 and 3650 (0 keeps messages forever).");
        else pending.push({ name: "MESSAGE_LOG_RETENTION_DAYS", value: String(n) });
      }
    }
    // Store redacted bodies (default on). Off persists "false"; on clears to
    // the default so an unset env stays the source of truth.
    if ("message_log_store_bodies" in body) {
      pending.push({
        name: "MESSAGE_LOG_STORE_BODIES",
        value: body.message_log_store_bodies ? null : "false",
      });
    }
    // Agent-run retention in days. Same [0, 3650] range as the config getter.
    // 0 = keep every run (the default). null clears → default (0).
    if ("run_retention_days" in body) {
      const v = body.run_retention_days;
      if (v === null || v === "") {
        pending.push({ name: "RUN_RETENTION_DAYS", value: null });
      } else {
        const n = Number(v);
        if (!Number.isInteger(n) || n < 0 || n > 3650)
          addError("run_retention_days", "Run retention must be a whole number of days between 0 and 3650 (0 keeps every run).");
        else pending.push({ name: "RUN_RETENTION_DAYS", value: String(n) });
      }
    }
    // ── OIDC SSO ──
    // The client secret is write-only: a non-empty string overwrites, null or
    // "" clears, and GET only ever reports `oidc_client_secret_set`. Issuer
    // must be a https URL (the trust root of the whole flow). Enabling
    // requires the effective post-PATCH config to be complete, so the toggle
    // can never be left on with a login button that just bounces errors.
    if ("oidc_issuer" in body) {
      const v = String(body.oidc_issuer ?? "").trim().replace(/\/$/, "");
      let ok = false;
      try {
        ok = !v || new URL(v).protocol === "https:";
      } catch {
        ok = false;
      }
      if (!ok)
        addError("oidc_issuer", "OIDC issuer must be a valid https:// URL (e.g. https://accounts.google.com), or empty to clear it.");
      else pending.push({ name: "OIDC_ISSUER", value: v || null });
    }
    if ("oidc_client_id" in body) {
      const v = String(body.oidc_client_id ?? "").trim();
      pending.push({ name: "OIDC_CLIENT_ID", value: v || null });
    }
    if ("oidc_client_secret" in body) {
      const v = body.oidc_client_secret;
      if (v === null || v === "") {
        pending.push({ name: "OIDC_CLIENT_SECRET", value: null });
      } else if (typeof v !== "string") {
        addError("oidc_client_secret", "OIDC client secret must be a string (or empty to clear it).");
      } else {
        pending.push({ name: "OIDC_CLIENT_SECRET", value: v.trim() });
      }
    }
    if ("oidc_allowed_domains" in body) {
      const raw = String(body.oidc_allowed_domains ?? "").trim();
      const entries = raw
        .split(",")
        .map((d) => d.trim().toLowerCase())
        .filter(Boolean);
      // Bare hostnames only — an entry with "@", a scheme, a slash, or no dot
      // is a typo'd email/URL, not a domain, and would silently never match.
      const bad = entries.find((d) => !/^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}$/.test(d));
      if (bad !== undefined)
        addError("oidc_allowed_domains", `"${bad}" is not a valid domain — use bare domains, comma-separated (e.g. acme.com, contractors.acme.com), or leave empty to allow any.`);
      else
        pending.push({
          name: "OIDC_ALLOWED_DOMAINS",
          value: entries.length ? entries.join(",") : null,
        });
    }
    if ("oidc_auto_provision" in body) {
      pending.push({
        name: "OIDC_AUTO_PROVISION",
        value: body.oidc_auto_provision ? "true" : "false",
      });
    }
    // Department auto-tagging (dept:<slug> on node create). Only meaningful
    // when an OIDC IdP emits the `department` claim, but deliberately NOT
    // gated on oidc_enabled — the toggle is inert without a department to
    // read, never harmful. Default off; false persists as null (unset) rather
    // than "false" because unset already means off — unlike oidc_auto_provision
    // above, whose default is ON and so needs an explicit "false" to disable.
    if ("oidc_department_tagging" in body) {
      pending.push({
        name: "OIDC_DEPARTMENT_TAGGING",
        value: body.oidc_department_tagging ? "true" : null,
      });
    }
    // Add-a-person suggestions over the whole user table. Default off because
    // this server may be multi-tenant (the PromptOwl-hosted deployment holds
    // many customers), where "every registered account" means another
    // customer's staff. false persists as null — unset already means off.
    if ("nest_creation" in body) {
      const v = String(body.nest_creation ?? "").trim().toLowerCase();
      if (v !== "admins" && v !== "everyone")
        addError("nest_creation", "Nest creation must be admins or everyone.");
      else pending.push({ name: "NEST_CREATION", value: v });
    }
    // Who may widen a nest to public / org. "owners" is the default and
    // persists as null (unset), like the other default-off switches.
    for (const [field, name, label] of [
      ["nest_public_visibility", "NEST_PUBLIC_VISIBILITY", "Who can make nests public"],
      ["nest_org_visibility", "NEST_ORG_VISIBILITY", "Who can make nests organization-wide"],
    ] as const) {
      if (!(field in body)) continue;
      const v = String(body[field] ?? "").trim().toLowerCase();
      if (v !== "owners" && v !== "admins")
        addError(field, `${label} must be owners or admins.`);
      else pending.push({ name, value: v === "admins" ? "admins" : null });
    }
    if ("people_suggest_all_users" in body) {
      pending.push({
        name: "PEOPLE_SUGGEST_ALL_USERS",
        value: body.people_suggest_all_users ? "true" : null,
      });
    }
    // This server hosts several organizations. On, nest visibility 'org'
    // needs the same acknowledgement as 'public' and the UI words both tiers
    // to name the real boundary. false persists as null — unset is off.
    if ("shared_deployment" in body) {
      pending.push({
        name: "SHARED_DEPLOYMENT",
        value: body.shared_deployment ? "true" : null,
      });
    }
    // MCP OAuth authorization server. Turning it on without a canonical base
    // URL produces metadata that cannot be correct — `resource` has to equal
    // the URL the user types into their client — so the feature would be on
    // and silently broken. Refuse the combination with a reason instead of
    // letting an admin discover it through a failing connector. The base URL
    // may be set in this same PATCH, so read the pending value first.
    if ("mcp_oauth_enabled" in body) {
      const turningOn = !!body.mcp_oauth_enabled;
      const pendingBase = pending.find((p) => p.name === "PUBLIC_BASE_URL");
      const baseAfter =
        pendingBase !== undefined ? pendingBase.value : config.PUBLIC_BASE_URL;
      if (turningOn && !baseAfter) {
        addError(
          "mcp_oauth_enabled",
          "Set the public base URL first — OAuth metadata must name this server's canonical address, and a guessed one silently fails the client's check.",
        );
      } else {
        pending.push({
          name: "MCP_OAUTH_ENABLED",
          value: turningOn ? "true" : null,
        });
      }
    }
    // OpenAI's ChatGPT-app domain token. Empty clears it.
    if ("openai_apps_challenge" in body) {
      const v = typeof body.openai_apps_challenge === "string" ? body.openai_apps_challenge.trim() : null;
      if (v === null) addError("openai_apps_challenge", "The OpenAI domain token must be text (or empty to clear it).");
      else if (v === "") pending.push({ name: "OPENAI_APPS_CHALLENGE", value: null });
      else if (!OPENAI_APPS_CHALLENGE_RE.test(v))
        addError("openai_apps_challenge", "Paste the token exactly as OpenAI shows it: letters, digits, dashes, underscores or dots, no spaces.");
      else pending.push({ name: "OPENAI_APPS_CHALLENGE", value: v });
    }
    // ── Agent SSO / token-exchange (POST /auth/token-exchange) ────────────
    // Default-off toggles persist "false" as null (unset already = off). The
    // MCP signing secret is write-only, same discipline as oidc_client_secret.
    if ("sso_token_exchange_enabled" in body) {
      pending.push({
        name: "SSO_TOKEN_EXCHANGE_ENABLED",
        value: body.sso_token_exchange_enabled ? "true" : null,
      });
    }
    if ("mcp_signing_secret" in body) {
      const v = body.mcp_signing_secret;
      if (v === null || v === "") {
        pending.push({ name: "MCP_SIGNING_SECRET", value: null });
      } else if (typeof v !== "string") {
        addError("mcp_signing_secret", "MCP signing secret must be a string (or empty to clear it).");
      } else if (v.trim().length < 16) {
        addError("mcp_signing_secret", "MCP signing secret should be a long random string (16+ characters).");
      } else {
        pending.push({ name: "MCP_SIGNING_SECRET", value: v.trim() });
      }
    }
    if ("mcp_token_ttl_seconds" in body) {
      const n = Number(body.mcp_token_ttl_seconds);
      if (!Number.isFinite(n) || n < 30 || n > 3600) {
        addError("mcp_token_ttl_seconds", "Token lifetime must be between 30 and 3600 seconds.");
      } else {
        pending.push({ name: "MCP_TOKEN_TTL_SECONDS", value: String(Math.floor(n)) });
      }
    }
    if ("ms_token_exchange_enabled" in body) {
      pending.push({
        name: "MS_TOKEN_EXCHANGE_ENABLED",
        value: body.ms_token_exchange_enabled ? "true" : null,
      });
    }
    if ("ms_client_id" in body) {
      pending.push({ name: "MS_CLIENT_ID", value: String(body.ms_client_id ?? "").trim() || null });
    }
    if ("ms_tenant_id" in body) {
      pending.push({ name: "MS_TENANT_ID", value: String(body.ms_tenant_id ?? "").trim() || null });
    }
    if ("google_token_exchange_enabled" in body) {
      pending.push({
        name: "GOOGLE_TOKEN_EXCHANGE_ENABLED",
        value: body.google_token_exchange_enabled ? "true" : null,
      });
    }
    if ("google_client_id" in body) {
      pending.push({ name: "GOOGLE_CLIENT_ID", value: String(body.google_client_id ?? "").trim() || null });
    }
    // Fail-closed guard on the combination, not on either field alone: a
    // provider enabled while unknown emails may JIT-provision AND no domain
    // allowlist bounds them means any account at that IdP (Google = the whole
    // internet) can exchange a token for a bearer on an account it just made.
    // Effective post-PATCH values, so setting the allowlist in the SAME request
    // that flips the toggle is accepted. The endpoint refuses that combination
    // at mint time too — this only stops an admin from saving it blind.
    const effAllowedDomains =
      "oidc_allowed_domains" in body
        ? String(body.oidc_allowed_domains ?? "")
            .split(",")
            .map((d) => d.trim())
            .filter(Boolean)
        : config.OIDC_ALLOWED_DOMAINS;
    const effAutoProvision =
      "oidc_auto_provision" in body
        ? !!body.oidc_auto_provision
        : config.OIDC_AUTO_PROVISION;
    if (effAutoProvision && effAllowedDomains.length === 0) {
      for (const field of [
        "ms_token_exchange_enabled",
        "google_token_exchange_enabled",
      ] as const) {
        if (body[field])
          addError(
            field,
            "Set allowed email domains (or turn auto-provision off) before enabling token exchange — otherwise anyone with an account at that provider can sign themselves up and mint a token.",
          );
      }
    }
    // Effective post-PATCH OIDC state: what this request sets, falling back
    // to current config for fields it doesn't touch. Shared by the enable
    // guard here AND the total-lockout guard below (SSO-only servers are a
    // supported configuration, so the lockout check must see OIDC too).
    const effOidcIssuer =
      "oidc_issuer" in body
        ? String(body.oidc_issuer ?? "").trim()
        : config.OIDC_ISSUER;
    const effOidcClientId =
      "oidc_client_id" in body
        ? String(body.oidc_client_id ?? "").trim()
        : config.OIDC_CLIENT_ID;
    const effOidcSecret =
      "oidc_client_secret" in body
        ? String(body.oidc_client_secret ?? "").trim()
        : config.OIDC_CLIENT_SECRET;
    const effOidcEnabled =
      "oidc_enabled" in body ? !!body.oidc_enabled : config.OIDC_ENABLED;
    const effOidcReady =
      effOidcEnabled && !!effOidcIssuer && !!effOidcClientId && !!effOidcSecret;
    if ("oidc_enabled" in body) {
      if (body.oidc_enabled && !effOidcReady) {
        addError(
          "oidc_enabled",
          "Set the OIDC issuer, client ID, and client secret before turning single sign-on on.",
        );
      } else {
        pending.push({
          name: "OIDC_ENABLED",
          value: body.oidc_enabled ? "true" : null,
        });
      }
    }
    if ("slack_webhook_url" in body) {
      const v = String(body.slack_webhook_url ?? "").trim();
      // Empty clears (connector off). A webhook URL carries an implicit
      // secret in its path — https only.
      if (v && !/^https:\/\//i.test(v))
        addError("slack_webhook_url", "Slack webhook must be an https:// URL (or leave it empty to turn Slack notifications off).");
      else pending.push({ name: "SLACK_WEBHOOK_URL", value: v || null });
    }
    if ("msteams_webhook_url" in body) {
      const v = String(body.msteams_webhook_url ?? "").trim();
      // Empty clears (connector off). A webhook URL carries an implicit
      // secret in its path — https only. msteams_*, never teams_*: "teams"
      // in this codebase means user groups.
      if (v && !/^https:\/\//i.test(v))
        addError("msteams_webhook_url", "Microsoft Teams webhook must be an https:// URL (or leave it empty to turn Teams notifications off).");
      else pending.push({ name: "MSTEAMS_WEBHOOK_URL", value: v || null });
    }
    if ("smtp_url" in body) {
      const v = String(body.smtp_url ?? "").trim();
      if (v && !/^smtps?:\/\//i.test(v))
        addError("smtp_url", "SMTP connection URL must start with smtp:// or smtps:// (or leave it empty to turn email notifications off).");
      else pending.push({ name: "SMTP_URL", value: v || null });
    }
    if ("email_provider" in body) {
      const v = String(body.email_provider ?? "").trim().toLowerCase();
      if (v !== "smtp" && v !== "ses")
        addError("email_provider", "Email provider must be SMTP or AWS SES.");
      else pending.push({ name: "EMAIL_PROVIDER", value: v });
    }
    if ("ses_region" in body) {
      const v = String(body.ses_region ?? "").trim();
      if (v && !/^[a-z]{2}(-[a-z]+)+-\d+$/.test(v))
        addError("ses_region", "AWS region must look like us-east-1.");
      else pending.push({ name: "SES_REGION", value: v || null });
    }
    if ("ses_access_key_id" in body) {
      const v = String(body.ses_access_key_id ?? "").trim();
      pending.push({ name: "SES_ACCESS_KEY_ID", value: v || null });
    }
    if ("ses_secret_access_key" in body) {
      const v = body.ses_secret_access_key;
      if (v !== null && typeof v !== "string")
        addError("ses_secret_access_key", "AWS secret access key must be a string (or empty to clear it).");
      else pending.push({ name: "SES_SECRET_ACCESS_KEY", value: v?.trim() || null });
    }
    // Saving a provider drops the other one's settings, so no stale credential
    // lingers (e.g. an old SMTP URL once the server moves to SES).
    const provider = String(body.email_provider ?? "").trim().toLowerCase();
    if (provider === "smtp" || provider === "ses") {
      const stale =
        provider === "ses"
          ? ["SMTP_URL"]
          : ["SES_REGION", "SES_ACCESS_KEY_ID", "SES_SECRET_ACCESS_KEY"];
      for (const name of stale) {
        const i = pending.findIndex((p) => p.name === name);
        if (i >= 0) pending.splice(i, 1);
        pending.push({ name, value: null });
      }
    }
    // SES keys are a pair: one without the other would be silently dropped for
    // the IAM role at send time, so refuse it here instead.
    if ("ses_access_key_id" in body || "ses_secret_access_key" in body) {
      const next = (name: string, current: string | null) => {
        const p = pending.find((x) => x.name === name);
        return p ? p.value : current;
      };
      const hasId = !!next("SES_ACCESS_KEY_ID", config.SES_ACCESS_KEY_ID);
      const hasSecret = !!next("SES_SECRET_ACCESS_KEY", config.SES_SECRET_ACCESS_KEY);
      if (hasId !== hasSecret)
        addError(
          "ses_access_key_id",
          "Set both the AWS access key ID and secret access key, or leave both empty to use the server's IAM role.",
        );
    }
    // Shape check (local@domain.tld, no CR/LF) — these flow into nodemailer's
    // envelope, so junk and header-injection shapes stop here. Same guard the
    // config getters apply, so env-set and UI-set values gate identically.
    if ("notify_email_from" in body) {
      const v = String(body.notify_email_from ?? "").trim();
      // From is the envelope sender — exactly one address. Call out a list
      // explicitly (recipients go in the To field) rather than a generic shape
      // error, since a comma also trips isEmailish.
      if (v && v.includes(","))
        addError("notify_email_from", "From address must be a single email address — put multiple addresses in Recipients (To) instead.");
      else if (v && !isEmailish(v))
        addError("notify_email_from", "From address must be a valid email like nest@company.com.");
      else pending.push({ name: "NOTIFY_EMAIL_FROM", value: v || null });
    }
    if ("notify_email_to" in body) {
      const v = String(body.notify_email_to ?? "").trim();
      if (v && !isEmailListish(v))
        addError("notify_email_to", "Recipients must be valid emails, comma-separated (e.g. team@company.com, ops@company.com).");
      else pending.push({ name: "NOTIFY_EMAIL_TO", value: v || null });
    }
    if ("max_body_bytes" in body) {
      const n = Number(body.max_body_bytes);
      if (!Number.isFinite(n) || n < 1024 * 1024 || n > 500 * 1024 * 1024)
        addError("max_body_bytes", "Max upload size must be between 1 MB and 500 MB.");
      else pending.push({ name: "MAX_BODY_BYTES", value: String(Math.floor(n)) });
    }

    // Total-lockout guard: at least ONE sign-in method must survive the
    // PATCH — manual, PromptOwl, or a ready+enabled OIDC flow. Evaluated on
    // the effective post-PATCH state (values this request sets, falling back
    // to current config for untouched fields), so the combination is checked
    // whichever side of it is in the body. This is symmetric: it blocks
    // disabling both classic methods without SSO, AND it blocks turning off /
    // un-configuring OIDC when it's the only remaining way in.
    const effManual =
      "manual_sign_in" in body
        ? String(body.manual_sign_in ?? "").trim().toLowerCase()
        : config.MANUAL_SIGN_IN;
    const effGate =
      "promptowl_sign_in_gate" in body
        ? String(body.promptowl_sign_in_gate ?? "").trim().toLowerCase()
        : config.PROMPTOWL_SIGN_IN_GATE;
    if (effManual === "disabled" && effGate === "disabled" && !effOidcReady) {
      // Cross-field rule — key it to the field group this request touched so
      // the client focuses the tab the admin is actually editing: the SSO tab
      // when the body only changes OIDC fields, else the General tab where
      // the two classic sign-in toggles live.
      const touchedOidcOnly =
        !("manual_sign_in" in body) &&
        !("promptowl_sign_in_gate" in body) &&
        ["oidc_enabled", "oidc_issuer", "oidc_client_id", "oidc_client_secret"].some(
          (k) => k in body,
        );
      addError(
        touchedOidcOnly ? "oidc_enabled" : "manual_sign_in",
        "Cannot disable both manual and PromptOwl sign-in unless SSO (OIDC) is enabled and configured — no one would be able to log in.",
      );
    }

    // Reject the whole request if any field failed validation — apply nothing.
    // `error` is the flat message for the banner; `fieldErrors` lets the client
    // focus the offending field's tab by key (no message-text scraping).
    const errorMessages = Object.values(fieldErrors);
    if (errorMessages.length)
      return c.json(
        { error: errorMessages.join("; "), fieldErrors, settings: await currentServerSettings() },
        400,
      );

    // Shape is good — now prove the email credentials actually work before we
    // persist them (wrong host/password, bad AWS keys or region). Only when this
    // PATCH touches the selected provider's fields and leaves it configured —
    // clearing them just turns the connector off, nothing to verify.
    const over = Object.fromEntries(pending.map((p) => [p.name, p.value]));
    const nextEmail = transportSettings(over);
    const emailFields =
      nextEmail?.provider === "ses"
        ? ["EMAIL_PROVIDER", "SES_REGION", "SES_ACCESS_KEY_ID", "SES_SECRET_ACCESS_KEY"]
        : ["EMAIL_PROVIDER", "SMTP_URL"];
    if (nextEmail && emailFields.some((k) => k in over)) {
      const result = await verifyEmailTransport(nextEmail);
      if (!result.ok) {
        const ses = nextEmail.provider === "ses";
        const message = `${ses ? "AWS SES" : "SMTP"} connection failed: ${result.error}`;
        return c.json(
          {
            error: message,
            fieldErrors: { [ses ? "ses_region" : "smtp_url"]: message },
            settings: await currentServerSettings(),
          },
          400,
        );
      }
    }

    // All valid: persist first, then mutate live env. Ordering persist-before-
    // live means a DB failure aborts before the running server changes, so a
    // 500 never leaves a live setting that was never durably stored. The store
    // is the database (durable + shared across instances) rather than a .env
    // file, which Cloud Run wipes on rebuild — see db/settings.ts.
    // Round 8 (Misha's R4-M1 ruling): sign-in or email configuration that
    // actually changes is announced to every sealed-nest owner.
    const { authOrEmailSetting, alertSealedOwnersConfigChanged } = await import("./surfaces/signin-alerts.js");
    const authChanges = [
      ...new Set(
        pending
          .filter((p) => (process.env[p.name] ?? null) !== p.value && authOrEmailSetting(p.name))
          .map((p) => authOrEmailSetting(p.name)!),
      ),
    ];
    // First, so when it fails nothing else has been saved.
    if (Object.keys(surfacePatch).length) {
      try {
        await updateSurfaceSettings(surfacePatch);
      } catch (e) {
        return c.json(
          { error: `Nothing was saved. Could not save the Surfaces settings: ${e instanceof Error ? e.message : String(e)}`, settings: await currentServerSettings() },
          500,
        );
      }
    }
    try {
      await applySettings(pending);
    } catch (e) {
      return c.json(
        {
          error: `${e instanceof Error ? e.message : String(e)}. Other settings in this save may already be stored.`,
          settings: await currentServerSettings(),
        },
        500
      );
    }
    // Round 9: queued once the save has committed (the outbox delivers and
    // retries in the background; the Slack DM doesn't depend on mail settings).
    if (authChanges.length) await alertSealedOwnersConfigChanged(authChanges.join(", "));
    if ("slack_load_test_nest" in body) (await import("./surfaces/load/runner.js")).startSlackLoadTest();

    // Own-provider keys go to PromptOwl, which tests each with the provider —
    // after the settings above are saved, so a refused key never strands them.
    // ponytail: one at a time, so a later refusal leaves earlier ones saved;
    // the error names the provider that failed. Without byok there is no own
    // key to clear (PromptOwl blocks it), so nothing is sent.
    const toSend = hasEntitlement("byok") ? providerKeys : [];
    let savedAny = false;
    for (const [p, v] of toSend) {
      const refused = await setOwnProviderKey(p, v);
      if (refused) {
        if (savedAny) await validateLicense({ forceFresh: true });
        return c.json(
          { error: refused, fieldErrors: { [`provider_keys.${p}`]: refused }, settings: await currentServerSettings() },
          400,
        );
      }
      savedAny = true;
    }
    if (savedAny) await validateLicense({ forceFresh: true });

    return c.json({ settings: await currentServerSettings() });
  });

  // GET /admin/trace — the operator audit surface: newest-first activity
  // rows (API + MCP), optional kind/nest/user/limit filters. Server admin
  // only (license admin OR super_admin) — cross-tenant data.
  app.use("/admin/trace", flexAuthMiddleware);
  app.get("/admin/trace", async (c) => {
    if (!(await serverAdminAllowed(c)))
      return c.json({ error: "Only the server admin can view this." }, 403);
    const limitRaw = Number(c.req.query("limit"));
    const offsetRaw = Number(c.req.query("offset"));
    const limit = Number.isFinite(limitRaw) ? limitRaw : 25;
    const offset = Number.isFinite(offsetRaw) ? offsetRaw : 0;
    const { events, total } = await listTraceEvents({
      limit,
      offset,
      kind: c.req.query("kind") as any,
      nestId: c.req.query("nest") || undefined,
      user: c.req.query("user") || undefined,
    });
    // `count` = rows on this page (back-compat); `total` = full filtered count
    // for the pager. limit/offset echo the applied window.
    return c.json({ count: events.length, total, limit, offset, events });
  });

  // ─── /admin/super-admins — grant/revoke superadmins from the UI ──────────
  // (CU-wdqcpzwf2n). The effective superadmin set is the union of three
  // sources, surfaced per row as `source`:
  //   "license" — the PromptOwl account that owns the installed license
  //               (derived live, never stored, never revocable here)
  //   "config"  — access.yaml `super_admins` (the authoritative bootstrap;
  //               revocable only by editing the file — lockout safety)
  //   "granted" — rows in the super_admins DB table (managed by these routes)
  // All three routes use the same server-admin guard as /admin/trace.
  app.use("/admin/super-admins", flexAuthMiddleware);
  app.use("/admin/super-admins/*", flexAuthMiddleware);

  app.get("/admin/super-admins", async (c) => {
    if (!(await serverAdminAllowed(c)))
      return c.json({ error: "Only the server admin can view this." }, 403);
    const callerEmail = (await resolveCallerEmail(c.get("userId"))).toLowerCase();

    type Row = {
      email: string;
      source: "license" | "config" | "granted";
      granted_by: string | null;
      granted_at: string | null;
      self: boolean;
    };
    // Precedence license > config > granted: an email present in several
    // sources shows its least-revocable origin (that's what governs whether
    // DELETE is allowed).
    const byEmail = new Map<string, Row>();
    const add = (row: Row) => {
      if (!byEmail.has(row.email)) byEmail.set(row.email, row);
    };

    const lic = getCurrentLicense();
    if (lic?.valid && lic.ownerEmail) {
      const email = lic.ownerEmail.toLowerCase();
      add({ email, source: "license", granted_by: null, granted_at: null, self: email === callerEmail });
    }
    for (const raw of getAccessConfig()?.super_admins ?? []) {
      const email = raw.toLowerCase();
      add({ email, source: "config", granted_by: null, granted_at: null, self: email === callerEmail });
    }
    const granted = (await getDb().all(
      "SELECT email, granted_by, granted_at FROM super_admins ORDER BY granted_at, email",
    )) as Array<{ email: string; granted_by: string; granted_at: string }>;
    for (const g of granted) {
      const email = g.email.toLowerCase();
      add({ email, source: "granted", granted_by: g.granted_by, granted_at: g.granted_at, self: email === callerEmail });
    }

    return c.json({ super_admins: [...byEmail.values()] });
  });

  app.post("/admin/super-admins", async (c) => {
    if (!(await serverAdminAllowed(c)))
      return c.json({ error: "Only the server admin can grant superadmin." }, 403);

    let body: { email?: unknown };
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "Invalid JSON body" }, 400);
    }
    const email =
      typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
    if (!email || !isEmailish(email)) {
      return c.json({ error: "A valid email is required." }, 400);
    }

    // Must be an existing user on this server — a superadmin grant to a typo
    // would otherwise sit live and invisible until someone registers it.
    const user = await getDb().get(
      "SELECT id FROM users WHERE LOWER(email) = ?",
      [email],
    );
    if (!user) {
      return c.json(
        { error: "No user with this email exists on this server. Invite them as a teammate first." },
        400,
      );
    }

    const lic = getCurrentLicense();
    const isLicenseOwner =
      !!lic?.valid && lic.ownerEmail?.toLowerCase() === email;
    if (isLicenseOwner || isSuperAdmin(email)) {
      return c.json({ error: "This user is already a superadmin." }, 409);
    }
    // A superadmin is an Account Owner, and bills as a user (pricing §3).
    await assertCanAddAccountOwner(email);
    await assertCanGrant([{ userId: (user as { id: string }).id, next: "user", email }]);

    const grantedBy = (await resolveCallerEmail(c.get("userId"))).toLowerCase();
    try {
      await getDb().run(
        "INSERT INTO super_admins (email, granted_by) VALUES (?, ?)",
        [email, grantedBy],
      );
    } catch (err) {
      // Concurrent-grant race: the isSuperAdmin pre-check above reads the
      // in-memory cache, so two simultaneous grants can both pass it. The PK
      // on email is the real arbiter — map its violation to the intended 409.
      const msg = err instanceof Error ? err.message : String(err);
      if (/unique|duplicate/i.test(msg)) {
        await loadGrantedSuperAdmins();
        return c.json({ error: "This user is already a superadmin." }, 409);
      }
      throw err;
    }
    await loadGrantedSuperAdmins();

    return c.json({ email, source: "granted", granted_by: grantedBy }, 201);
  });

  app.delete("/admin/super-admins/:email", async (c) => {
    if (!(await serverAdminAllowed(c)))
      return c.json({ error: "Only the server admin can revoke superadmin." }, 403);

    // Hono already percent-decodes path params — decoding again would throw
    // a URIError (→ 500) on an email containing a literal '%'.
    const email = c.req.param("email").trim().toLowerCase();
    const callerEmail = (await resolveCallerEmail(c.get("userId"))).toLowerCase();

    const lic = getCurrentLicense();
    if (lic?.valid && lic.ownerEmail?.toLowerCase() === email) {
      return c.json(
        { error: "The license admin can't be revoked — their access comes from owning the installed PromptOwl license." },
        400,
      );
    }
    // access.yaml entries are the file-authoritative bootstrap. Refusing to
    // revoke them via the API is the lockout safety: the operator always keeps
    // a set of admins that no API caller can remove.
    if (isConfigSuperAdmin(email)) {
      return c.json(
        { error: "This superadmin is defined in access.yaml and can't be revoked from here. Remove them from the file and restart the server." },
        400,
      );
    }

    const db = getDb();
    const row = await db.get(
      "SELECT email FROM super_admins WHERE LOWER(email) = ?",
      [email],
    );
    if (!row) return c.json({ error: "Not a granted superadmin." }, 404);

    // Lockout guard: you can't revoke yourself if you're the last effective
    // superadmin left (no license admin, no access.yaml entries, no other
    // DB grants) — that would leave the server with no admin at all.
    if (email === callerEmail) {
      const hasLicenseAdmin = !!lic?.valid && !!lic.ownerEmail;
      const hasConfigAdmins = (getAccessConfig()?.super_admins?.length ?? 0) > 0;
      const others = (await db.get(
        "SELECT COUNT(*) AS c FROM super_admins WHERE LOWER(email) != ?",
        [email],
      )) as { c: number };
      if (!hasLicenseAdmin && !hasConfigAdmins && others.c === 0) {
        return c.json(
          { error: "You're the last superadmin on this server — grant someone else superadmin before revoking yourself." },
          400,
        );
      }
    }

    await db.run("DELETE FROM super_admins WHERE LOWER(email) = ?", [email]);
    await loadGrantedSuperAdmins();

    return c.json({ ok: true, email });
  });

  // ─── /admin/community-sites — manage official community site connections ──
  // (CU-wdqcq0247t). CRUD lives in auth/community-sites-routes.ts, following
  // the same routes-file + app.route() convention as /teams and the
  // nest-scoped domains — auth is applied here at registration, same as them.
  app.use("/admin/community-sites", flexAuthMiddleware);
  app.use("/admin/community-sites/*", flexAuthMiddleware);
  app.route("/admin/community-sites", communitySiteRoutes);

  // ─── /admin/messages — superadmin message log ────────────────────────────
  // Every message the server sent, redacted. Superadmin ONLY (never open
  // mode, never nest admins); every read is audited. See
  // notify/message-log-routes.ts.
  app.use("/admin/messages", flexAuthMiddleware);
  app.use("/admin/messages/*", flexAuthMiddleware);
  app.route("/admin/messages", messageLogRoutes);

  // GET /stats — dashboard summary counts: nests visible to caller,
  // documents across those nests, total users on the server. Uses
  // ─── My Work — cross-nest inbox of things that need this person ──────────
  // The dashboard shows this above the nest list: reviews/approvals waiting on
  // you across every nest you can act in. Reuses the governance review queue
  // (an agent's write-back lands here too, once the runner submits governed
  // changes). flexAuth so it works in open mode and with a key.
  // Teams — global, owner-managed group primitive (not nest-scoped). Auth via
  // flexAuth; ownership + admin bypass enforced inside the service/handlers.
  //
  // GET /teams is also the browser URL for the client's Teams page
  // (ui/src/pages/app/teams/meta.ts) — unlike every other app page path
  // (my-work, settings, ...), it collides with a top-level API route. In-app
  // navigation never re-requests it (history.pushState), but a hard reload or
  // a direct link issues a real GET /teams, which teamRoutes below would
  // otherwise answer first with raw JSON instead of the app shell. Guard it
  // here, ahead of auth, the same way the SPA catch-all further down guards
  // every other path: a document navigation gets index.html; an API call
  // (no Sec-Fetch-Mode: navigate, no HTML Accept) falls through unchanged.
  app.get("/teams", async (c, next) => {
    if (isDocumentNavigation(c)) return serveIndexShell(c, next);
    return next();
  });
  app.use("/teams/*", flexAuthMiddleware);
  app.use("/teams", flexAuthMiddleware);
  app.route("/teams", teamRoutes);

  app.use("/hosted-subscription/*", flexAuthMiddleware);
  app.use("/hosted-subscription", flexAuthMiddleware);
  app.route("/hosted-subscription", hostedSubscriptionRoutes);

  // People directory — the suggestions the add-a-person pickers autocomplete
  // against. Global like /teams (the answer spans every nest and team the
  // caller reaches), and scoped to what the caller already works with inside
  // suggestPeopleForUser — never the deployment's whole member list.
  app.use("/people/*", flexAuthMiddleware);
  app.route("/people", peopleRoutes);

  // Surfaces (Slack / Teams / email → governed nest). Org-level router like
  // /teams; every route 404s while FEATURE_SURFACES is off. /link/:token is
  // the one-time identity link page (signed-in user; CSRF in the form).
  // Slack's own requests (events, interactions) carry no session: the
  // request signature is the credential, so this router is mounted BEFORE
  // the auth middleware. Its first middleware 404s everything under
  // /surfaces/slack while FEATURE_SURFACES is off.
  if (!getConnector("slack")) registerConnector(createSlackConnector());
  registerSurfacesLifecycle();
  app.route("/surfaces/slack", slackPublicRoutes);
  // Email a nest (PRD §5.5.2): the unsubscribe page. Public — the signed
  // token in the link is the credential — so mounted before any auth.
  app.route("/email", emailPublicRoutes);
  app.use("/surfaces/*", flexAuthMiddleware);
  app.route("/surfaces", surfacesRoutes);
  // A signed-out (or expired-session) browser GET gets a sign-in page, not 401 JSON.
  app.use("/link/*", async (c, next) => {
    const res = await flexAuthMiddleware(c, next);
    if (res?.status === 401 && c.req.method === "GET" && (c.req.header("Accept") || "").includes("text/html")) {
      return signedOutLinkPage(c, c.req.path.split("/")[2] ?? "");
    }
    return res;
  });
  app.route("/link", linkPageRoutes);

  // Home's Hootie, across every nest the person can read (PO-1628 follow-up).
  // Session only, checked in the route, like POST /nests/:id/chat.
  app.use("/hootie/*", flexAuthMiddleware);
  app.route("/hootie", homeHootieRoutes);
  // Hootie's organization and personal instruction layers (PO-1656).
  app.route("/hootie", hootieInstructionsRoutes);
  // Home's briefing (PO-1654): what changed and what waits, at Home open.
  app.post("/hootie/briefing", briefingRoute);

  // POST /me/seen is the app's "I'm here" beacon (Email a nest, prd-s4 §5):
  // a browser session only. A key or an OAuth token is an agent, never "here",
  // so it is refused before auth (an OAuth token isn't a /me credential).
  app.use("/me/seen", async (c, next) => {
    if (c.req.method === "POST" && c.req.header("authorization")) return c.json({ error: "Only the app, signed in in a browser, can say you're here." }, 403);
    await next();
  });
  // GET /me/stream is the one /me route an app with a REST token reaches
  // (PO-1969): a nest-bound one streams its nest only.
  const meStreamAuth = oauthBearer(["rest"], flexAuthMiddleware);
  app.use("/me/*", (c, next) => (c.req.path === "/me/stream" ? meStreamAuth(c, next) : flexAuthMiddleware(c, next)));
  // Saved messages and cross-nest message search (PO-1196); each 404s while
  // the channels switch is off.
  app.route("/me", emailAccountRoutes);
  app.route("/me", meChatRoutes);
  // Team chat C2 (PO-1197): preferences and the app-wide unread summary.
  app.route("/me/chat", meTeamChatRoutes);
  // GET /me/events: the caller's live My Work / chat count events (PO-1681).
  app.get("/me/events", (c) => serveWorkEvents(c));
  app.get("/me/work", async (c) => {
    // The whole inbox lives in me/my-work.ts so MCP context_my_work returns
    // exactly this (PO-1180). limit/offset page the reviews; mentions_limit /
    // mentions_offset page the Mentions section.
    // `sections` (comma-separated) returns only those sections, and an
    // explicit `limit` caps every section (PO-1190). A credential that names
    // an agent (its key label, or a declared client.agent) also sees the
    // threads that tag that agent — still only where the person can read.
    const paging = parseMyWorkPaging({
      limit: c.req.query("limit"),
      offset: c.req.query("offset"),
      mentions_limit: c.req.query("mentions_limit"),
      mentions_offset: c.req.query("mentions_offset"),
    });
    const sections = parseMyWorkSections(c.req.query("sections"));
    const signal = c.req.raw.signal;
    try {
      return c.json(
        await buildMyWork({
          userId: c.get("userId"),
          ...paging,
          sections,
          actingAs: actingAgentHandle(readClient(c)),
          // ?assigned_done=1 — My Work's "Done" / "All" task filter.
          includeDoneTasks: c.req.query("assigned_done") === "1",
          // ?sections=issues&include_done=1&cursor=… — MCP's issues options.
          issues: sections?.includes("issues")
            ? parseMyWorkIssues({ include_done: c.req.query("include_done"), cursor: c.req.query("cursor") })
            : undefined,
          signal,
        }),
      );
    } catch (err) {
      return clientGone(signal, err);
    }
  });
  // GET /me/work/count?today=YYYY-MM-DD — the badge's read (PO-2078): the
  // totals /me/work sends, from the same code, without building its lists.
  app.get("/me/work/count", async (c) => {
    const signal = c.req.raw.signal;
    try {
      return c.json(
        await countMyWork({
          userId: c.get("userId"),
          actingAs: actingAgentHandle(readClient(c)),
          today: c.req.query("today") ?? null,
          signal,
        }),
      );
    } catch (err) {
      return clientGone(signal, err);
    }
  });

  // POST /me/work/mentions/:threadId/done { for_agent? } — "mark done"
  // (PO-1189, AC-UX-09). The caller's own mark: it hides their mention of
  // that thread from My Work until a later message there names them again.
  // 404 unless they have an open mention in it. MCP twin:
  // context_resolve_comment { thread, mention_done: true }.
  app.post("/me/work/mentions/:threadId/done", async (c) => {
    const userId = c.get("userId");
    const body = (await c.req.json().catch(() => ({}))) as { for_agent?: unknown } | null;
    const nestNames = new Map<string, string>();
    for (const n of await listVisibleNests(userId)) nestNames.set(n.id, n.name ?? n.id);
    return c.json(
      await markMentionDone({
        userId,
        email: await resolveCallerEmail(userId),
        nestNames,
        threadId: c.req.param("threadId"),
        forAgent: body && typeof body === "object" ? body.for_agent : undefined,
        actingAs: actingAgentHandle(readClient(c)),
      }),
    );
  });

  // GET /me/drafts — the documents YOU left unsubmitted, across every nest you
  // can see. Its own endpoint (and its own dashboard tab) rather than a third
  // bucket in /me/work: that inbox is already dense with reviews, deletions and
  // notifications, and drafts are a browse-and-manage list, not a queue.
  app.get("/me/drafts", async (c) => {
    const userId = c.get("userId");
    const me = await resolveCallerEmail(userId);
    const nestName = new Map<string, string>();
    for (const n of await listVisibleNests(userId))
      nestName.set(n.id, n.name ?? n.id);
    const limit = Math.min(Math.max(Number(c.req.query("limit")) || 25, 1), 100);
    const offset = Math.max(Number(c.req.query("offset")) || 0, 0);
    const sort = c.req.query("sort") === "title" ? "title" : "updated";
    const { drafts, total } = await listMyDrafts({
      authorEmail: me,
      nestIds: [...nestName.keys()],
      limit,
      offset,
      q: c.req.query("q") ?? undefined,
      sort,
      nestNames: nestName,
    });
    return c.json({
      drafts: drafts.map((d) => ({
        nest_id: d.nestId,
        nest_name: nestName.get(d.nestId)!,
        node_id: d.nodeId,
        title: d.title,
        // Where it actually lives — the thing that was impossible to find.
        folder: folderForNode(d.nodeId),
        status: d.status,
        sent_back: d.sentBack,
        version: d.version,
        updated_at: d.updatedAt,
      })),
      // `total` counts drafts whose document still exists — the same set the
      // page is sliced from — so this is exact in every sort and search mode.
      pagination: { total, limit, offset, has_more: offset + limit < total },
    });
  });

  // GET /me/stream — EXPERIMENTAL cross-nest document stream (CU-wdqcq02crv).
  // ?nest=&tag=&type=&author= (each repeatable or comma-separated; OR within a
  // facet, AND across), ?since=<ISO date>, ?limit= (≤100), ?offset= (≤10000),
  // ?source=agent|human, ?facets=0 (skip the facet counts; po-1214),
  // ?items=0 (count only: `total`, no page — the new-posts poll).
  // One item per node version across every nest the caller can read, newest
  // first, access-filtered per nest (see governance/stream-service.ts). Behind
  // its own switch: off → 404. Version history is a licensed governance view,
  // so unlicensed past the Free tier → the same 503 /nests/:id/feed answers.
  app.get("/me/stream", async (c) => {
    if (!config.EXPERIMENTAL_DOC_STREAM) {
      return c.json(
        {
          error:
            "The document stream is an experimental feature that is not enabled on this server. A superadmin can turn it on in Settings (EXPERIMENTAL_DOC_STREAM).",
        },
        404,
      );
    }
    const userId = c.get("userId");
    if (!(await licensedReadsAllowed())) {
      const denial = await readOnlyDenial(userId);
      if (denial) return c.json({ error: denial.error, ...denial.extra }, 503);
    }
    const list = (name: string) =>
      [
        ...new Set(
          (c.req.queries(name) ?? [])
            .flatMap((v) => v.split(","))
            .map((v) => v.trim())
            .filter(Boolean),
        ),
      ].slice(0, 50);
    let since: string | undefined;
    const sinceRaw = c.req.query("since");
    if (sinceRaw) {
      // Timestamps are UTC throughout: the stream's own `at` values
      // ("YYYY-MM-DD HH:MM:SS") round-trip, and an ISO date-time with no zone
      // is read as UTC too, never as the server's local time.
      const noZone = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(sinceRaw);
      const t = Date.parse(noZone ? `${sinceRaw.replace(" ", "T")}Z` : sinceRaw);
      if (Number.isNaN(t)) return c.json({ error: "since must be a date, e.g. 2026-10-01T00:00:00Z" }, 400);
      // node_versions.created_at is "YYYY-MM-DD HH:MM:SS" (UTC) on both drivers.
      since = new Date(t).toISOString().slice(0, 19).replace("T", " ");
    }
    const sourceRaw = c.req.query("source");
    if (sourceRaw && sourceRaw !== "agent" && sourceRaw !== "human") {
      return c.json({ error: "source must be agent or human" }, 400);
    }
    const page = await streamForCaller({
      userId,
      userEmail: await resolveCallerEmail(userId),
      // A nest-bound app token (PO-1969) streams its own nest only, and any
      // app token streams what the person reads as a member, not as an admin.
      onlyNest: c.get("nestScope") ?? undefined,
      asMember: isOAuthApp(c),
      filters: {
        nest: list("nest"),
        tag: list("tag"),
        type: list("type"),
        author: list("author"),
        since,
        source: sourceRaw as "agent" | "human" | undefined,
      },
      // The service clamps (limit 1–100, default 50; offset 0–10000).
      limit: c.req.query("limit") ? Number(c.req.query("limit")) : undefined,
      offset: c.req.query("offset") ? Number(c.req.query("offset")) : undefined,
      // facets=0: skip the facet counts (po-1214).
      facets: c.req.query("facets") !== "0" && c.req.query("facets") !== "false",
      // items=0: the poll needs only `total` — no page, review or summary work.
      items: c.req.query("items") !== "0" && c.req.query("items") !== "false",
    });
    return c.json(page);
  });

  // POST /me/stream/reactions & /me/stream/reactions/remove (po-1223, AC-RX-02)
  // React or unreact on a document stream post (`item_id`: `${nestId}:${nodeId}@${version}`).
  for (const action of ["add", "remove"] as const) {
    const path = action === "add" ? "/me/stream/reactions" : "/me/stream/reactions/remove";
    app.post(path, async (c) => {
      if (!config.EXPERIMENTAL_DOC_STREAM) {
        return c.json({ error: "The document stream is not enabled on this server." }, 404);
      }
      const userId = c.get("userId");
      // Outside /nests, so the nest gate's read-only server check is repeated here.
      const denial = await readOnlyDenial(userId);
      if (denial) return c.json({ error: denial.error, ...denial.extra }, 503);
      const userEmail = await resolveCallerEmail(userId);
      const body = await c.req
        .json<{ item_id?: unknown; emoji?: unknown; client?: unknown }>()
        .catch((): { item_id?: unknown; emoji?: unknown; client?: unknown } => ({}));
      const parsed = parseStreamItemId(body.item_id);
      if (!parsed) return c.json({ error: "item_id must be in the form <nestId>:<nodeId>@<version>" }, 400);
      const caller = {
        nestId: parsed.nestId,
        userId,
        userEmail,
        client: attributeRequest(c, body.client),
      };
      const result =
        action === "add"
          ? await addStreamPostReaction(caller, parsed.nodeId, parsed.version, body.emoji)
          : await removeStreamPostReaction(caller, parsed.nodeId, parsed.version, body.emoji);
      return c.json(result);
    });
  }

  // GET /me/agent-changes — documents agents changed in my name (PO-1699):
  // what I wrote through an agent, and what the agents I hired wrote, across
  // every nest I still read, newest first. ?agent= ?nest= ?limit= ?offset=.
  // The stream's own reader and access rule; not behind its switch.
  app.get("/me/agent-changes", async (c) => {
    const userId = c.get("userId");
    if (!(await licensedReadsAllowed())) {
      const denial = await readOnlyDenial(userId);
      if (denial) return c.json({ error: denial.error, ...denial.extra }, 503);
    }
    const { agentAddressesHiredBy } = await import("./agents/principals.js");
    const email = await resolveCallerEmail(userId);
    const nest = c.req.query("nest");
    const agent = c.req.query("agent")?.trim();
    const page = await streamForCaller({
      userId,
      userEmail: email,
      filters: {
        ...(nest ? { nest: [nest] } : {}),
        documentsOnly: true,
        inMyName: { email, agentAuthors: await agentAddressesHiredBy(userId), ...(agent ? { agent } : {}) },
      },
      limit: c.req.query("limit") ? Number(c.req.query("limit")) : 25,
      offset: c.req.query("offset") ? Number(c.req.query("offset")) : undefined,
      facets: false,
    });
    return c.json(page);
  });

  // GET /me/apps — the caller's Home pins (PO-1613, PO-1634): their own pins
  // (tiles in `apps`, documents in `documents`), across every nest they still read (src/nodes/doc-pins.ts
  // listHomeApps). Behind the document pins switch, like /nests/:id/pins:
  // off → 404. Pin and unpin are the existing POST/DELETE /nests/:id/pins
  // with scope "user".
  app.get("/me/apps", async (c) => {
    if (!config.EXPERIMENTAL_DOC_PINS) {
      return c.json({ error: DOC_PINS_OFF }, 404);
    }
    const userId = c.get("userId");
    if (!(await licensedReadsAllowed())) {
      const denial = await readOnlyDenial(userId);
      if (denial) return c.json({ error: denial.error, ...denial.extra }, 503);
    }
    // PO-1634: `apps` are every tile kind (apps, views, tables, artifacts,
    // boards); `documents` are the rows under Home's Pinned.
    return c.json(await listHomePins(userId));
  });

  // Watcher notifications — read + mark-read (auth via the /me/* middleware).
  app.get("/me/notifications", async (c) => {
    const me = await resolveCallerEmail(c.get("userId"));
    const unreadOnly = c.req.query("unread") === "true";
    return c.json({ notifications: await listNotifications(me, { unreadOnly }) });
  });
  app.post("/me/notifications/read", async (c) => {
    const me = await resolveCallerEmail(c.get("userId"));
    const body = await c.req
      .json<{ ids?: string[] | "all" }>()
      .catch(() => ({}) as { ids?: string[] | "all" });
    await markNotificationsRead(me, body.ids === "all" ? "all" : body.ids ?? []);
    return c.json({ ok: true });
  });

  // Decline a nest invite: drop the caller's OWN collaborator row (never anyone
  // else's) and settle its invite rows. Access through a team isn't a row here,
  // so left=false — the invite still clears, the nest stays.
  app.post("/me/nests/:nestId/leave", async (c) => {
    const nestId = c.req.param("nestId");
    // A channel's own nest (PO-1555): leave the channel to leave it.
    await (await import("./chat/chat-nests.js")).assertMembershipFollowsChannel(nestId);
    const me = await resolveCallerEmail(c.get("userId"));
    const db = getDb();
    const info = await db.run(
      "DELETE FROM nest_collaborators WHERE nest_id = ? AND user_id = ?",
      [nestId, c.get("userId")],
    );
    await db.run(
      `UPDATE notifications SET read_at = ? WHERE LOWER(user_email) = LOWER(?) AND nest_id = ? AND kind = 'nest_invite' AND read_at IS NULL`,
      [new Date().toISOString(), me, nestId],
    );
    // Leaving keeps nothing here unless they still reach the nest another way
    // (a team, a share grant): the one rule every removal path runs
    // (nests/lost-access.ts), walk-through B-1.
    if (info.changes > 0) await (await import("./nests/lost-access.js")).settleLostAccess(nestId, [c.get("userId")]);
    return c.json({ left: info.changes > 0 });
  });

  // flexAuthMiddleware so it works without auth in open mode and with
  // a Bearer/cookie in key mode.
  app.use("/stats", flexAuthMiddleware);
  app.get("/stats", async (c) => {
    const db = getDb();
    const userId = c.get("userId");
    const userEmail = await resolveCallerEmail(userId);

    // A nest-scoped key counts only its own nest.
    const nestScope = c.get("nestScope");
    const visibleNests = (await listVisibleNests(userId)).filter(
      (n) => !nestScope || n.id === nestScope,
    );

    // Count accessible documents across every nest the caller can see.
    // Mirrors the per-nest filterAccessible logic used by GET /nests/:id/nodes
    // so stewardship-gated docs don't inflate the total for non-stewards.
    let documents = 0;
    for (const nest of visibleNests) {
      try {
        const { storage } = await engineCache.get(nest.id);
        // Derived `— Annotations` projections are machine-maintained nodes
        // that no listing shows, so they must not be counted as documents
        // either — see isDerivedAnnotationsNode.
        const docs = (await storage.discoverDocuments()).filter(
          (d) => !isDerivedAnnotationsNode(d.id),
        );
        documents += (await filterAccessible(nest.id, userId, userEmail, docs)).length;
      } catch {
        // Nest with filesystem issue — skip; don't break the whole count.
      }
    }

    return c.json({
      nests: visibleNests.length,
      documents,
      // People only — access-key identities (CU-wdqcq0314u) aren't users.
      users: await countPeople(),
    });
  });

  app.use("/search", flexAuthMiddleware);
  // GET /search?q=&limit= — the same full-text match as GET /nests/:id/search,
  // run across every nest the caller can see. Without it a document can only be
  // found by someone who already knows which nest holds it.
  app.get("/search", async (c) => {
    const q = (c.req.query("q") || "").trim();
    if (!q) throw new ValidationError("q query parameter is required");
    const limit = Math.min(Math.max(Number(c.req.query("limit")) || 20, 1), 50);

    const userId = c.get("userId");
    const userEmail = await resolveCallerEmail(userId);

    type SearchHit = ReturnType<typeof toSearchHit> & {
      nest_id: string;
      nest_name: string;
    };

    // Fan out: on a cold discovery cache each nest costs a filesystem (or, on a
    // bucket-mounted deploy, a network) walk, and serially that adds up with
    // the caller's nest count. Results stay in nest order, so the cap below is
    // still deterministic.
    // ponytail: unbounded fan-out — add a concurrency limit if a caller ever
    // holds enough nests for the parallel walks to matter.
    // `readable`, not the membership-only default: a Viewer reaches a nest by
    // public visibility or a document/folder grant, with no collaborator or
    // steward row. Both paths open the nest, its node list and its per-nest
    // search — but were skipped here, so the one user who most needs global
    // search could not find documents they can plainly read. filterAccessible
    // below still narrows a public reader to approved docs and a grantee to
    // their granted docs, so widening the scan surfaces nothing new.
    // A nest-scoped key searches only its own nest.
    const nestScope = c.get("nestScope");
    const searchable = (await listVisibleNests(userId, { readable: true })).filter(
      (n) => !nestScope || n.id === nestScope,
    );
    const perNest = await Promise.all(
      searchable.map(async (nest): Promise<SearchHit[]> => {
        try {
          const { storage } = await engineCache.get(nest.id);
          const matches = matchDocuments(await discoverForSearch(storage), q);
          if (matches.length === 0) return [];
          // Per-nest stewardship filtering, same call the nest-scoped route
          // makes — a hit never leaks a doc the caller couldn't open directly.
          // A withheld draft or pending Surfaces edit is matched on its approved body (po-1568).
          const readable = await filterAccessible(nest.id, userId, userEmail, matches);
          const swapped = await swapSurfaceEditBodies(nest.id, userId, readable);
          const accessible = swapped === readable ? readable : matchDocuments(swapped, q);
          return accessible.map((n) => ({
            ...toSearchHit(n, q),
            nest_id: nest.id,
            nest_name: nest.name ?? nest.id,
          }));
        } catch (e) {
          // One broken nest shouldn't fail the whole search — but log it, or a
          // nest that stops being searchable does so with no signal at all.
          console.error("[search] skipped nest", nest.id, e);
          return [];
        }
      }),
    );
    // Scan every nest, then rank, then cap. Each nest ranked its own matches,
    // but flattening interleaves them back into nest-creation order — so rank
    // once more across the merged list, or the cap below drops a document named
    // in the query in favour of a body mention from an older nest.
    const hits = perNest
      .flat()
      .sort((a, b) => titleScore(b.title, q) - titleScore(a.title, q));

    // Channel messages that match, across the nests the caller is a member
    // of (PO-1196); the key is absent while channels are off.
    const messages = await messageHitsForDocumentSearch(
      { userId, userEmail },
      new Map(searchable.map((n) => [n.id, n.name ?? n.id])),
      q,
      limit,
    );
    return c.json({
      query: q,
      count: hits.length,
      nodes: hits.slice(0, limit),
      ...(messages ? { messages } : {}),
    });
  });

  // === Runner-facing run detail routes (turing) ===
  app.use("/runs/*", flexAuthMiddleware);
  app.route("/runs", runDetailRoutes);
  // Agent control room (po-1186): the org-wide decision ledger, one entry's
  // trace, and rollups. Read-only; each route scopes to the caller's nests.
  app.use("/ledger/*", flexAuthMiddleware);
  app.route("/ledger", orgLedgerRoutes);
  app.use("/rollups/*", flexAuthMiddleware);
  app.route("/rollups", orgRollupRoutes);
  // Inbound trigger hooks — public by design: the unguessable token in the
  // path is the capability; presets add platform signature verification on
  // top (see workflow/hook-routes.ts).
  app.route("/hooks", hookFireRoutes);

  // === Agent entry point: /llms.txt (public manual), /index (person nest
  // index), /mcp (server-level MCP). See src/mcp/server-routes.ts. ===
  app.route("/llms.txt", llmsTxtRoutes);
  // Public published-document surface. Mounted BEFORE the SPA catch-all and
  // OUTSIDE the /nests auth chain so /p/<slug> is reachable with no account
  // (public mode) or behind its own gate (email/code/invite).
  app.route("/p", publishRenderRoutes);
  // Surfaces member explainer (po-1186 CR3): the page the bot links in its
  // one enable notice. Public, server-rendered, no nest data; 404 while
  // Surfaces is off.
  app.route(ABOUT_SURFACES_PATH, aboutSurfacesRoutes);
  // Public docs sites: public + Reader Mode nests as static, crawlable HTML,
  // and real robots.txt / sitemap.xml instead of the SPA shell (CU-wdqcq05jhm).
  app.route("/d", siteRoutes);
  app.get("/robots.txt", robotsTxt);
  app.get("/sitemap.xml", sitemapIndex);
  app.get("/site-domain-check", siteDomainCheck);
  // Same three-way auth as /mcp: an OAuth access token, an MCP ticket, or a
  // cnst_ key. /index is the grounded nest list the MCP tools read from, so a
  // token that works on one must work on the other.
  // A REST token (PO-1969) works here too: a nest-bound one lists its nest.
  app.use("/index", oauthBearer(["mcp", "rest"], flexAuthWithPromptowlTicket));
  app.route("/index", nestIndexRoutes);
  // "/mcp/*" covers /mcp itself and the nest deep link /mcp/nests/<id>
  // (Email a nest §5.9); "/mcp" alone would match only /mcp.
  app.use("/mcp/*", nestMcpLinkGate);
  app.use("/mcp/*", mcpOAuthChallenge);
  app.use("/mcp/*", oauthBearer(["mcp"], flexAuthWithPromptowlTicket));
  app.route("/mcp", serverMcpRoutes);

  // Named systems (CU-wdqcq0538g). Admin-gated in the service layer
  // (owner/admin of the nests involved); a system or headless key never gets
  // here (the nest-scope guard fences those out).
  // First-run onboarding (PO-1185): the welcome screen's state, "Create my
  // nest", the connect proof, distill and self-serve Slack. Global like
  // /systems: it acts on the caller and checks each nest it names.
  app.use("/onboarding", flexAuthMiddleware);
  app.use("/onboarding/*", flexAuthMiddleware);
  app.route("/onboarding", onboardingRoutes);

  // Distill jobs. The bare /distill path belongs to the app page, so nothing
  // here may match it: a Hono "/distill/*" would.
  app.use("/distill/jobs/*", flexAuthMiddleware);
  app.route("/distill/jobs", distillRoutes);
  app.use("/distill/schedules/*", flexAuthMiddleware);
  app.route("/distill/schedules", distillScheduleRoutes);

  // Source connections. The browser return is mounted BEFORE the auth
  // middleware: its handler reads the session cookie itself.
  app.route("/connections", connectionCallbackRoutes);
  app.use("/connections/*", flexAuthMiddleware);
  app.route("/connections", connectionRoutes);

  // Recipes (PO-1411): the catalog the create-nest dialog and the welcome
  // screen show. Global, read-only; POST /nests takes the chosen `recipe`.
  app.use("/recipes", flexAuthMiddleware);
  app.route("/recipes", recipeRoutes);

  // Nest templates managed in the product (PO-1619): save a nest as a
  // template into a library. Global like /recipes.
  app.use("/templates/*", flexAuthMiddleware);
  app.route("/templates", templateRoutes);

  app.use("/systems", flexAuthMiddleware);
  app.use("/systems/*", flexAuthMiddleware);
  app.route("/systems", systemRoutes);

  // === All /nests routes ===
  const nestsApp = new Hono<AuthEnv>();

  // A person who opens a nest's API address in a browser — /nests/<id>, or the
  // MCP / retrieval URL an agent passed along as "the link" — is sent to the
  // nest's page in the app, /nest/<id>, instead of JSON, a 401 or a 404
  // (PO-1336). Ahead of auth on purpose: the app's own sign-in then takes over,
  // and the redirect is the same for every id, so it confirms nothing about
  // which nests exist. Programs are untouched: they send an Authorization
  // header or no HTML Accept (see isCredentialFreePageLoad), and a query
  // string (?format=…) keeps the API answer for anyone who wants to see it.
  const nestPageRedirect = createMiddleware<AuthEnv>(async (c, next) => {
    const nestId = c.req.param("nestId")!;
    if (nestId === "unsynced" || new URL(c.req.url).search || !isCredentialFreePageLoad(c)) {
      return next();
    }
    return c.redirect(nestWebPath(nestId), 302);
  });
  nestsApp.get("/:nestId", nestPageRedirect);
  nestsApp.get("/:nestId/mcp", nestPageRedirect);
  nestsApp.get("/:nestId/context", nestPageRedirect);

  // Memory (Setup › Memory, its digests' decide, the Control room tab) answers
  // every principal with its own access codes, so it sits ahead of the
  // generic auth and access gate below (src/memory/rule-routes.ts).
  // readOnlyDenial is defined below; it is only called once a request arrives.
  mountMemoryRuleRoutes(nestsApp, app, flexAuthMiddleware, (userId) => readOnlyDenial(userId));

  // Use flexible auth: open mode = no key needed, key mode = key required.
  // Three per-nest paths additionally honor PromptOwl service tickets —
  // POST :id/context (deterministic retrieval for prompt data sources),
  // GET :id/nodes (doc listing for the source picker), and :id/mcp (the
  // per-nest MCP transport, so a PromptOwl block granted read & write on
  // one nest can reach the write tools that deliberately don't exist on
  // the server-level /mcp). Safe for the same reason cnst_ keys are: the
  // permission gate below applies to tickets too, and every mutating tool
  // re-checks its own permission inside runTool. Everything else under
  // /nests still requires real credentials.
  // An OAuth token minted for the REST resource (PO-1969) is accepted on every
  // /nests path but a nest's MCP transport, which takes no OAuth token at all
  // (agents use /mcp).
  const nestsRestOAuth = oauthBearer(["rest"], flexAuthMiddleware);
  const nestsRestOAuthOrTicket = oauthBearer(["rest"], flexAuthWithPromptowlTicket);
  const nestMcpTransportAuth = oauthBearer([], flexAuthWithPromptowlTicket);
  nestsApp.use("*", async (c, next) => {
    const parts = nestPathParts(c.req.path);
    if (parts.length === 2 && parts[1] === "mcp") return nestMcpTransportAuth(c, next);
    const ticketEligible =
      parts.length === 2 &&
      ((c.req.method === "POST" && parts[1] === "context") ||
        (c.req.method === "GET" && parts[1] === "nodes"));
    return ticketEligible ? nestsRestOAuthOrTicket(c, next) : nestsRestOAuth(c, next);
  });

  // Why a write is refused on a read-only server — suspended by PromptOwl, or
  // no valid license past the Free tier — worded for who asked: admins get the
  // reason and who to talk to, everyone else one neutral line. null = writes
  // are allowed (licensed, or unlicensed with FREE_TIER_MAX_USERS or fewer
  // people; see writesAllowed in auth/free-tier.ts).
  const readOnlyDenial = async (
    userId: string,
  ): Promise<{ error: string; extra: Record<string, unknown> } | null> => {
    const admin = () => canSeeLicenseDetail(userId);
    if (isSuspended()) {
      if (!(await admin())) return { error: NEUTRAL_READ_ONLY, extra: { read_only: true } };
      const lic = getCurrentLicense();
      return {
        error: "Server suspended by PromptOwl",
        extra: {
          reason: getSuspensionReason(),
          contact: (lic?.contact ?? DEFAULT_LICENSE_CONTACT).email,
          contact_url: (lic?.contact ?? DEFAULT_LICENSE_CONTACT).url,
        },
      };
    }
    const offlineSince = getOfflineLock();
    if (offlineSince) {
      if (!(await admin())) return { error: NEUTRAL_READ_ONLY, extra: { read_only: true } };
      return {
        error: "License check overdue",
        extra: { reason: offlineLockMessage(offlineSince), offline_since: offlineSince },
      };
    }
    if (await writesAllowed()) return null;
    const lic = getCurrentLicense();
    if (!(await admin())) return { error: NEUTRAL_READ_ONLY, extra: { read_only: true } };
    // licenseTerms carries the machine reason code; expose it as
    // license_reason so it doesn't clobber the human-readable reason.
    const { reason: licenseReason, ...terms } = licenseTerms(lic);
    return {
      error: "License required",
      extra: {
        ...terms,
        license_reason: licenseReason,
        reason:
          lic?.reason === "expired"
            ? "This server's PromptOwl license has ended, so it is read-only until it is renewed. Nothing has been deleted."
            : FREE_TIER_EXCEEDED_MESSAGE,
        setup_url: "/setup",
      },
    };
  };

  // Access control for nest-scoped routes
  nestsApp.use("*", async (c, next) => {
    const parts = nestPathParts(c.req.path);
    // HEAD is a GET without the body (Hono answers it with the GET route), so
    // every tier decision below treats it as one (PO-1969 SF-7).
    const isGetLike = c.req.method === "GET" || c.req.method === "HEAD";
    // An app signed in with OAuth (PO-1969) works in a nest; it never
    // administers one. Whatever the person may do, the app may not touch the
    // surfaces that would outlive disconnecting it — people, keys, sharing,
    // visibility, automation, the nest's lifecycle (the system-key list, every
    // method; public links excepted, they are in scope) — nor the server-admin
    // unsynced namespace. Nor may it change what steers the nest's agents
    // (APP_REFUSED_WRITES; reading them is fine). Checked before any switch so
    // "off" never answers first.
    if (
      isOAuthApp(c) &&
      (parts[0] === "unsynced" ||
        (parts.length === 1 && (c.req.method === "DELETE" || c.req.method === "POST")) ||
        parts[1] === "sync" ||
        (SYSTEM_DENIED_RESOURCES.has(parts[1]) && parts[1] !== "publications") ||
        (!isGetLike && APP_REFUSED_WRITES.has(parts[1] === "channels" ? parts[3] : parts[1])))
    ) {
      return c.json(
        {
          error:
            "An app connected with OAuth can't manage this nest's people, keys, sharing, settings or automation, or create, delete or archive nests. Use the web app.",
          code: "oauth_app_refused",
        },
        403,
      );
    }
    // Nest-level writes (create, rename, delete: /nests, /nests/:id) and the
    // unsynced-folder actions skip the per-nest checks below, but a read-only
    // server must refuse them too.
    if ((parts.length < 2 || parts[0] === "unsynced") && c.req.method !== "GET") {
      const denial = await readOnlyDenial(c.get("userId"));
      if (denial) return c.json({ error: denial.error, ...denial.extra }, 503);
    }
    if (parts.length < 2) return next();
    // One access read per request: the chat checks below and the gate share it.
    let accessP: ReturnType<typeof resolveNestAccess> | undefined;
    // An app signed in with OAuth reaches a nest as the person is in it, never
    // through the server-admin override (SF-10): one leaked app token must not
    // read every nest.
    const nestAccess = () =>
      (accessP ??= resolveNestAccess(parts[0], c.get("userId"), { asMember: isOAuthApp(c) }));

    // Experimental document pins (CU-wdqcq02crw): while the switch is off the
    // routes do not exist — 404 before the license gate, the permission merge
    // or the nest lookup, so "off" answers the same whoever asks. Exact
    // resource segment; documents live under /nodes, never here.
    const isDocPinsPath = parts[1] === "pins";
    if (isDocPinsPath && !config.EXPERIMENTAL_DOC_PINS) {
      return c.json({ error: "Not found" }, 404);
    }

    // The team chat harness (PO-1179 channels; PO-1196 message permalinks;
    // PO-1197 conversations, chat):
    // same rule as pins — while the switch is off the routes do not exist,
    // for anyone; and a nest whose owner turned chat off has none of them
    // either (except its own settings route, so chat can be turned back on).
    // Exact resource segments; channel NODES live under /nodes and stay
    // ordinary — but a CONVERSATION under /nodes exists for its members
    // only: the thread routes on `nodes/nodes/conversations/<id>` answer the
    // same 404 to everyone else (and while chat is off), so "no such
    // conversation" and "not yours" are one answer.
    {
      const chatSegment =
        parts[1] === "channels" ||
        parts[1] === "agent-handles" ||
        parts[1] === "messages" ||
        parts[1] === "conversations" ||
        (parts[1] === "chat" && parts.length >= 3);
      // A node path naming a conversation (nodes/conversations/<uuid>) or a
      // channel (nodes/channels/<name>), encoded or not.
      let containerInPath: string | null = null;
      if (parts[1] === "nodes" && parts.length >= 3) {
        let decoded = parts.slice(2).join("/");
        try {
          decoded = decodeURIComponent(decoded);
        } catch {
          /* keep raw */
        }
        const m = /^nodes\/(conversations\/[^/]+|channels\/[^/]+)/.exec(decoded);
        if (m) containerInPath = m[1].startsWith("conversations/") ? conversationIdOf(`nodes/${m[1]}`) ?? `nodes/${m[1]}` : `nodes/${m[1]}`;
      }
      if (chatSegment || (containerInPath && containerInPath.startsWith("nodes/conversations/"))) {
        if (!config.TEAM_CHAT_ENABLED) return c.json({ error: "Not found" }, 404);
        const isChatSettings = parts[1] === "chat" && parts[2] === "settings" && parts.length === 3;
        if (!isChatSettings && parts[0] !== "unsynced" && !(await nestChatEnabled(parts[0]))) {
          return c.json({ error: "Not found" }, 404);
        }
      }
      // Server admins do not see everyone's chat (Misha 2026-11-28): one who
      // was never added to the nest gets the non-member answer on every chat
      // route and chat node — except the chat switch itself, a management
      // action with no content. Their document access is unchanged.
      if (
        (chatSegment || containerInPath) &&
        parts[0] !== "unsynced" &&
        !(parts[1] === "chat" && parts[2] === "settings" && parts.length === 3) &&
        (await nestAccess().catch(() => null))?.serverAdmin
      ) {
        return c.json({ error: "Not found" }, 404);
      }
      // A conversation node, or a private channel node, exists for its
      // members only — whatever the switch says for a private channel (its
      // shares are a property of the node, not of the harness).
      if (
        containerInPath &&
        parts[0] !== "unsynced" &&
        (await isPrivateContainer(parts[0], containerInPath)) &&
        !(await isContainerMember(parts[0], containerInPath, c.get("userId")))
      ) {
        return c.json({ error: "Not found" }, 404);
      }
    }
    // The nest in the conversation (team chat C7, PO-1198): ask, agent
    // profiles, handoffs — the same rule. Exact segments; `/threads/:id/promote`
    // stays (it works on document threads too).
    const isConversationRoute =
      parts[1] === "ask" ||
      parts[1] === "agent-profiles" ||
      parts[1] === "handoffs" ||
      (parts[1] === "threads" && parts.length === 4 && (parts[3] === "handoff" || parts[3] === "propose"));
    // POST /ask is the exception: without a place it needs only Hootie (Email
    // a nest §5.8), and askNest itself refuses a place while channels are off.
    if (isConversationRoute && parts[1] !== "ask" && !config.EXPERIMENTAL_AGENT_STREAM) {
      return c.json({ error: "Not found" }, 404);
    }
    // Agent profiles are management, not chat content: a server admin keeps them.
    if (isConversationRoute && parts[1] !== "agent-profiles" && (await nestAccess().catch(() => null))?.serverAdmin) {
      return c.json({ error: "Not found" }, 404);
    }
    // Hire and recommendations (PO-1201) are part of the same harness: off
    // means off. Exact segments; GET /agents (C7 profiles) is not this.
    if ((parts[1] === "hire" || (parts[1] === "agents" && parts[2] === "recommendations")) && !config.EXPERIMENTAL_AGENT_STREAM) {
      return c.json({ error: "Not found" }, 404);
    }

    // "unsynced" is a server-admin namespace under /nests, not a nest id.
    // Without this bypass parts[0]="unsynced" is treated as a nest id and the
    // permission resolver 404s every call with "Nest not found". Its own
    // route handlers run the admin-gate check.
    if (parts[0] === "unsynced") return next();

    const nestId = parts[0];
    const userId = c.get("userId");
    const nestScope = c.get("nestScope");

    // MCP transport (POST /nests/:id/mcp): the client speaks JSON-RPC, so a
    // plain `{error}` JSON body surfaces in the client UI as a generic
    // "no tools found" / connection failure with no explanation. Wrap gate
    // denials for this path in a JSON-RPC error envelope (echoing the
    // request id when parseable) so the client shows WHY the connection
    // failed — wrong key scope, missing license, no access.
    const isMcpTransport = parts.length === 2 && parts[1] === "mcp";
    // Archive and restore are gated in the route by requireNestCaretaker (the
    // owner, or the license admin as caretaker of the commons) — strictly
    // narrower than 'write'. Both the open-mode branch and the tier block below
    // exempt them, because an archived nest caps every caller at 'read' and a
    // 'write' requirement here would strand a nest that could never be
    // restored.
    //
    // DELETE /nests/:id is NOT listed: it is `parts.length === 1`, which the
    // guard above returns on, so it never reaches this middleware at all — its
    // only gate is requireNestCaretaker, archived or not.
    const isNestLifecycleAction =
      parts.length === 2 &&
      c.req.method === "POST" &&
      (parts[1] === "archive" || parts[1] === "restore");
    // Pinning is read-tier: a pin is the caller's own bookmark, changes nothing
    // about the nest and is visible to nobody else, so anyone who can open the
    // nest may pin it — a viewer most of all, since they are the likeliest to
    // be watching a handful of nests they cannot edit. The handler still
    // refuses a caller with no access at all, so this is not an existence
    // oracle for nest ids. Declared up here because the grant-only branch below
    // needs it too, and that runs before the tier block.
    const isPinAction = parts.length === 2 && parts[1] === "pin";
    const deny = async (
      status: 403 | 404 | 503,
      error: string,
      extra?: Record<string, unknown>,
    ) => {
      if (!isMcpTransport) return c.json({ error, ...extra }, status);
      // Reading the body here is safe even though the MCP transport also
      // consumes it downstream: Hono caches the parsed body on the request,
      // and on this path we return WITHOUT calling next() anyway. If the
      // body-reading strategy upstream ever changes, id echoing degrades to
      // null — never a thrown error.
      let id: string | number | null = null;
      let tool: unknown;
      try {
        const body = await c.req.json();
        id = body?.id ?? null;
        tool = body?.params?.name;
      } catch {
        /* unparseable body — id stays null */
      }
      // context_memory_rules answers no access, and another nest's key, as a
      // missing nest with its own code (Memory access table §7.3).
      if (tool === "context_memory_rules" && (status === 404 || (nestScope && nestScope !== nestId))) {
        return c.json({ jsonrpc: "2.0", id, error: { code: -32000, message: "not_found: Nest not found." } }, 404);
      }
      // Fold the human-facing `reason` into the message — the envelope's
      // `message` string is all most MCP clients display.
      const message =
        typeof extra?.reason === "string" ? `${error} — ${extra.reason}` : error;
      return c.json(
        { jsonrpc: "2.0", id, error: { code: -32000, message } },
        status,
      );
    };

    if (nestScope && nestScope !== nestId) {
      return deny(
        403,
        `API key not authorized for this nest — this key is scoped to nest "${nestScope}". Use that nest's MCP URL, or mint a user-level key in the Connect dialog.`,
      );
    }

    // Kill switch or offline limit: block writes but allow reads
    // Only admins hear why; everyone else gets the neutral read-only line.
    if ((isSuspended() || getOfflineLock()) && !isGetLike) {
      const denial = await readOnlyDenial(userId);
      if (denial) return deny(503, denial.error, denial.extra);
    }

    // License gate: block writes until a valid PromptOwl key is
    // installed via /license/install — unless the server is within the Free
    // tier (readOnlyDenial → writesAllowed). Reads stay open for plain
    // node/nest browsing — but governance endpoints (stewards,
    // review-queue, approve/reject, version history, capability
    // checks) are admin features and stay locked regardless of HTTP
    // method.
    {
      const path = c.req.path;
      // `/comments` and `/activity` must be matched as complete trailing route
      // segments, NOT substrings — a node id is `nodes/<slug>` and a title like
      // "Comments Draft" yields slug `comments-draft`, whose path contains the
      // substring `/comments`. Anchor to the actual comment/activity route
      // shapes so a node slug can't masquerade as a governance action (see the
      // matching guard in the permission block below).
      const isCommentPath =
        /\/comments$/.test(path) ||
        /\/comments\/[^/]+\/resolve$/.test(path);
      // The task log is a slice of the same timeline.
      const isActivityPath = /\/(activity|task-log)$/.test(path);
      // The activity feed serves the review queue's rows under another URL
      // (/nests/:id/feed?filter=changes), so it must sit behind the same
      // license gate as /review-queue. Match the exact nest-scoped route
      // shape via the already-split path segments — NOT includes("/feed"),
      // which a node slug like nodes/product-feed would false-positive
      // (parts = [nestId, "feed"] only for the real feed route).
      const isFeedPath = parts.length === 2 && parts[1] === "feed";
      // The deletion-request queue is a governance view like /review-queue.
      // Exact segment match (not includes) so a node slugged
      // "deletion-requests" can't drag plain node reads behind the gate.
      const isDeletionQueuePath =
        parts.length === 2 && parts[1] === "deletion-requests";
      // The agent-activity stream and its undo (CU-wdqcq0314v) are governance
      // views over version history. Exact segments, so a node slugged
      // "agent-activity" stays an ordinary node read.
      const isAgentActivityPath =
        parts[1] === "agent-activity" &&
        (parts.length === 2 || (parts.length === 3 && parts[2] === "undo"));
      // Server-level MCP twins of these reads are gated by
      // SERVER_LICENSED_READ_TOOLS (src/mcp/server-routes.ts): keep in step.
      const isGovernance =
        path.includes("/stewards") ||
        path.includes("/review-queue") ||
        path.includes("/versions") ||
        path.includes("/reviews") ||
        path.includes("/submit-review") ||
        path.includes("/cancel-review") ||
        path.includes("/approve") ||
        path.includes("/reject") ||
        path.includes("/can-access") ||
        path.includes("/can-approve") ||
        path.includes("/can-edit") ||
        // Push Confirmation Gate — the per-key allowlist is a governance
        // surface, licensed like /review-queue (even on GET). /pending-pushes
        // is deliberately NOT here: see isPushRelease below.
        path.includes("/push-allowlist") ||
        isCommentPath ||
        isActivityPath ||
        isFeedPath ||
        // The nest's Stream (PO-1629) holds the review queue and the feed:
        // licensed like both, even on GET. Exact segment, so a node slugged
        // "stream" stays an ordinary node read.
        (parts.length === 2 && parts[1] === "stream") ||
        isDeletionQueuePath ||
        isAgentActivityPath ||
        // Document pins (CU-wdqcq02crw) are a curation surface, licensed like
        // the governance views even on GET. Exact segment (parts[1]).
        parts[1] === "pins" ||
        // Channels (PO-1179) are a collaboration view over comment threads,
        // licensed like /comments and /feed even on GET. Exact segment.
        parts[1] === "channels" ||
        parts[1] === "agent-handles" ||
        parts[1] === "messages" ||
        // Team chat C2 (PO-1197): conversations and the chat routes, the same way.
        parts[1] === "conversations" ||
        (parts[1] === "chat" && parts.length >= 3);
      // Releasing a held push is exempt from the license gate — listing,
      // reading, confirming and rejecting alike. POST /publish is unlicensed,
      // so on a gated nest a lapsed license would hold every push at 202 and
      // then 503 the only routes that can let them through: the nest stops
      // accepting writes with no in-product way back. The gate itself is what
      // the license buys; draining what it already holds must never be.
      const isPushRelease = path.includes("/pending-pushes");
      const needsLicense =
        !isPushRelease && (!isGetLike || isGovernance);
      if (needsLicense && !(await licensedReadsAllowed())) {
        const denial = await readOnlyDenial(userId);
        if (denial) return deny(503, denial.error, denial.extra);
      }
    }

    // In open mode, everyone gets owner-level access — but archiving is not an
    // access rule, it is a property of the nest, so it binds here too. This
    // branch returns before the permission merge below, so the cap that makes
    // an archived nest read-only never reaches it; without this check, open
    // mode (the local/LAN posture where an MCP agent is most likely to be
    // pointed straight at a nest) could still write to a nest that was
    // archived precisely to stop that.
    //
    // One indexed lookup on the hot path, and the full rule only for the rare
    // archived nest: everything but a GET is refused, except the lifecycle
    // actions that must survive archiving (restore, delete).
    if (config.AUTH_MODE === "open") {
      const archived = await isNestArchived(nestId);
      if (archived) {
        if (isMcpTransport) return deny(404, "Nest not found");
        if (c.req.method !== "GET" && !isNestLifecycleAction) {
          return deny(
            403,
            "This nest is archived, so it is read-only. Restore it to make changes.",
            { archived: true },
          );
        }
      }
      c.set("nestPermission", archived ? "read" : "owner");
      return next();
    }

    // One fetch: the permission merge AND whether the caller holds any share
    // grant here, which the grant branches below read off this row instead of
    // re-querying once per branch.
    const access = await nestAccess();
    const permission = access.permission;

    // An archived nest does not exist as far as agents are concerned. It is
    // already absent from every MCP listing (the list helpers skip archived
    // rows), and this closes the by-id path: a pinned nest id or a nest-scoped
    // API key goes dead until the nest is restored. Humans still read it in the
    // web UI — this is the MCP transport only.
    if (access.archived && isMcpTransport) {
      return deny(404, "Nest not found");
    }

    // Document/folder share grant: a caller BELOW nest access may still reach
    // a specific granted node (or a bare nest read, so a shared-doc deep link
    // loads the nest shell). Scoped strictly to the granted node's own
    // routes — a grant on one doc never opens the rest of the nest.
    // targetTail is the path under /nodes/, i.e. the node id + any subresource
    // (versions, comments, annotations) — the same prefix a grant covers.
    // Retrieval/query routes (context, query, search, export) are READ-tier:
    // the body is a query, not a mutation — same class as GET /search &
    // /export. A doc/folder grantee may use them; the handler scopes every
    // result to their granted docs via filterAccessible, exactly like the node
    // list. Deliberately NOT graph/publish (nest-write) or changes/overview
    // (whole-nest views). parts.length===2 pins the exact /nests/:id/<route>.
    // Artifact cards (PO-1181) are a read the same way: POST /cards carries
    // links to resolve, and every card is checked against the caller's own
    // node access, so a doc grantee only ever resolves what they can read.
    const isReadQuery =
      parts.length === 2 &&
      ["context", "query", "table-query", "search", "export", "chat", "cards"].includes(parts[1]);
    // Checking a title or folder against the structure rules reads, never
    // writes: viewers check names in the new-document form. The handler asks
    // for owner/admin itself when the body carries draft rules.
    const isStructureCheck =
      parts.length === 3 && parts[1] === "structure" && parts[2] === "check";

    // CAPABILITY GATE (read-only keys). A key minted read-only must never reach
    // a write or governance mutation on ANY nest — enforced HERE, server-side,
    // not by UI filtering. A "pure read" is a GET, a read-tier query POST
    // (context/query/search/export, above), or the MCP transport (always POST;
    // its per-tool capability gate in mcp/tools.ts blocks the write tools while
    // leaving reads working). Everything else — node create/update/delete,
    // approve/reject/submit-review, comments, annotations, deletion requests,
    // stewards, sharing, sync — is a mutation and is denied. This sits BEFORE
    // the per-route permission resolution below because a read-only credential
    // is denied regardless of how much nest permission the underlying user has.
    // Named system keys never touch the nest's people/settings/credential/
    // automation surfaces, even when their collaborator standing would allow
    // it (CU-wdqcq0538g).
    if (
      c.get("principalKind") === "system" &&
      SYSTEM_DENIED_RESOURCES.has(parts[1])
    ) {
      return deny(
        403,
        "A system key can't manage this nest's people, settings, publishing, keys or automation.",
      );
    }
    // A hired agent's key (a service identity) may read these, never change
    // them: a writer's invite right must not pass to the agent (PO-1692).
    if (
      c.get("principalKind") === "service" &&
      c.req.method !== "GET" &&
      c.req.method !== "HEAD" &&
      SYSTEM_DENIED_RESOURCES.has(parts[1])
    ) {
      return deny(403, "An agent key can't change this nest's people, settings, publishing, keys or automation.");
    }

    if (c.get("keyCapability") === "read") {
      const isPureRead =
        isGetLike ||
        // chat can post a mention comment and spends model credits — not a read.
        (isReadQuery && parts[1] !== "chat") ||
        isMcpTransport;
      // An app's token with nests:read only (PO-1969): the same gate, in the
      // words of RFC 6750 §3.1, naming the scope that would do.
      if (!isPureRead && isOAuthApp(c))
        return insufficientScope(c, SCOPE_WRITE, "This app was connected to read only. Reconnect it with nests:write to make changes.");
      if (!isPureRead) {
        return deny(
          403,
          "This API key is read-only and cannot perform write or governance actions.",
          {
            reason:
              "Mint a read-write key (or use a session) for changes. Read-only keys may only read, query, search, and export.",
            capability: "read",
          },
        );
      }
    }

    // MCP transport is read-tier (isMcpTransport, declared above with the
    // deny helper): the Streamable HTTP protocol is ALWAYS POST — even
    // initialize and tools/list — so the generic non-GET 'write' bump below
    // must skip it or read-only collaborators lose the whole MCP surface.
    // Every mutating tool re-checks its own permission inside runTool
    // (create/edit via stewardship, approve/reject via canUserApprove,
    // stewards/sharing/sync via their own admin checks).

    let grantRole: "read" | "write" | null = null;
    let grantNestVisible = false;
    if (permission === "none") {
      if (parts[1] === "nodes" && parts.length >= 3) {
        let targetTail = parts.slice(2).join("/");
        try {
          targetTail = decodeURIComponent(targetTail);
        } catch {
          /* malformed escape — resolve as-is */
        }
        grantRole = await resolveNodeGrant(nestId, userId, targetTail);
      } else if (parts.length === 1 && c.req.method === "GET") {
        // GET /nests/:id (bare) — let a grantee see the nest name so a shared
        // link resolves; the node LIST stays filtered to their grants.
        grantNestVisible = access.hasGrant;
      } else if (
        parts[1] === "nodes" &&
        parts.length === 2 &&
        c.req.method === "GET"
      ) {
        // GET /nests/:id/nodes (the list) — allowed for grantees; the handler
        // (listNodesForCaller) filters to only the nodes they're granted.
        grantNestVisible = access.hasGrant;
      } else if (isReadQuery) {
        // Retrieval routes — a grantee may query/search/context/export; the
        // handler's filterAccessible scopes every result to their grants, so
        // they can never read past what they were shared (same as the list).
        grantNestVisible = access.hasGrant;
      } else if (
        parts[1] === "access-requests" &&
        ((parts.length === 2 && c.req.method === "POST") ||
          (parts.length === 3 && parts[2] === "mine" && c.req.method === "GET"))
      ) {
        // Asking for more access (CU-wdqcq041jn), for someone who reaches this
        // nest only through a document or folder share — the person a refused
        // write most often stops. Filing and reading back their OWN request is
        // all this opens; the service 404s a target they can't see, and
        // deciding stays owner/admin-only in the handler.
        grantNestVisible = access.hasGrant;
      } else if (
        parts[1] === "review-queue" &&
        ((parts.length === 2 && c.req.method === "GET") ||
          (parts.length === 3 && parts[2] === "bulk" && c.req.method === "POST"))
      ) {
        // The review queue (walk-through 2, B-2), for a document or tag steward
        // and anyone else who reaches this nest only through a share: My Work
        // opens their review there. The handler narrows it to what they may
        // decide or asked for themselves, so it shows nothing of the nest past
        // their own rows (the roster stays closed: canSeeRoster). The row's
        // Publish goes through the batch route, which decides each document
        // through the same approve/reject, so it decides only theirs.
        grantNestVisible = access.hasGrant;
      } else if (parts[1] === "pins") {
        // Document pins (CU-wdqcq02crw), for someone who reaches this nest only
        // through a document or folder grant: the list is narrowed to the
        // documents they can read (filterAccessible), a personal pin needs read
        // access to its document, and editorial writes are refused in the
        // handler — so this opens nothing past their grants.
        grantNestVisible = access.hasGrant;
      } else if (isPinAction) {
        // Pinning, for someone who reaches this nest only through a document or
        // folder grant. They see the nest on their dashboard, so they see its
        // pin control — and a control that 404s is worse than no control. The
        // pin touches nothing they can't already reach: it is their own
        // bookmark on a nest already listed for them, and it grants no wider
        // read. effectiveAccess in nests/routes.ts already resolves a grantee
        // to "read" for exactly this class of route; this is the middleware
        // half of that same rule.
        grantNestVisible = access.hasGrant;
      } else if (parts[1] === "assets" && parts.length === 3 && isGetLike) {
        // GET /nests/:id/assets/<file> — media is per nest, not per document
        // (PO-1969 decision, 2026-12-19): the images and video embedded in the
        // documents a grantee was shared load for them too.
        grantNestVisible = access.hasGrant;
      } else if (
        (parts[1] === "definitions" || parts[1] === "fields") &&
        parts.length === 2 &&
        c.req.method === "GET"
      ) {
        // GET /nests/:id/definitions — the nest's glossary. Unlike node
        // routes this isn't per-document content to scope with
        // filterAccessible, it's shared vocabulary a doc/folder grantee
        // needs to make sense of whatever they were granted (e.g. a term
        // referenced by their node). Same visibility rule as the bare nest
        // read and node list: any grant on this nest is enough to read it.
        grantNestVisible = access.hasGrant;
      }
      if (!grantRole && !grantNestVisible) {
        // Same message for "doesn't exist" and "no access" — existence oracle.
        return deny(404, "Nest not found", {
          reason:
            "The nest id may be wrong, or these credentials have no access to it. Ask the nest owner to share the nest with you, then reconnect.",
        });
      }
    }

    // A nest VIEWER can hold a write share on one document or folder (an
    // approved access request is exactly that). The share has to count on that
    // node's write routes too, or the grant would read as access and refuse
    // every edit. Reads don't need it — the viewer already reads the nest.
    if (
      permission === "read" &&
      !grantRole &&
      access.hasGrant &&
      parts[1] === "nodes" &&
      parts.length >= 3 &&
      c.req.method !== "GET"
    ) {
      let targetTail = parts.slice(2).join("/");
      try {
        targetTail = decodeURIComponent(targetTail);
      } catch {
        /* malformed escape — resolve as-is */
      }
      grantRole = await resolveNodeGrant(nestId, userId, targetTail);
    }

    let required: NestPermission = "read";
    const path = c.req.path;
    // Stewardship endpoints run their own per-row permission checks
    // (steward role). Bumping every non-GET to "write" here blocks
    // reviewers — who legitimately have read-only collaborator access
    // plus a reviewer steward row — before their handler can even
    // decide. Let read-permission users through for these paths and
    // trust the handler.
    // The batch approve/reject belongs here for the same reason: it is a
    // wrapper over those per-document decisions and re-checks every item
    // through them.
    //
    // Every exemption in this block names an ACTION, and every such action is
    // a POST. So each one is matched as a POST on that action's own route
    // shape — never as a substring of the path, and never for another method.
    // A node id comes from the document's title and folder: "Approved
    // Vendors" is `nodes/approved-vendors` and "Comments" is `nodes/comments`,
    // so a substring match (`path.includes("/approve")`) or a method-blind
    // suffix match (`/\/comments$/`) left PATCH/DELETE/move on those documents
    // at "read" — a route whose handler trusts this middleware (PO-1193).
    const isPost = c.req.method === "POST";
    // A node action: POST /nests/:id/nodes/<node id…>/<action>.
    const nodeAction =
      isPost && parts[1] === "nodes" && parts.length >= 4
        ? parts[parts.length - 1]
        : null;
    const isStewardActionPath =
      (nodeAction !== null && STEWARD_NODE_ACTIONS.has(nodeAction)) ||
      (isPost && parts.length === 3 && parts[1] === "review-queue" && parts[2] === "bulk") ||
      (isPost && parts.length === 3 && parts[1] === "agent-activity" && parts[2] === "undo");
    // Confirm/reject a held push (Push Confirmation Gate) is admitted at
    // read-tier so a read-only reviewer steward can decide it; the handler's
    // own canConfirmPush is the real gate (submitter OR reviewer/owner/admin).
    const isPushDecisionPath =
      isPost &&
      parts.length === 4 &&
      parts[1] === "pending-pushes" &&
      (parts[3] === "confirm" || parts[3] === "reject");
    // Hosted-artifact annotations are a read-tier collaboration action:
    // anyone who can SEE the artifact (notably read-only reviewers — the people
    // most likely to annotate) may open a thread, reply, resolve or reopen.
    // Handlers re-check node read-access; don't bump these POSTs to "write".
    //   POST …/annotations                        → create thread
    //   POST …/annotations/:id/{comments,resolve,reopen}
    //   POST …/annotations/:id/comments/:commentId/{edit,delete}
    //   POST …/annotations/:id/comments/:commentId/reactions[/remove]
    const isAnnotationAction =
      isPost &&
      (/\/annotations$/.test(path) ||
        /\/annotations\/[^/]+\/(comments|resolve|reopen)$/.test(path) ||
        /\/annotations\/[^/]+\/comments\/[^/]+\/(edit|delete)$/.test(path) ||
        /\/annotations\/[^/]+\/comments\/[^/]+\/reactions(\/remove)?$/.test(path));
    // Marking a channel read (PO-1189) is the caller's own bookmark, like a
    // pin: anyone who can read the channel may, a read-only member most of
    // all. The handler checks channel access. Exact segments.
    //   POST /nests/:id/channels/:name/read
    const isChannelReadMark =
      parts.length === 4 && parts[1] === "channels" && parts[3] === "read" && c.req.method === "POST";
    // Turning the channel's agent OFF is for any member, a read-only one
    // included (cold start story 2, PO-1550; decision D4, PROPOSED). The
    // service refuses everything but `enabled: false` below owner/admin, and
    // says who can turn it on. Exact segments:
    //   PUT /nests/:id/channels/:name/watch
    const isChannelWatchSet =
      parts.length === 4 && parts[1] === "channels" && parts[3] === "watch" && c.req.method === "PUT";
    // Acting on a channel message (PO-1196: react, edit or delete one's own,
    // pin, save) is for every person added to the nest, a read-only
    // collaborator included, so these stay at read tier; the service applies
    // the posting rule and the author rule. A read-only API key is refused
    // above by the capability gate. Exact segments:
    //   /nests/:id/channels/:name/messages/:id[/…]
    const isChannelMessageAction = parts.length >= 5 && parts[1] === "channels" && parts[3] === "messages";
    // Team chat C2 (PO-1197): messaging is for everyone added to the nest, a
    // read collaborator included, so these POSTs stay at read tier and each
    // handler applies its own rule (membership; owner/admin for the nest's
    // chat setting and for making a channel private). A read-only API key is
    // refused earlier, by the capability gate.
    //   POST /nests/:id/conversations[/:cid/(read|leave|members)]
    //   POST /nests/:id/channels/:name/(members|join|leave|private)
    //   POST|PATCH /nests/:id/chat/(settings|presence|typing)
    const isChatAction =
      c.req.method !== "GET" &&
      (parts[1] === "conversations" ||
        (parts[1] === "chat" && parts.length === 3 && ["settings", "presence", "typing"].includes(parts[2])) ||
        (parts.length === 4 && parts[1] === "channels" && ["members", "join", "leave", "private"].includes(parts[3])));
    // Remember this / correct (team chat C6, PO-1199): admitted at read tier
    // so a read-only member reaches the service and is told to ask a writer
    // (AC-C6-04); the service holds the real gate (canCreateInNest /
    // canUserEdit), as promote's does. Exact segments.
    //   POST /nests/:id/threads/:threadId/{remember,correct}
    const isMemoryAction =
      parts.length === 4 && parts[1] === "threads" && (parts[3] === "remember" || parts[3] === "correct") && c.req.method === "POST";
    // Asking the nest from a thread and handing a thread off (team chat C7,
    // PO-1198) are member actions like posting: a read-only collaborator may.
    // The handlers check membership and channel access; a read-only API key
    // is already refused above (not a pure read). Exact segments.
    //   POST /nests/:id/ask · /threads/:threadId/handoff · /handoffs/:id/{accept,done}
    const isConversationMemberAction =
      c.req.method === "POST" &&
      ((parts.length === 2 && parts[1] === "ask") ||
        (parts.length === 4 && parts[1] === "threads" && parts[3] === "handoff") ||
        (parts.length === 4 && parts[1] === "handoffs" && (parts[3] === "accept" || parts[3] === "done")));
    // Dismissing a recommendation (PO-1201) is the caller's own mark, like a
    // channel read mark: a read-only member may. The handler checks membership.
    //   POST /nests/:id/agents/recommendations/:id/dismiss
    const isRecommendationDismiss =
      parts.length === 5 && parts[1] === "agents" && parts[2] === "recommendations" && parts[4] === "dismiss" && c.req.method === "POST";
    // A person's own email switch for the nest (PRD §5.5.2): read tier, like
    // the rest of what is theirs alone.
    const isOwnEmailSwitch = parts.length === 3 && parts[1] === "email" && parts[2] === "me";
    // Commenting is a read-tier collaboration action: anyone who can see the
    // node may leave or resolve a comment. Don't bump these POSTs to "write"
    // (that would block read-only reviewers — the people most likely to
    // comment). The handler/service own any finer-grained rules.
    //
    // Match `/comments` as a complete trailing route segment, NOT a substring:
    // a node id is `nodes/<slug>` and a title like "Comments Draft" → slug
    // `comments-draft` → path `…/nodes/comments-draft` contains `/comments`.
    // A substring match left `required` at "read", letting a read-only
    // collaborator PATCH/DELETE any node whose slug starts with "comments".
    // POST only, for the same reason: a document titled "Comments" IS
    // `…/nodes/comments`, and only a POST there reaches the comment handler.
    const isCommentAction =
      isPost &&
      (/\/comments$/.test(path) ||
        /\/comments\/[^/]+\/resolve$/.test(path));
    // Flagging a node for deletion is admitted at read-tier HERE so the
    // handler can answer 404-then-403 in the right order (a caller who can't
    // see the node must not learn it exists). The real gate is the handler's
    // own editor check — canRequestDeletion in access-guard.ts — so a viewer
    // gets through this line and is refused there. Resolving the flag
    // (/deletion-requests/:id/{delete,decline}) is NOT here — it stays at
    // 'write', the same tier DELETE /nodes/:id requires.
    // Withdrawing your OWN request (/deletion-requests/:id/withdraw) is also
    // admitted at read-tier — you don't need write access to undo your own
    // flag. The handler validates ownership (withdrawnBy === requestedBy).
    const isDeletionRequestAction =
      isPost &&
      (/\/request-deletion$/.test(path) ||
        /\/deletion-requests\/[^/]+\/withdraw$/.test(path));
    // Asking for access is what a viewer does (CU-wdqcq041jn), so the whole
    // /access-requests surface sits at read tier. Approve/deny are refused in
    // the handler for anyone but the owner, a nest admin or the server admin.
    // Exact resource segment, so a node slugged "access-requests" stays a node.
    const isAccessRequestAction = parts[1] === "access-requests";
    // Custom field definitions: a nest-wide reviewer steward may define them
    // while holding only read collaborator access, so writes are admitted at
    // read tier and gated in the handler (assertCanManageFields), which also
    // refuses an archived nest. Exact resource segment.
    // ANY route added under /fields inherits this bypass — every handler in
    // src/nests/field-routes.ts must call assertCanManageFields itself
    // (test/custom-fields.test.ts pins read collaborators, editor stewards
    // and tag-scoped reviewers at 403).
    const isFieldDefinitionAction = parts[1] === "fields";
    // isNestLifecycleAction (archive/restore) is defined above, next to
    // isMcpTransport — the open-mode branch needs it too, and that branch runs
    // before this point.
    // The steward roster — list, assign, remove, sync — is restricted to the
    // server (license) admin plus the nest owner/admin collaborators, so an
    // owner can delegate vault people-management by granting admin. All
    // methods on /nests/:id/stewards are gated. The node-level resolve route
    // (/nodes/:id/stewards) stays readable so the editor UI can resolve a
    // caller's per-node role.
    const isStewardRoster =
      path.includes("/stewards") && !path.includes("/nodes/");
    // Gate on the caller's UNCAPPED standing (rawPermission folds the
    // license/super admin into "admin", so owner/admin covers server admin,
    // nest owner, and admin collaborators — same rule as canManageStewards).
    // The archive cap would otherwise turn the owner into "read" here and
    // tell them they lack a permission they hold; an archived nest keeps its
    // roster readable and refuses changes as archived, like everything else.
    if (
      isStewardRoster &&
      access.rawPermission !== "owner" &&
      access.rawPermission !== "admin"
    ) {
      return c.json(
        {
          error:
            "You don't have permission to manage stewards. Only a nest admin, the nest owner, or the server admin can do this.",
        },
        403,
      );
    }
    if (isStewardRoster && access.archived && c.req.method !== "GET") {
      return deny(
        403,
        "This nest is archived, so it is read-only. Restore it to change stewards.",
        { archived: true },
      );
    }
    // Match the resource as an exact path segment, NOT a substring: a node id
    // is derived from the doc title (e.g. "Collaborators Guide" → slug
    // `collaborators-guide`), so a substring `path.includes("/collaborators")`
    // would wrongly gate `…/nodes/collaborators-guide` as a collaborators route
    // and 403 a write user editing that doc. parts[1] is the resource segment.
    const resource = parts[1];
    if (
      resource === "visibility" ||
      resource === "reader-mode" ||
      resource === "branding" ||
      // site (CU-wdqcq05jhm): the public docs site's domain, URLs and SEO —
      // what the nest says about itself on the open web.
      resource === "site" ||
      // headless (CU-wdqcq0314u): publishing API-only and minting access keys
      // decide who can read the nest — the same owner/admin tier as visibility.
      resource === "headless" ||
      // agent-webhooks (PO-1181): where this nest's agent @mentions are
      // POSTed, with the secret that signs them — every method, GET included.
      resource === "agent-webhooks" ||
      // instructions (CU-wdqcq05mty): CONTEXT.md is what every agent reads
      // first, so changing it is owner/admin. Reading stays at read tier.
      (resource === "instructions" && c.req.method !== "GET") ||
      // settings: changing them is owner/admin (nests/routes.ts). At write
      // tier a reader was told to request write access, which would not let
      // them change settings either (walk-through W-11).
      (resource === "settings" && c.req.method !== "GET")
    ) {
      // reader-mode: the nest owner/admin collaborator AND the server admin
      // may configure it — this "admin" tier already covers both
      // (resolveNestPermission maps the server/super admin to "admin" too),
      // so the handler needs no further hard-gating past this middleware.
      // branding (CU-wdqcq02ptm): same owner/admin tier; its handler adds
      // the server-admin-only hide_powered_by check.
      required = "admin";
    } else if (resource === "collaborators") {
      // Viewing the roster (GET) and inviting (POST) are open to write+
      // collaborators: the Collaborators tab loads the roster and lets editors
      // bring people in — you no longer need to be a nest admin. Kept at write
      // (not read) so a public nest's read tier can't enumerate member emails.
      // The escalation cap — you can't grant above your own level — is enforced
      // in addCollaborator. Changing or removing existing collaborators
      // (PATCH/DELETE) stays admin-only, per the ticket's governance rule.
      required = c.req.method === "GET" || c.req.method === "POST"
        ? "write"
        : "admin";
    } else if (resource === "teams") {
      // Team shares change who can reach the nest. Listing exposes member
      // emails (like the collaborator roster) → 'write'; sharing/unsharing a
      // whole team (which may include admin-role members) → 'admin'.
      required = c.req.method === "GET" ? "write" : "admin";
    } else if (parts[1] === "hooks") {
      // Hook rows carry trigger capability (the token fires runs, which is
      // a write-tier action) — reading the list must not be a read-tier
      // privilege escalation.
      required = "write";
    } else if (
      !isGetLike &&
      !isStewardActionPath &&
      !isPushDecisionPath &&
      !isCommentAction &&
      !isDeletionRequestAction &&
      !isAccessRequestAction &&
      !isFieldDefinitionAction &&
      !isNestLifecycleAction &&
      !isPinAction &&
      // Document pins: personal pins need only read access; editorial writes
      // are gated in the handler (assertCanCurate) — a nest-wide reviewer
      // steward may hold only read collaborator access.
      !isDocPinsPath &&
      !isAnnotationAction &&
      !isChannelReadMark &&
      !isChannelWatchSet &&
      !isChannelMessageAction &&
      !isChatAction &&
      !isMemoryAction &&
      !isConversationMemberAction &&
      !isRecommendationDismiss &&
      !isOwnEmailSwitch &&
      !isReadQuery &&
      !isStructureCheck &&
      !isMcpTransport
    ) {
      required = "write";
    }

    // Editor steward bypass for nest-read callers: PATCH/DELETE (and the
    // POST .../revert and .../move actions) allowed when an editor row
    // covers the node; POST to create a node allowed only for nest-scope
    // editors.
    const isNodeAction =
      c.req.method === "POST" &&
      parts.length >= 4 &&
      (parts[parts.length - 1] === "revert" ||
        parts[parts.length - 1] === "move" ||
        // Row ops on a table node are a body edit of that node (tables/row-routes.ts).
        parts[parts.length - 1] === "rows");
    let stewardEditorBypass = false;
    // `!access.archived`: the cap leaves every caller at "read", which is
    // exactly the shape this bypass fires on — without it, archiving would
    // ARM the bypass for write collaborators who also hold an editor row.
    if (
      required === "write" &&
      permission === "read" &&
      !access.archived &&
      parts[1] === "nodes"
    ) {
      const userEmail = await resolveCallerEmail(userId);
      if (
        parts.length >= 3 &&
        (c.req.method === "PATCH" || c.req.method === "DELETE" || isNodeAction)
      ) {
        // Action paths carry a trailing /revert or /move segment — drop it
        // to recover the node id; PATCH/DELETE take the id as-is.
        const idParts = isNodeAction ? parts.slice(2, -1) : parts.slice(2);
        const rawNodeId = idParts.join("/");
        let nodeId = rawNodeId;
        try {
          nodeId = decodeURIComponent(rawNodeId);
        } catch {
          /* malformed escape */
        }
        const resolved = await resolveStewardsForNode(nestId, nodeId);
        stewardEditorBypass = resolved.some(
          (r) =>
            r.steward.userEmail.toLowerCase() === userEmail.toLowerCase() &&
            r.steward.role === "editor",
        );
      } else if (
        c.req.method === "POST" &&
        // POST /nodes (create), POST /nodes/pdf (PDF upload — a create, or
        // a new version of a pdf node) and POST /nodes/office (an Office
        // upload, always a create) share the nest-scope editor rule.
        (parts.length === 2 ||
          (parts.length === 3 && (parts[2] === "pdf" || parts[2] === "office")))
      ) {
        // Empty nodeId: doc/tag branches won't match; nest branch returns all.
        const resolved = await resolveStewardsForNode(nestId, "");
        stewardEditorBypass = resolved.some(
          (r) =>
            r.steward.userEmail.toLowerCase() === userEmail.toLowerCase() &&
            r.steward.role === "editor" &&
            r.steward.scope === "nest",
        );
      }
    }

    // A share grant on the targeted node counts toward the requirement, but
    // only for that node's routes (grantRole is null elsewhere) and never for
    // nest-management routes. grantNestVisible (bare nest read / filtered list)
    // satisfies the read requirement without conferring write.
    const grantLevel = grantRole
      ? permissionLevel(grantRole)
      : grantNestVisible
        ? permissionLevel("read")
        : 0;
    const effectiveLevel = Math.max(permissionLevel(permission), grantLevel);

    // Org contributor (CU-wdqcq05rz6): a person in the organization who holds
    // only READ here may still create a document (POST /nodes) or propose an
    // edit (PATCH /nodes/:id) on an org nest that opted in — and nothing else.
    // Their permission is NOT raised (nestPermission stays 'read', so every
    // other gate refuses them as before); the two handlers see
    // `orgContribution` and route the write through governance/org-contribution
    // (always a draft, always to review). Exact routes only: the node update is
    // the ONLY PATCH under /nodes (test/org-contributors.test.ts pins the route
    // table), and POST with exactly two segments is the create.
    const isContributionRoute =
      parts[1] === "nodes" &&
      ((c.req.method === "POST" && parts.length === 2) ||
        (c.req.method === "PATCH" && parts.length >= 3));
    const orgContribution =
      isContributionRoute &&
      required === "write" &&
      !stewardEditorBypass &&
      permission === "read" &&
      effectiveLevel < permissionLevel("write") &&
      access.orgContributor &&
      credentialMayContribute(c);
    c.set("orgContribution", orgContribution);

    if (
      !stewardEditorBypass &&
      !orgContribution &&
      effectiveLevel < permissionLevel(required)
    ) {
      // The archive cap is what refused this, not the caller's standing —
      // an owner told "your permission: 'read'" on their own nest would go
      // looking for a grant that can't help. Name the real reason, with the
      // same {archived:true} marker the open-mode branch sends.
      if (access.archived && permissionLevel(access.rawPermission) >= permissionLevel(required)) {
        return deny(
          403,
          "This nest is archived, so it is read-only. Restore it to make changes.",
          { archived: true },
        );
      }
      // Someone who can see the target but not change it may ask for the
      // access instead of stopping here (CU-wdqcq041jn). Writes only: a GET
      // held at write tier (the collaborator roster, hooks) is a read the UI
      // makes on its own, not something the person tried to change, and
      // admin-tier routes (visibility, roles) aren't something to request.
      const hint =
        required === "write" &&
        c.req.method !== "GET" &&
        effectiveLevel >= permissionLevel("read")
          ? await accessRequestHint({
              nestId,
              userId,
              target: writeTargetForPath(nestId, parts, c.req.method),
            })
          : null;
      return deny(
        403,
        hint
          ? // Words a person reads: how to ask, not the route (the hint fields carry that for agents).
            `You don't have edit access here. Your permission: '${permission}'. You can ask the nest owner or an admin for write access.`
          : resource === "settings" && required === "admin"
            ? // The settings route's own refusal (nests/routes.ts), said here
              // since this tier check answers first (Email a nest §11).
              "Only a nest admin, the nest owner, or the server license-admin can update nest settings."
            : `You don't have access to perform this action on this nest. Required permission: '${required}', your permission: '${permission}'. Ask the nest owner or a server admin to grant you ${required} access.`,
        {
          required_permission: required,
          your_permission: permission,
          ...hint,
          // For agents and scripts: where the ask goes (people get the words above).
          ...(hint ? { request_access: `POST /nests/${nestId}/access-requests` } : {}),
        },
      );
    }

    // Downstream sees the grant role when it outranks the nest permission — a
    // caller acting purely via a grant (nest permission "none"), or a viewer
    // holding a write share on this node — so node handlers treat them
    // correctly.
    let effectivePermission: NestPermission =
      grantRole && permissionLevel(grantRole) > permissionLevel(permission)
        ? grantRole
        : permission;
    // A read-only key caps the effective permission at 'read', so any handler
    // that keys off nestPermission (and GET /nests/:id, which reports it to the
    // UI) sees the truth: this credential cannot write here. Defense in depth —
    // the pure-read gate above already blocked the mutation; this keeps the
    // reported permission honest and closes any handler that gates on it.
    if (
      c.get("keyCapability") === "read" &&
      permissionLevel(effectivePermission) > permissionLevel("read")
    ) {
      effectivePermission = "read";
    }
    c.set("nestPermission", effectivePermission);
    return next();
  });

  // SECURITY: single containment chokepoint for every node-id-bearing route
  // across the three routers mounted below (governance node ops, annotations,
  // node CRUD). Node ids become filesystem paths in the engine's storage layer
  // (join(nestRoot, id + ".md"), no containment of its own), so a `../` id must
  // be rejected before ANY handler turns it into a read/write/delete — otherwise
  // a caller scoped to one nest reaches another tenant's files. Centralized here
  // (not per-route) so a newly added node route can't silently forget the guard.
  // The greedy {.+} captures the whole remainder incl. any suffix (/versions,
  // /annotations/:id/comments, …); assertSafeNodeId trips on a `..` segment
  // anywhere in it. Non-node routes (create/list POST|GET /nodes) don't match.
  nestsApp.use("/:nestId/nodes/:nodeId{.+}", async (c, next) => {
    assertSafeNodeId(c.req.param("nodeId")!);
    return next();
  });

  // A write a live view's bridge sent (X-CN-Via-View): re-checked here, after
  // the access gate, so the header only ever narrows what the caller may do.
  nestsApp.use("*", viewWriteGuard);

  // A browser opening a node's API URL (a pasted or agent-written link) gets
  // the app's document page, not raw JSON. Such links often drop the `nodes/`
  // id prefix, so that form is tried too. Anything else falls through (CU-wdqcq05rah).
  nestsApp.get("/:nestId/nodes/:nodeId{.+}", async (c, next) => {
    if (c.req.header("Sec-Fetch-Dest") !== "document" || new URL(c.req.url).search) return next();
    const nestId = c.req.param("nestId")!;
    const raw = c.req.param("nodeId")!;
    const userEmail = await resolveCallerEmail(c.get("userId"));
    const { storage } = await engineCache.get(nestId);
    for (const id of raw.startsWith("nodes/") ? [raw] : [raw, `nodes/${raw}`]) {
      if (!(await canReadNode(nestId, id, c.get("userId"), userEmail))) continue;
      const found = await storage.readDocument(id).then(() => true, () => false);
      if (found) return c.redirect(documentWebPath(nestId, id), 302);
    }
    return next();
  });

  // GET /nests/:nestId/trace — the per-nest steward slice of the activity
  // trace: same shape/pagination/filters as GET /admin/trace, but ALWAYS
  // pinned to this nest server-side (a ?nest= query param can't widen it).
  // Authorized for the nest owner / admin collaborators via the same
  // canManageStewards rule the grants + steward-roster routes use (it folds
  // the license admin and super_admins in, and open mode is always allowed).
  // Registered before the sub-routers below so it matches first under the
  // LinearRouter. The nest access middleware above already 404s callers with
  // no access at all; this check downgrades read/write collaborators to 403.
  nestsApp.get("/:nestId/trace", async (c) => {
    const nestId = c.req.param("nestId")!;
    if (!(await canManageStewards(nestId, c.get("userId")))) {
      return c.json(
        {
          error:
            "Only the nest owner, a nest admin, or the server admin can view this nest's activity.",
        },
        403,
      );
    }
    const limitRaw = Number(c.req.query("limit"));
    const offsetRaw = Number(c.req.query("offset"));
    const limit = Number.isFinite(limitRaw) ? limitRaw : 25;
    const offset = Number.isFinite(offsetRaw) ? offsetRaw : 0;
    const { events, total } = await listTraceEvents({
      limit,
      offset,
      kind: c.req.query("kind") as any,
      nestId, // pinned — the caller cannot query outside their nest
      user: c.req.query("user") || undefined,
    });
    return c.json({ count: events.length, total, limit, offset, events });
  });

  // GET /nests/:nestId/activity-log?node=<id> | ?folder=<path> — the admin
  // activity log for one document, one folder, or (neither) the whole nest:
  // who changed, reviewed, commented on, deleted, read, retrieved or exported
  // it (CU-wdqcq03aw2). ?agent=<name> narrows it to one agent ("what did
  // agent X read"); read rows carry the version served. Same guard as /trace above — owner, nest admin, or
  // server admin; everyone else 403. Registered before the sub-routers so it
  // matches first under the LinearRouter.
  nestsApp.get("/:nestId/activity-log", async (c) => {
    const nestId = c.req.param("nestId")!;
    if (!(await canManageStewards(nestId, c.get("userId")))) {
      return c.json(
        { error: "Only the nest owner, a nest admin, or the server admin can view activity." },
        403,
      );
    }
    const node = c.req.query("node");
    const folder = c.req.query("folder");
    if (node && folder !== undefined) {
      throw new ValidationError("Pass node or folder, not both.");
    }
    const scope = node
      ? { nodeId: assertSafeNodeId(node) }
      : folder !== undefined
        ? { folder: normalizeFolder(folder) }
        : {};
    if (scope.folder !== undefined) {
      if (scope.folder === "") delete (scope as { folder?: string }).folder; // the nest root
      else for (const seg of scope.folder.split("/")) {
        if (!seg || seg === "." || seg === "..") throw new ValidationError("invalid folder");
      }
    }
    const typesRaw = c.req.query("type");
    const types = typesRaw
      ? typesRaw.split(",").map((t) => t.trim()).filter(Boolean)
      : undefined;
    if (types?.some((t) => !(ACTIVITY_TYPES as readonly string[]).includes(t))) {
      throw new ValidationError(`type must be one of: ${ACTIVITY_TYPES.join(", ")}`);
    }
    await flushAccessLog(nestId);
    const page = await getScopedActivity({
      nestId,
      scope,
      types: types as ActivityType[] | undefined,
      actor: c.req.query("actor") || undefined,
      agent: (() => {
        const a = c.req.query("agent")?.trim();
        if (a && a.length > 200) throw new ValidationError("agent must be at most 200 characters");
        return a || undefined;
      })(),
      limit: Number(c.req.query("limit") ?? 50),
      offset: Number(c.req.query("offset") ?? 0),
    });
    // A conversation or a private channel the admin is not a member of is
    // not theirs to watch (team chat C2).
    const hidden = await hiddenContainersFor(nestId, c.get("userId"), page.items.map((i: { nodeId?: string | null }) => String(i.nodeId ?? "")));
    return c.json(hidden.size ? { ...page, items: page.items.filter((i: { nodeId?: string | null }) => !hidden.has(String(i.nodeId ?? ""))) } : page);
  });

  // Nest list/CRUD
  nestsApp.route("/", nestRoutes);

  // Nest-scoped sub-routes
  // Governance nest-level routes (stewards, review-queue)
  nestsApp.route("/:nestId", accessRequestRoutes);
  nestsApp.route("/:nestId", governanceRoutes);
  // Node-level sub-routers all share the /:nestId/nodes base and rely on a
  // greedy /:nodeId{.+} param (node ids are multi-segment paths). Under the
  // LinearRouter (see createApp) the FIRST registered match wins, so mount
  // order = specificity order, longest/most-specific first:
  //   1. annotationRoutes  — /:nodeId/annotations/:threadId/comments, /hosted.
  //      Must precede governanceNodeRoutes: its greedy POST /:nodeId/comments
  //      would otherwise swallow the annotation reply URL (…/annotations/:id/
  //      comments), capturing "…/annotations/:id" as the node id.
  //   2. governanceNodeRoutes — /:nodeId/{approve,reject,submit-review,comments,…}
  //   3. nodeRoutes — CRUD incl. the bare /:nodeId{.+} catch-all, mounted last
  //      so it only matches when no suffix route did.
  //   0. pdfNodeRoutes — POST /pdf (upload) and GET /:nodeId/pdf (the binary).
  //      First, because the /pdf suffix must beat every greedy catch-all; the
  //      GET falls through (next()) when the id is not a pdf node, so a
  //      document whose own id ends in /pdf still reads.
  nestsApp.route("/:nestId/nodes", pdfNodeRoutes);
  //   0b. viewRoutes — GET /:nodeId/view/hosted and /:nodeId/view/blocks/:id/hosted
  //      (§1.12 view serving). Before annotationRoutes, whose greedy
  //      /:nodeId{.+}/hosted would read "<viewId>/view" as the node id; it
  //      falls through (next()) when the id is not a view node.
  nestsApp.route("/:nestId/nodes", viewRoutes);
  //   0c. tableRowRoutes — POST /:nodeId/rows (row ops on a table node). The
  //      /rows suffix must beat nodeRoutes' greedy catch-all; no other router
  //      has a POST …/rows.
  nestsApp.route("/:nestId/nodes", tableRowRoutes);
  //   0c. officeNodeRoutes — POST /office (a .pptx/.docx/.xlsx upload), same reason.
  nestsApp.route("/:nestId/nodes", officeNodeRoutes);
  nestsApp.route("/:nestId/nodes", annotationRoutes);
  nestsApp.route("/:nestId/nodes", governanceNodeRoutes);
  nestsApp.route("/:nestId/nodes", nodeRoutes);
  // Push Confirmation Gate — MUST precede queryRoutes so this /publish (the
  // gated one) wins under the LinearRouter (first registered match wins).
  // Also owns /pending-pushes* and /push-allowlist.
  nestsApp.route("/:nestId", pushRoutes);
  nestsApp.route("/:nestId", queryRoutes);
  // Hootie chat — read-tier like /context (it IS /context plus a model call).
  nestsApp.route("/:nestId", hootieRoutes);
  nestsApp.route("/:nestId", sharingRoutes);
  nestsApp.route("/:nestId", emailMeRoutes);
  // Service desk (SERVICE_DESK_ENABLED): requests, replies, notes, held mail, settings.
  nestsApp.route("/:nestId/service-desk", serviceDeskRoutes);
  nestsApp.route("/:nestId", headlessRoutes);
  nestsApp.route("/:nestId", brandingRoutes);
  nestsApp.route("/:nestId", instructionsRoutes);
  nestsApp.route("/:nestId", siteSettingsRoutes);
  nestsApp.route("/:nestId/grants", grantRoutes);
  // "publications" (not "/publish") — POST /:nestId/publish is already taken by
  // the nest-snapshot endpoint in query-routes. These manage per-document
  // public links; the public render surface is the top-level /p route above.
  nestsApp.route("/:nestId/publications", publishRoutes);
  nestsApp.route("/:nestId/teams", nestTeamRoutes);
  nestsApp.route("/:nestId/boards", boardRoutes);
  nestsApp.route("/:nestId/fields", fieldRoutes);
  nestsApp.route("/:nestId/pins", pinRoutes);
  nestsApp.route("/:nestId/channels", channelRoutes);
  // Team chat C2 (PO-1197): channel membership beside the channel routes,
  // conversations, and the chat settings / presence / typing / event stream
  // (beside Hootie's POST /chat).
  nestsApp.route("/:nestId/channels", channelMembershipRoutes);
  nestsApp.route("/:nestId/conversations", conversationRoutes);
  nestsApp.route("/:nestId/chat", chatRoutes);
  // The agent handles a composer can offer (PO-1189): members only, checked
  // in the handler.
  nestsApp.route("/:nestId/agent-handles", agentHandleRoutes);
  // Message permalink lookup (PO-1196): members only, checked in the handler.
  nestsApp.route("/:nestId/messages", messageLookupRoutes);
  // Agent team stream S3 (PO-1181): artifact cards, agent wake-up targets,
  // promote a thread to a node. Not behind the channels switch — cards,
  // wake-up and promote work on document comment threads too.
  nestsApp.route("/:nestId/cards", cardRoutes);
  nestsApp.route("/:nestId/agent-webhooks", agentWebhookRoutes);
  // Hire agents and recommend them (PO-1201, team chat C10). Mounted before
  // any /agents/:handle route (C7 profiles) so "recommendations" is never
  // read as a handle.
  nestsApp.route("/:nestId/hire", hireRoutes);
  nestsApp.route("/:nestId/agents/recommendations", recommendationRoutes);
  nestsApp.route("/:nestId/threads", promoteRoutes);
  // Memory snowball (team chat C6, PO-1199): remember this / correct on
  // any thread (document threads too, like promote); the decision ledger;
  // the channel knowledge view and the channel watcher (these two follow
  // the channels switch through the middleware above).
  nestsApp.route("/:nestId/threads", memoryThreadRoutes);
  nestsApp.route("/:nestId/decisions", decisionRoutes);
  nestsApp.route("/:nestId/channels", memoryChannelRoutes);
  // Cold start story 2 (PO-1550): the nest agent's name.
  nestsApp.route("/:nestId/nest-agent", nestAgentRoutes);
  // Cold start story 4 (PO-1552): every Approve always in the nest (owner/admin) or your own.
  nestsApp.route("/:nestId/approve-always", approveAlwaysRoutes);
  // The nest in the conversation (team chat C7, PO-1198): ask, agent
  // profiles, handoffs. Behind the channels switch (middleware above).
  nestsApp.route("/:nestId", agentRoutes);
  nestsApp.route("/:nestId/contributions", contributionRoutes);
  nestsApp.route("/:nestId/edge-types", edgeTypeRoutes);
  nestsApp.route("/:nestId/edges", edgeRoutes);
  nestsApp.route("/:nestId/run", runTriggerRoutes);
  nestsApp.route("/:nestId/runs", runListRoutes);
  // Agent control room (po-1186): register an outside agent, the nest's
  // decision ledger (+ export) and its rollups.
  nestsApp.route("/:nestId/agents", agentRegisterRoutes);
  nestsApp.route("/:nestId/ledger", nestLedgerRoutes);
  nestsApp.route("/:nestId/rollups", nestRollupRoutes);
  nestsApp.route("/:nestId/schedules", scheduleRoutes);
  // The distill schedules that write into this nest (the nest header badge).
  nestsApp.route("/:nestId/distill-schedules", nestDistillScheduleRoutes);
  nestsApp.route("/:nestId/metacognition", metacognitionRoutes);
  nestsApp.route("/:nestId/env", envRoutes);
  nestsApp.route("/:nestId/connectors", connectorRoutes);
  nestsApp.route("/:nestId/hooks", hookNestRoutes);
  nestsApp.route("/:nestId/definitions", definitionRoutes);
  nestsApp.route("/:nestId/structure", structureRoutes);
  nestsApp.route("/:nestId/assets", assetRoutes);
  nestsApp.route("/:nestId/originals", originalRoutes);
  nestsApp.route("/:nestId/systems", nestSystemRoutes);
  nestsApp.route("/:nestId/mcp", mcpRoutes);

  app.route("/nests", nestsApp);

  // /.well-known/* — discovery namespace, never an SPA route. Must 404 ahead
  // of the catch-all below: OAuth/OIDC discovery clients JSON.parse the body
  // unconditionally, so answering with the index.html shell crashes them with
  // `Unexpected token '<', "<!DOCTYPE "...` instead of falling back cleanly.
  // This server authenticates with Bearer cnst_ keys, not OAuth — no metadata
  // to serve, so 404 is the correct answer.
  // OAuth discovery, served ONLY when the MCP authorization server is turned
  // on. Registered ahead of the blanket 404 below so that with the flag off
  // this whole surface is indistinguishable from before.
  //
  // PUBLIC_BASE_URL is required rather than guessed: `resource` has to equal
  // the URL the user typed into their client, and a value derived from the
  // request Host is both spoofable and wrong behind a proxy. 503 (not 404)
  // because the feature is configured-but-unusable, which is an operator
  // problem worth surfacing, not a missing endpoint.
  // The REST API (PO-1969) is a protected resource of its own, at the base.
  app.get("/.well-known/oauth-protected-resource", (c) => {
    if (!config.MCP_OAUTH_ENABLED) return c.json({ error: "Not found" }, 404);
    if (!config.PUBLIC_BASE_URL)
      return c.json(
        { error: "PUBLIC_BASE_URL must be set to serve OAuth metadata" },
        503,
      );
    return c.json(protectedResourceMetadata(config.PUBLIC_BASE_URL, ""));
  });
  app.get("/.well-known/oauth-protected-resource/mcp", (c) => {
    if (!config.MCP_OAUTH_ENABLED) return c.json({ error: "Not found" }, 404);
    if (!config.PUBLIC_BASE_URL)
      return c.json(
        { error: "PUBLIC_BASE_URL must be set to serve OAuth metadata" },
        503,
      );
    return c.json(protectedResourceMetadata(config.PUBLIC_BASE_URL));
  });
  // A nest deep link's metadata (§5.9): the same document with the link as
  // its resource. It never checks the nest exists, so it reveals nothing.
  app.get("/.well-known/oauth-protected-resource/mcp/nests/:nestId", (c) => {
    if (!NEST_MCP_PATH.test(`/mcp/nests/${c.req.param("nestId")}`)) return c.json({ error: "Not found" }, 404);
    if (!config.MCP_OAUTH_ENABLED) return c.json({ error: "Not found" }, 404);
    if (!config.PUBLIC_BASE_URL)
      return c.json(
        { error: "PUBLIC_BASE_URL must be set to serve OAuth metadata" },
        503,
      );
    return c.json(protectedResourceMetadata(config.PUBLIC_BASE_URL, `/mcp/nests/${c.req.param("nestId")}`));
  });
  app.get("/.well-known/oauth-authorization-server", (c) => {
    if (!config.MCP_OAUTH_ENABLED) return c.json({ error: "Not found" }, 404);
    if (!config.PUBLIC_BASE_URL)
      return c.json(
        { error: "PUBLIC_BASE_URL must be set to serve OAuth metadata" },
        503,
      );
    return c.json(authorizationServerMetadata(config.PUBLIC_BASE_URL));
  });

  app.route("/oauth", oauthRoutes);

  // OpenAI domain verification for publishing a ChatGPT app: OpenAI fetches
  // this path and expects the token it issued, as plain text. Independent of
  // MCP OAuth. Unset or malformed → the same JSON 404 as any unknown path.
  app.get("/.well-known/openai-apps-challenge", (c) => {
    const token = config.OPENAI_APPS_CHALLENGE;
    if (!token) return c.json({ error: "Not found" }, 404);
    c.header("Cache-Control", "no-store");
    return c.text(token);
  });

  app.all("/.well-known/*", (c) => c.json({ error: "Not found" }, 404));

  // ─── Dashboard UI (static files served from the bundled dist/web3 dir) ──
  // Hashed asset files are content-addressed — safe to cache forever.
  app.use(
    "/assets/*",
    serveStatic({
      root: UI_DIR_REL,
      onFound: (_p, c) =>
        c.header("Cache-Control", "public, max-age=31536000, immutable"),
    }),
  );
  // ─── AI Studio (web-first, the 2026-12-30 move): the studio UI at /studio ──
  // Its data comes from the sidecar on the person's own computer (127.0.0.1),
  // not from this server, so these are plain statics with no auth of their own.
  // Dev: STUDIO_DIR names the ai-studio repo's ui/ (live edits); built: dist/studio.
  const STUDIO_DIR_ABS = [
    process.env.STUDIO_DIR,
    join(HERE, "studio"),
    join(process.cwd(), "dist", "studio"),
  ]
    .filter((p): p is string => !!p)
    .find((p) => existsSync(p));
  if (STUDIO_DIR_ABS) {
    const studioRel = relative(process.cwd(), STUDIO_DIR_ABS) || ".";
    app.use(
      "/studio/*",
      serveStatic({
        root: studioRel,
        rewriteRequestPath: (p) => {
          const rel = p.replace(/^\/studio\/?/, "");
          return rel === "" ? "index.html" : rel;
        },
        onFound: (_p, c) => c.header("Cache-Control", "no-cache"),
      }),
    );
    app.get("/studio", (c) => c.redirect("/studio/"));
  }
  // index.html is NOT hashed and points at the current bundle — it must never
  // be cached, or a browser keeps loading a stale bundle after every deploy
  // (the workflow-plane UI "not showing up" bug). Always revalidate.
  //
  // The shell is served ONLY to browser document navigations. Anything else
  // reaching here is a miss, not an SPA route: a mistyped API path, a discovery
  // fetch, curl, or an /assets/* file that serveStatic above couldn't find and
  // passed through. Those callers parse what they get, so a 200 HTML page turns
  // a plain 404 into a confusing failure elsewhere (JSON.parse on "<!DOCTYPE",
  // or a <script> tag executing the shell). Give them JSON 404 instead.
  // (isDocumentNavigation, serveIndexShell defined above, shared with the
  // /teams guard.)
  app.get(
    "*",
    async (c, next) => {
      const navigation = isDocumentNavigation(c);
      // An anonymous GET or HEAD of a docs-site nest's app URL gets the page,
      // whatever it Accepts: link checkers, AI fetchers and plain curl send
      // `*/*` or no Accept at all, and a 404 there made every link already out
      // there look dead. legacySiteRedirect keeps API clients, signed-in
      // users and `?app=1` on the app.
      const moved = await legacySiteRedirect(c);
      if (moved) return moved;
      if (!navigation) return c.json({ error: "Not found" }, 404);
      return next();
    },
    serveIndexShell,
  );

  // Non-GET requests that matched no route (POST to a mistyped endpoint, the
  // OAuth /register probe) skip the catch-all above and land on Hono's default
  // 404, which is plain text. Same reasoning — answer in JSON.
  app.notFound((c) => c.json({ error: "Not found" }, 404));

  // Error handler — translate common low-level errors into messages
  // the UI can show as-is so users don't see "Internal server error"
  // for predictable failure modes (constraint violations, missing rows,
  // disk/path errors). Anything truly unexpected still falls through
  // to the 500.
  app.onError(async (err, c) => {
    // Vault write-lock timeout: retryable, so it carries Retry-After — the
    // one AppError with a header. Raw engine errors are converted here too,
    // for any route that throws them without passing through toSafeError.
    if (isVaultLockTimeout(err) || err instanceof VaultBusyError) {
      const busy = err instanceof VaultBusyError ? err : new VaultBusyError();
      return c.json({ error: busy.message }, 503, {
        "Retry-After": String(busy.retryAfterSeconds),
      });
    }
    if (err instanceof HostedInviteError) {
      const userId = (c as any).get?.("userId");
      const email = userId ? await resolveCallerEmail(userId).catch(() => undefined) : undefined;
      return c.json(err.forCaller(email), err.full ? 402 : 409);
    }
    if (err instanceof PlanLimitError) {
      // Only the license owner can change the plan; everyone else is told who to ask.
      return c.json(
        {
          error: await planLimitText(err, (c as any).get?.("userId")),
          code: "plan_limit",
          limit: err.limit,
          max: err.max,
        },
        402,
      );
    }
    if (err instanceof BillingConfirmError) {
      return c.json({ error: err.message, code: "billing_confirm", changes: err.changes }, 409);
    }
    if (err instanceof OutOfCreditsError) {
      // A REST call that ran a model on PromptOwl's gateway with no credits left (PO-1865).
      return c.json(await outOfCreditsBody((c as any).get?.("userId") as string | undefined), 402);
    }
    if (err instanceof CodedError) {
      return c.json({ ...err.extra, error: err.message, code: err.code }, err.statusCode as any, err.headers);
    }
    if (err instanceof AppError) {
      return c.json({ error: err.message }, err.statusCode as any);
    }

    const e = err as { code?: string; message?: string };
    const code = e.code;
    const msg = e.message || "";

    // The engine refusing a write it judges invalid — a structure rule the
    // document breaks, a reserved path — is the caller's to fix: a 400 with
    // the engine's message (it names the rule), never an opaque 500.
    if (code === "VALIDATION_FAILED" && err instanceof ContextNestError) {
      return c.json({ error: forPeople(msg) }, 400);
    }

    // SQLite constraint errors — surface a clear conflict instead of 500.
    if (code === "SQLITE_CONSTRAINT_UNIQUE") {
      let friendly =
        "That conflicts with existing data. Please change a value and try again.";
      if (msg.includes("node_versions")) {
        friendly =
          "A version record for this node already exists. The document may have been recreated with the same name — pick a different title or remove the old node first.";
      } else if (msg.includes("review_requests")) {
        friendly = "A review request for this node already exists.";
      } else if (msg.includes("nests")) {
        friendly = "A nest with that name already exists.";
      } else if (msg.includes("users")) {
        friendly = "An account with that email already exists.";
      } else if (msg.includes("stewards")) {
        friendly = "That steward is already assigned with the same scope.";
      }
      return c.json({ error: friendly }, 409);
    }
    if (code === "SQLITE_CONSTRAINT_FOREIGNKEY") {
      return c.json(
        {
          error:
            "Required related record is missing. Ensure the parent resource still exists.",
        },
        409,
      );
    }
    if (code === "SQLITE_CONSTRAINT_CHECK") {
      return c.json(
        {
          error:
            "Provided value isn't allowed for one of the fields. Double-check your input.",
        },
        400,
      );
    }
    if (code === "SQLITE_CONSTRAINT_NOTNULL") {
      return c.json(
        { error: "A required field is missing. Please fill it in and retry." },
        400,
      );
    }

    // Node filesystem errors when reading/writing nest folders.
    if (code === "ENOENT") {
      return c.json(
        { error: "The requested file or folder doesn't exist." },
        404,
      );
    }
    if (code === "EACCES" || code === "EPERM") {
      return c.json(
        { error: "Server doesn't have permission to access that file." },
        500,
      );
    }
    if (code === "ENOSPC") {
      return c.json(
        { error: "Out of disk space on the server. Free up space and retry." },
        507,
      );
    }

    // JSON / body parse failures — Hono surfaces SyntaxError.
    if (err instanceof SyntaxError && msg.toLowerCase().includes("json")) {
      return c.json({ error: "Request body isn't valid JSON." }, 400);
    }

    console.error("Unhandled error:", err);
    return c.json(
      {
        error:
          "Something went wrong on the server. Try again — if it keeps failing, check the server log.",
      },
      500,
    );
  });

  // Fail closed: the org-contributor admission above assumes the node update
  // is the only PATCH under /nodes (see assertSoleNodePatchRoute).
  assertSoleNodePatchRoute(app.routes);

  return app;
}
