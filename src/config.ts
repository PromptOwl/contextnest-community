import { join, dirname } from "path";
import { existsSync } from "fs";
import { fileURLToPath } from "url";
import dotenv from "dotenv";
import { z } from "zod";
import { PROMPTOWL_POSTHOG_KEY } from "./shared/posthog-key.js";

// ── .env loading ────────────────────────────────────────────────────────
// Load .env before any getter reads process.env. Try cwd first (typical
// dev: `npm run dev` from project root), then fall back to the directory
// next to the compiled entrypoint (packaged `node dist/index.js` runs).
// override: true so .env wins over stale OS-level vars — EXCEPT under
// vitest, where each test sets DATA_ROOT/PROMPTOWL_KEY before
// vi.resetModules() re-imports this file; overriding would clobber
// that test setup and the suite would all read the dev .env values.
// E2E_SERVER is the same exception for the e2e launcher
// (tests/e2e-server/start.mjs): a checkout .env would replace its DATA_ROOT
// and PORT, and the test server would write to the dev database.
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const envCandidates = [
  join(process.cwd(), ".env"),
  join(__dirname, "..", ".env"),
];
const envFileLoaded = envCandidates.find((p) => existsSync(p)) || null;
const isTestRun = !!process.env.VITEST || !!process.env.E2E_SERVER;
if (envFileLoaded && !isTestRun) {
  dotenv.config({ path: envFileLoaded, override: true });
}
// Canonical, app-managed env file — the same path the license install flow
// writes PROMPTOWL_KEY into (see ENV_FILE_PATH). It lives under DATA_ROOT (the
// mounted volume) so a key persisted in a container survives restart. Loaded
// last + override so the persisted key wins; skipped if it's the file already
// loaded above (dev) to avoid a redundant pass.
const canonicalEnvFile = process.env.ENV_FILE_PATH || join(dataRoot(), ".env");
let canonicalEnvLoaded: string | null = null;
// Warn at most once when SLACK_WEBHOOK_URL is set to a non-https value. The
// getter is read once per governance event, so without this a misconfigured
// env value (set directly, bypassing the /admin/settings validator) would
// spam the log on every submit/approve/reject/add-collaborator.
let slackUrlWarned = false;
let msteamsUrlWarned = false;
let emailFromWarned = false;
let emailToWarned = false;
let oidcIssuerWarned = false;

/**
 * Email shape gate for the notification envelope: local@domain.tld, no
 * whitespace, no CR/LF. The domain MUST carry a dot + tail so junk with a bare
 * `@` (e.g. "a@b", "test@test") is refused — a value that passes the transport
 * envelope but isn't a real address. `\s` already excludes interior newlines;
 * the extra CR/LF reject closes the JS quirk where a non-`m` `$` still matches
 * before a single trailing "\n" (header-injection shape). Shared by config
 * getters and the /admin/settings validator so env-set and UI-set values gate
 * identically.
 */
const EMAIL_SCHEMA = z.email();
export function isEmailish(v: string): boolean {
  // Delegate to zod's maintained email validator (rejects junk like
  // `*'/*'/8////@gmail.com`). Keep the explicit CR/LF reject to close the
  // header-injection shape a trailing "\n" could otherwise sneak past.
  return EMAIL_SCHEMA.safeParse(v.trim()).success && !/[\r\n]/.test(v);
}
/** An AGENT_WEBHOOK_INTERNAL_HOSTS entry: a bare DNS name, never an IP literal or localhost.
 *  Shared by the getter and the /admin/settings validator. */
export function isInternalRunnerHost(h: string): boolean {
  return (
    /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/.test(h) &&
    h !== "localhost" && !h.endsWith(".localhost") && !/^[0-9.]+$/.test(h)
  );
}
/** Comma-separated recipient list where every entry is isEmailish(). */
export function isEmailListish(v: string): boolean {
  return v.split(",").every((e) => isEmailish(e.trim()));
}
if (
  !isTestRun &&
  canonicalEnvFile !== envFileLoaded &&
  existsSync(canonicalEnvFile)
) {
  dotenv.config({ path: canonicalEnvFile, override: true });
  canonicalEnvLoaded = canonicalEnvFile;
}
if (!isTestRun) {
  console.log(
    `[config] dotenv: ${envFileLoaded ? `loaded ${envFileLoaded}` : "no .env file found"}` +
      (canonicalEnvLoaded ? ` + ${canonicalEnvLoaded}` : ""),
  );
}

/** A whole number ≥ 1 from the environment, else the default. */
function positiveInt(raw: string | undefined, fallback: number): number {
  const n = parseInt(raw || "", 10);
  return Number.isFinite(n) && n >= 1 ? n : fallback;
}

function dataRoot() {
  return process.env.DATA_ROOT || join(process.cwd(), "data");
}

const docsSitesCache: { raw: string | null; map: Map<string, string> } = { raw: null, map: new Map() };

/** PUBLIC_BASE_URL's host name, lower-cased, or "" when unset or invalid. */
function ownHost(): string {
  try {
    return new URL(process.env.PUBLIC_BASE_URL || "").hostname.toLowerCase();
  } catch {
    return "";
  }
}

/** OpenAI's challenge token alphabet: URL-safe, 1–512 characters. */
export const OPENAI_APPS_CHALLENGE_RE = /^[A-Za-z0-9._-]{1,512}$/;

export const config = {
  get PORT() {
    return parseInt(process.env.PORT || "3838", 10);
  },
  /** "json" prints one JSON object per log line (for log shippers); anything
   *  else keeps plain console output. */
  get LOG_FORMAT(): "text" | "json" {
    return process.env.LOG_FORMAT?.trim().toLowerCase() === "json" ? "json" : "text";
  },
  /** Check npm for a newer release and tell the server admin. On by default;
   *  "false" turns it off (pinned versions, air-gapped servers). */
  get UPDATE_CHECK(): boolean {
    return process.env.UPDATE_CHECK !== "false";
  },
  /** Serve Prometheus metrics at GET /metrics. Off by default. */
  get METRICS_ENABLED(): boolean {
    return process.env.METRICS_ENABLED === "true";
  },
  /** When set, /metrics needs `Authorization: Bearer <this>`. */
  get METRICS_TOKEN(): string {
    return process.env.METRICS_TOKEN?.trim() ?? "";
  },
  /** Per-workspace Slack read budget (api.ts). On by default; the unit-test helper turns it off. */
  get SLACK_CALL_BUDGET(): boolean {
    return process.env.SLACK_CALL_BUDGET !== "false";
  },
  /** Slack load test inside the server (dev only): deploy env, never a UI setting. */
  get SLACK_LOAD_TEST_ALLOWED(): boolean {
    return process.env.SLACK_LOAD_TEST_ALLOWED === "true";
  },
  /** One-shot: the nest whose bindings the next load run drives. The runner clears it as it starts. */
  get SLACK_LOAD_TEST_NEST(): string {
    return process.env.SLACK_LOAD_TEST_NEST?.trim() ?? "";
  },
  get SLACK_LOAD_TEST_PER_MIN(): number {
    const n = Number(process.env.SLACK_LOAD_TEST_PER_MIN);
    return Number.isFinite(n) && n >= 1 && n <= 1000 ? n : 100;
  },
  get SLACK_LOAD_TEST_MINUTES(): number {
    const n = Number(process.env.SLACK_LOAD_TEST_MINUTES);
    return Number.isFinite(n) && n > 0 && n <= 60 ? n : 10;
  },
  /**
   * Interface to listen on, e.g. `127.0.0.1` to accept only local / reverse-
   * proxy traffic. Unset = every interface (Node's default, unchanged).
   */
  get HOST(): string | undefined {
    return process.env.HOST?.trim() || undefined;
  },
  /**
   * Peers whose X-Forwarded-For / X-Real-IP / X-Forwarded-Proto are believed:
   * comma-separated IPs, CIDRs, or the keywords `loopback` / `private`.
   * Unset = legacy behaviour, every peer is trusted (see shared/trusted-proxies.ts).
   */
  get TRUSTED_PROXIES(): string {
    return process.env.TRUSTED_PROXIES?.trim() || "";
  },
  /** Commit this build came from (GIT_SHA, or BUILD_SHA from some CI), for the status page. */
  get GIT_SHA(): string {
    return process.env.GIT_SHA?.trim() || process.env.BUILD_SHA?.trim() || "";
  },
  get DATA_ROOT() {
    return dataRoot();
  },
  get DATABASE_PATH() {
    return (
      process.env.DATABASE_PATH || join(dataRoot(), "community.db")
    );
  },
  /**
   * Root directory for nest vault files. Defaults to `<DATA_ROOT>/nests`.
   * Override (e.g. a GCS volume mount on Cloud Run) to store nest files
   * separately from the SQLite DB. See `src/shared/paths.ts`.
   */
  get NEST_STORAGE_ROOT() {
    return process.env.NEST_STORAGE_ROOT || join(dataRoot(), "nests");
  },
  /**
   * Which database backend to use.
   *   "sqlite"   — default; the on-disk file at DATABASE_PATH (existing behaviour).
   *   "postgres" — Cloud SQL / PostgreSQL, for durable Cloud Run deployments.
   * Explicit DB_DRIVER wins; otherwise we infer "postgres" when a connection
   * is configured (DATABASE_URL or CLOUD_SQL_CONNECTION_NAME), else "sqlite".
   * So existing deployments with no new env vars keep using SQLite untouched.
   */
  get DB_DRIVER(): "sqlite" | "postgres" {
    const v = (process.env.DB_DRIVER || "").trim().toLowerCase();
    if (v === "postgres" || v === "postgresql" || v === "pg") return "postgres";
    if (v === "sqlite") return "sqlite";
    return process.env.DATABASE_URL || process.env.CLOUD_SQL_CONNECTION_NAME
      ? "postgres"
      : "sqlite";
  },
  /** Postgres connection string, e.g. postgres://user:pass@host:5432/db (TCP). */
  get DATABASE_URL(): string {
    return process.env.DATABASE_URL || "";
  },
  /**
   * Cloud SQL instance connection name (project:region:instance). When set,
   * the server connects over the unix socket at /cloudsql/<name> created by
   * the Cloud SQL Auth Proxy (the recommended Cloud Run setup). Combine with
   * DB_USER / DB_PASSWORD / DB_NAME.
   */
  get CLOUD_SQL_CONNECTION_NAME(): string {
    return process.env.CLOUD_SQL_CONNECTION_NAME || "";
  },
  get DB_HOST(): string {
    return process.env.DB_HOST || "";
  },
  get DB_PORT(): number {
    return parseInt(process.env.DB_PORT || "5432", 10);
  },
  get DB_USER(): string {
    return process.env.DB_USER || "";
  },
  get DB_PASSWORD(): string {
    return process.env.DB_PASSWORD || "";
  },
  get DB_NAME(): string {
    return process.env.DB_NAME || "";
  },
  /** Max Postgres pool connections. Keep modest — Cloud SQL tiers cap connections.
   *  At least 2: the boot migration holds one for its advisory lock while it
   *  works through another, so a pool of one would hang the boot silently. */
  get DB_POOL_MAX(): number {
    const n = parseInt(process.env.DB_POOL_MAX || "10", 10);
    if (!(n >= 2)) throw new Error(`DB_POOL_MAX must be at least 2 (got "${process.env.DB_POOL_MAX}"): the boot migration holds one connection for its lock while it works through another.`);
    return n;
  },
  /** Enable TLS for Postgres TCP connections (not needed over the unix socket). */
  get DB_SSL(): boolean {
    return process.env.DB_SSL === "true";
  },
  /** Optional path to a CA cert (PEM) for verify-ca/verify-full TLS. */
  get DB_SSL_CA(): string {
    return process.env.DB_SSL_CA || "";
  },
  get PROMPTOWL_API_URL() {
    return process.env.PROMPTOWL_API_URL || "https://app.promptowl.ai";
  },
  get PROMPTOWL_KEY() {
    return process.env.PROMPTOWL_KEY || "";
  },
  /**
   * Whether importing/syncing teams FROM PromptOwl is offered. Default OFF
   * (only an explicit "true" enables) — an operator opts the PO-team surface
   * in from Settings or env. When off, the /teams/promptowl routes 404 and the
   * UI hides the panel. Independent of PROMPTOWL_SIGN_IN_GATE: a user may sign
   * in with PromptOwl yet not be allowed to pull their PO teams in.
   */
  get PROMPTOWL_TEAMS_ENABLED(): boolean {
    return process.env.PROMPTOWL_TEAMS_ENABLED === "true";
  },
  /** View-data kill switch (§1.12): `off` withholds every view frame's data. */
  get CN_VIEW_DATA_OFF(): boolean {
    return String(process.env.CN_VIEW_DATA ?? "").trim().toLowerCase() === "off";
  },
  /** View write-back kill switch: `off` removes every view's write bridge. */
  get CN_VIEW_WRITES_OFF(): boolean {
    return String(process.env.CN_VIEW_WRITES ?? "").trim().toLowerCase() === "off";
  },
  /** Vercel automation-bypass secret for PO calls; unset = no bypass. */
  get PROMPTOWL_BYPASS_SECRET(): string {
    return process.env.PROMPTOWL_BYPASS_SECRET || "";
  },
  /** Outbound headers for PO fetches; bypass header only when secret set. */
  get PROMPTOWL_FETCH_HEADERS(): Record<string, string> {
    const h: Record<string, string> = { "Content-Type": "application/json" };
    if (this.PROMPTOWL_BYPASS_SECRET) {
      // Server-side one-shot calls: only the bypass header is needed. The
      // x-vercel-set-bypass-cookie header is for in-browser follow-up
      // requests, which these are not — so it's omitted.
      h["x-vercel-protection-bypass"] = this.PROMPTOWL_BYPASS_SECRET;
    }
    return h;
  },
  /**
   * Shared secret for one-click SSO auto-login from PromptOwl (PO).
   *
   * THIS IS THE DOMAIN LOCK. Only the ONE official community deployment is
   * given this secret (it matches OFFICIAL_COMMUNITY_SSO_SECRET on PO). PO
   * signs a short-lived JWT ticket with it; this server verifies the ticket
   * with the same secret at GET /auth/sso.
   *
   * Self-hosted deployments leave this UNSET — GET /auth/sso then returns 404,
   * so the auto-login feature is disabled for every domain except ours. Those
   * users keep using the manual device-code flow (/auth/promptowl).
   */
  get OFFICIAL_COMMUNITY_SSO_SECRET(): string {
    return process.env.OFFICIAL_COMMUNITY_SSO_SECRET || "";
  },
  /**
   * This server's own canonical, externally-reachable base URL (e.g.
   * "https://community.promptowl.ai"). Used to validate the `aud` claim on
   * incoming SSO tickets — a ticket minted for a different audience is
   * rejected, so a ticket can't be replayed against another server. Compared
   * with the trailing slash stripped. When unset, the `aud` check is skipped
   * (the shared-secret check is still the primary gate).
   */
  get PUBLIC_BASE_URL(): string {
    return (process.env.PUBLIC_BASE_URL || "").replace(/\/$/, "");
  },
  /**
   * Optional shared secret for GET /site-domain-check. Set, the endpoint
   * answers only requests with `&token=<value>` (403 otherwise), so only your
   * TLS edge can ask which domains this server serves.
   */
  get SITE_DOMAIN_CHECK_TOKEN(): string {
    return (process.env.SITE_DOMAIN_CHECK_TOKEN || "").trim();
  },
  /**
   * The DNS name customers point their docs domain at (a CNAME target), shown
   * in the nest's site settings — e.g. the load balancer or edge proxy that
   * terminates TLS for custom domains. Your edge should issue certificates
   * only for domains GET /site-domain-check?domain= answers 200 for.
   */
  get SITE_DNS_TARGET(): string {
    return (process.env.SITE_DNS_TARGET || "").trim();
  },
  /**
   * Custom domains for public docs sites (CU-wdqcq05jhm), as
   * `host=nestId[,host=nestId…]` — e.g. `docs.contextnest.ai=ad8fe978-…`.
   * Point the domain's DNS at this server and the nest's docs site is served
   * at that domain's root (the nest must still be public with Reader Mode on).
   * Unset ⇒ docs sites live only under /d/<slug> on this server's own host.
   */
  get DOCS_SITES(): Map<string, string> {
    // Parsed once per distinct value: this is read on every request.
    const raw = `${process.env.DOCS_SITES || ""}\n${process.env.PUBLIC_BASE_URL || ""}`;
    if (docsSitesCache.raw === raw) return docsSitesCache.map;
    const map = new Map<string, string>();
    for (const pair of (process.env.DOCS_SITES || "").split(",")) {
      const eq = pair.indexOf("=");
      if (eq < 0) continue;
      const host = pair.slice(0, eq).trim();
      const nestId = pair.slice(eq + 1).trim();
      if (!host || !nestId) continue;
      // A docs host is the read-only site, ahead of auth and every API route,
      // so listing this server's own host would lock out the app and the API.
      const h = host.toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
      if (h === ownHost()) {
        console.warn(`[config] DOCS_SITES: ignoring ${host}, it is this server's own host (PUBLIC_BASE_URL).`);
        continue;
      }
      map.set(h, nestId);
    }
    if (map.size && !ownHost()) {
      console.warn("[config] DOCS_SITES is set but PUBLIC_BASE_URL is not, so an entry for this server's own host can't be caught; listing it would lock out the app and API.");
    }
    docsSitesCache.raw = raw;
    docsSitesCache.map = map;
    return map;
  },
  /**
   * Dedicated secret this deployment uses to SIGN the short-lived MCP tickets
   * minted by the SSO token-exchange (POST /auth/token-exchange). Kept distinct
   * from OFFICIAL_COMMUNITY_SSO_SECRET so a SELF-HOSTED server can issue its own
   * MCP bearers without the official PromptOwl trust relationship. The MCP
   * acceptor verifies a ticket signed with EITHER secret. Unset ⇒ token-exchange
   * cannot mint (and the acceptor simply doesn't offer this key).
   */
  get MCP_SIGNING_SECRET(): string {
    return process.env.MCP_SIGNING_SECRET || "";
  },
  /**
   * Master switch for the SSO token-exchange endpoint. Default OFF — a
   * deployment must deliberately enable it (and set MCP_SIGNING_SECRET + at
   * least one provider) before /auth/token-exchange will mint anything.
   */
  get SSO_TOKEN_EXCHANGE_ENABLED(): boolean {
    return process.env.SSO_TOKEN_EXCHANGE_ENABLED === "true";
  },
  get MS_TOKEN_EXCHANGE_ENABLED(): boolean {
    return process.env.MS_TOKEN_EXCHANGE_ENABLED === "true";
  },
  get GOOGLE_TOKEN_EXCHANGE_ENABLED(): boolean {
    return process.env.GOOGLE_TOKEN_EXCHANGE_ENABLED === "true";
  },
  /**
   * Microsoft Entra: the app (client) id inbound tokens must be issued for
   * (audience), and the tenant id used to build the expected issuer
   * https://login.microsoftonline.com/<tenant>/v2.0.
   */
  get MS_CLIENT_ID(): string {
    return (process.env.MS_CLIENT_ID || "").trim();
  },
  get MS_TENANT_ID(): string {
    return (process.env.MS_TENANT_ID || "").trim();
  },
  /**
   * Google: the OAuth client id inbound tokens must be issued for (audience).
   * Issuer is fixed at https://accounts.google.com.
   */
  get GOOGLE_CLIENT_ID(): string {
    return (process.env.GOOGLE_CLIENT_ID || "").trim();
  },
  /**
   * Lifetime of a minted MCP ticket, in seconds. Clamped to [30, 3600]; short
   * by design so a leaked exchange token expires quickly. Default 300.
   */
  get MCP_TOKEN_TTL_SECONDS(): number {
    const raw = parseInt(process.env.MCP_TOKEN_TTL_SECONDS || "", 10);
    if (!Number.isFinite(raw)) return 300;
    return Math.max(30, Math.min(3600, raw));
  },
  /**
   * Restrict "Sign in with PromptOwl":
   *   "open"       — anyone may sign in with PromptOwl (default)
   *   "admin-only" — only the license owner (admin) may; everyone else
   *                  uses email/password. Admin reaches it via the login
   *                  page's admin route (?admin=1).
   *   "disabled"   — nobody may sign in with PromptOwl.
   * Enforced server-side at the device entry points (POST /auth/device,
   * GET /auth/device/poll) and the identity point (POST /auth/promptowl).
   */
  get PROMPTOWL_SIGN_IN_GATE(): "open" | "admin-only" | "disabled" {
    const v = (process.env.PROMPTOWL_SIGN_IN_GATE || "open")
      .trim()
      .toLowerCase();
    return v === "admin-only" || v === "disabled"
      ? (v as "admin-only" | "disabled")
      : "open";
  },
  /**
   * Manual (email + password) sign-in. Three modes, independent of
   * `PROMPTOWL_SIGN_IN_GATE` (the two methods are controlled separately):
   *   "open"        — anyone may log in and self-register (default without SSO).
   *   "invite-only" — existing + admin-invited users may log in and an invited
   *                   placeholder may set its password ("claim"), but brand-new
   *                   self-registration is refused. Use this when the admin
   *                   provisions accounts (invite / share / steward) and users
   *                   shouldn't be able to create their own.
   *   "disabled"    — no email/password sign-in at all (PromptOwl only).
   * Enforced at POST /auth/login and POST /auth/register. The /admin/settings
   * validator refuses "disabled" while PromptOwl is also disabled, so a server
   * can never be left with no way to sign in.
   *
   * Unset, the default follows SSO: with OIDC enabled and configured it is
   * "invite-only", because everyone the IdP vouches for already gets in
   * through SSO, and an open password door would let anyone mint an account
   * the IdP never sees (and can't disable). An explicit "open" is honoured,
   * with a startup warning.
   */
  get MANUAL_SIGN_IN(): "open" | "invite-only" | "disabled" {
    const raw = (process.env.MANUAL_SIGN_IN || "").trim().toLowerCase();
    if (raw === "invite-only" || raw === "disabled" || raw === "open") return raw;
    return this.OIDC_CONFIGURED ? "invite-only" : "open";
  },
  /**
   * OIDC enabled AND fully configured (issuer + client id + secret). Same
   * test as auth/oidc.ts isOidcReady(), kept here so config getters can use
   * it without importing the auth layer.
   */
  get OIDC_CONFIGURED(): boolean {
    return (
      this.OIDC_ENABLED &&
      !!this.OIDC_ISSUER &&
      !!this.OIDC_CLIENT_ID &&
      !!this.OIDC_CLIENT_SECRET
    );
  },
  /**
   * Password self-registration is open while SSO is live — the setup the
   * startup log, /admin/settings and the Settings page warn about.
   */
  get MANUAL_SIGN_IN_OPEN_WITH_SSO(): boolean {
    return this.OIDC_CONFIGURED && this.MANUAL_SIGN_IN === "open";
  },
  /**
   * Generic OIDC single sign-on (Microsoft Entra ID, Google, any spec-
   * compliant IdP). Off by default; superadmin-configurable at runtime via
   * /admin/settings. When enabled AND fully configured (issuer + client id +
   * client secret), GET /auth/oidc/login starts an authorization-code + PKCE
   * flow and GET /auth/oidc/callback finishes it with a normal browser
   * session — exactly like a password login.
   */
  get OIDC_ENABLED(): boolean {
    return process.env.OIDC_ENABLED === "true";
  },
  /**
   * OIDC issuer URL, e.g. "https://login.microsoftonline.com/<tenant>/v2.0"
   * or "https://accounts.google.com". https only — tokens and the client
   * secret ride this trust root, so a plaintext issuer is refused (warn once,
   * treated as unset). Trailing slash stripped so discovery-doc comparison is
   * canonical.
   */
  get OIDC_ISSUER(): string {
    const raw = (process.env.OIDC_ISSUER || "").trim().replace(/\/$/, "");
    if (!raw) return "";
    let ok = false;
    try {
      ok = new URL(raw).protocol === "https:";
    } catch {
      ok = false;
    }
    if (!ok) {
      if (!oidcIssuerWarned) {
        oidcIssuerWarned = true;
        console.warn(
          "[config] OIDC_ISSUER rejected: must be a valid https:// URL. OIDC sign-in disabled.",
        );
      }
      return "";
    }
    return raw;
  },
  get OIDC_CLIENT_ID(): string {
    return (process.env.OIDC_CLIENT_ID || "").trim();
  },
  get OIDC_CLIENT_SECRET(): string {
    return (process.env.OIDC_CLIENT_SECRET || "").trim();
  },
  /**
   * Comma-separated email-domain allowlist for OIDC sign-in (e.g.
   * "acme.com, contractors.acme.com"). Empty = any domain the IdP asserts.
   * Entries are normalized to lowercase; matching is on the part after the
   * final "@" of the asserted email.
   */
  get OIDC_ALLOWED_DOMAINS(): string[] {
    return (process.env.OIDC_ALLOWED_DOMAINS || "")
      .split(",")
      .map((d) => d.trim().toLowerCase())
      .filter(Boolean);
  },
  /**
   * Auto-provision (JIT-create) an unknown user on first successful OIDC
   * sign-in. Default true. When false, only emails that already have a user
   * row (invited / registered) may sign in via OIDC — everyone else bounces
   * with ?sso_error=not_invited.
   */
  get OIDC_AUTO_PROVISION(): boolean {
    return process.env.OIDC_AUTO_PROVISION !== "false";
  },
  /**
   * Auto-tag content created by SSO users with their directory department:
   * when on, node CREATE appends `dept:<slugified-department>` to the new
   * node's tags (never on update, never retroactively). The department is
   * captured from the OIDC `department` claim at login (see oidc.ts), so
   * this is only meaningful alongside an IdP that emits that claim — but
   * there is no hard dependency on OIDC_ENABLED. Default off; superadmin-
   * togglable at runtime via /admin/settings.
   */
  get OIDC_DEPARTMENT_TAGGING(): boolean {
    return process.env.OIDC_DEPARTMENT_TAGGING === "true";
  },
  /**
   * Widen the add-a-person suggestions (GET /people/suggest) from "people you
   * already work with" to every registered account on this server.
   *
   * OFF BY DEFAULT, and the default is the point. On a single-company
   * self-hosted server every account is a colleague, so the whole directory is
   * the useful answer and this saves asking someone for their address. On the
   * PromptOwl-hosted deployment, one server holds many unrelated customers —
   * so the same list is one customer's staff being offered another customer's
   * email addresses. The hosted deployment leaves this unset; a self-hosted
   * operator who knows their user table is their own staff turns it on.
   *
   * Narrows nothing when off: the default scoping (shared nests and teams,
   * plus everything for a server admin, who administers the accounts anyway)
   * is unchanged. Suggestions never gate the add either way — an address that
   * appears in no list is still valid to type, so this only ever affects what
   * is *offered*, never who can be invited. Superadmin-togglable at runtime
   * via /admin/settings.
   */
  get PEOPLE_SUGGEST_ALL_USERS(): boolean {
    return process.env.PEOPLE_SUGGEST_ALL_USERS === "true";
  },
  /**
   * Who may create nests. "admins" (default): server admins only, until the
   * server is on a paid plan. "everyone": any signed-in user. Open mode is
   * unaffected (everyone is admin there).
   */
  get NEST_CREATION(): "admins" | "everyone" {
    return process.env.NEST_CREATION?.trim().toLowerCase() === "everyone"
      ? "everyone"
      : "admins";
  },
  /**
   * This server hosts several unrelated organizations (the PromptOwl-hosted
   * deployment) rather than one company (a self-hosted install).
   *
   * OFF BY DEFAULT. Nest visibility 'org' means "every authenticated account
   * on this deployment" (src/shared/access.ts) — on a single-company server
   * that IS the organization, so the tier is safe to flip in one click. On a
   * shared server it is every customer, so with this on: flipping a nest to
   * 'org' needs the same explicit acknowledgement 'public' always needs
   * (PATCH /nests/:id/visibility 409s without it — the server enforces it, not only the UI), and
   * the UI words both tiers to say so. Exposed on /health as
   * `shared_deployment`. Superadmin-togglable at runtime via /admin/settings.
   */
  get SHARED_DEPLOYMENT(): boolean {
    return process.env.SHARED_DEPLOYMENT === "true";
  },
  /**
   * Who may widen a nest to Public. "owners" (default): anyone who
   * administers the nest — today's behaviour, still behind the
   * acknowledgement. "admins": server admins only, so an owner can't publish
   * by accident. Narrowing is never restricted, and nests already public stay
   * public. Enforced in nests/visibility-service.ts for REST and MCP alike;
   * superadmin-editable via /admin/settings.
   */
  get NEST_PUBLIC_VISIBILITY(): "owners" | "admins" {
    return process.env.NEST_PUBLIC_VISIBILITY?.trim().toLowerCase() === "admins"
      ? "admins"
      : "owners";
  },
  /** Who may widen a nest to Organization — same values and rules as
   *  NEST_PUBLIC_VISIBILITY. On a SHARED_DEPLOYMENT 'org' reaches every
   *  customer on the server, which is why it has its own switch. */
  get NEST_ORG_VISIBILITY(): "owners" | "admins" {
    return process.env.NEST_ORG_VISIBILITY?.trim().toLowerCase() === "admins"
      ? "admins"
      : "owners";
  },
  /**
   * MCP OAuth authorization server. Default OFF, and off means the surface
   * does not exist: `/.well-known/*` keeps 404ing and `/mcp` answers
   * unauthenticated callers exactly as it did before.
   *
   * On, this server advertises itself as an OAuth 2.1 authorization server so
   * a vendor-hosted agent (Claude, ChatGPT, Grok, Cursor) can sign its user in
   * and be issued a token scoped to THAT person — which is the only way the
   * per-user nest visibility `canRead()` already enforces can be reached from
   * those surfaces. A shared API key makes every caller the same user.
   *
   * Requires PUBLIC_BASE_URL: the metadata's `resource` and the token audience
   * are built from it, and a guessed value fails the client's exact-match
   * check. Superadmin-togglable at runtime via /admin/settings.
   */
  get MCP_OAUTH_ENABLED(): boolean {
    return process.env.MCP_OAUTH_ENABLED === "true";
  },
  /**
   * OpenAI's domain-verification token for publishing a ChatGPT app, served
   * as plain text at /.well-known/openai-apps-challenge. Set in the deploy
   * env or Settings → Agent OAuth. Only 1–512 URL-safe characters are ever
   * served; anything else (or unset) leaves the path 404ing, so a bad value
   * can't be echoed back as content from this domain.
   */
  get OPENAI_APPS_CHALLENGE(): string | null {
    const v = process.env.OPENAI_APPS_CHALLENGE?.trim() ?? "";
    return OPENAI_APPS_CHALLENGE_RE.test(v) ? v : null;
  },
  /**
   * Path to the .env file the server reads its config from and the license
   * install flow persists PROMPTOWL_KEY into. Defaults UNDER DATA_ROOT (not
   * $cwd) so it lands on the writable, volume-mounted, restart-surviving path
   * in containers — $cwd is /app in the official image: root-owned and
   * discarded on container recreate, which silently lost the key. The boot
   * dotenv loader reads this same path (see top of file).
   */
  get ENV_FILE_PATH() {
    return process.env.ENV_FILE_PATH || join(dataRoot(), ".env");
  },
  /**
   * Usage telemetry and product analytics. Off unless set: a self-hosted
   * server sends nothing. PromptOwl's own Cloud Run deploys set it to "true"
   * (deploy-dev.yml, release.yml). Any value but "false" is on.
   */
  get TELEMETRY_ENABLED() {
    const v = process.env.TELEMETRY_ENABLED?.trim();
    return !!v && v !== "false";
  },
  get TELEMETRY_INTERVAL_MS() {
    return parseInt(process.env.TELEMETRY_INTERVAL_MS || "3600000", 10);
  },
  /**
   * PostHog product analytics. Unset = PromptOwl's own project; an operator
   * can point it at their own. The key is a public client key by design (the
   * browser sends it), so /health may hand it out — but only while
   * TELEMETRY_ENABLED is on, so that one switch stops all outbound usage data.
   * Editable at runtime from the admin Settings page.
   */
  get POSTHOG_KEY(): string {
    return (process.env.POSTHOG_KEY || "").trim() || PROMPTOWL_POSTHOG_KEY;
  },
  get POSTHOG_HOST(): string {
    return (process.env.POSTHOG_HOST || "").trim() || "https://us.i.posthog.com";
  },
  /**
   * Activity-trace retention window in days (the api_events table behind
   * GET /admin/trace and GET /nests/:id/trace). 0 = keep forever (pruning is
   * skipped entirely). Invalid / negative → default 14; capped at 3650 (ten
   * years) so a typo can't schedule a prune cutoff in the distant past.
   * Editable at runtime from the admin Settings page (/admin/settings).
   */
  get TRACE_RETENTION_DAYS(): number {
    const n = parseInt(process.env.TRACE_RETENTION_DAYS || "14", 10);
    if (!Number.isFinite(n) || n < 0) return 14;
    return Math.min(n, 3650);
  },
  /**
   * Superadmin message log (outbound_messages behind GET /admin/messages)
   * retention in days. 0 = keep forever. Invalid / negative → default 30;
   * capped at 3650. Message bodies carry other users' content, so the default
   * is deliberately short. Editable at runtime from /admin/settings.
   */
  get MESSAGE_LOG_RETENTION_DAYS(): number {
    const n = parseInt(process.env.MESSAGE_LOG_RETENTION_DAYS || "30", 10);
    if (!Number.isFinite(n) || n < 0) return 30;
    return Math.min(n, 3650);
  },
  /**
   * Store (redacted) message bodies in the message log. On by default; "false"
   * keeps metadata only — channel, sender, recipients, subject, status — for
   * deployments that must not hold a second copy of message content.
   * Editable at runtime from /admin/settings.
   */
  get MESSAGE_LOG_STORE_BODIES(): boolean {
    return process.env.MESSAGE_LOG_STORE_BODIES !== "false";
  },
  /**
   * Optional custom logo URL shown in UI header + login screen.
   * Must be an absolute https://, http://, or data:image/… URL. Other
   * schemes (file://, javascript:, relative paths) are rejected with a
   * warning so an operator typo doesn't silently break the favicon.
   * When unset or invalid, the UI falls back to the bundled icon.
   */
  get LOGO_URL(): string | null {
    const raw = process.env.LOGO_URL?.trim();
    if (!raw) return null;
    const ok = /^(https?:\/\/|data:image\/)/i.test(raw);
    if (!ok) {
      console.warn(
        `[config] LOGO_URL rejected: must start with https://, http://, or data:image/ (got "${raw}"). Falling back to default logo.`,
      );
      return null;
    }
    return raw;
  },
  /** Display name for this community (Server settings → Basic). Unset = null. */
  get COMMUNITY_NAME(): string | null {
    return process.env.COMMUNITY_NAME?.trim() || null;
  },
  /** Navigation rail color (Server settings → Basic), raw; navColor() validates it. */
  get NAV_COLOR(): string | null {
    return process.env.NAV_COLOR?.trim() || null;
  },
  /**
   * Workflow plane ("turing" track): typed edges, edge-type registry, runs.
   * OFF by default — an optional feature an admin turns on (env or Settings).
   * This flag is also the future license-tier hook: gating a paid tier here
   * is a one-line change because every plane route checks it per request.
   */
  /**
   * Optional Slack incoming-webhook URL for team notifications (review
   * submitted/approved/rejected). Empty/unset = connector off. https only —
   * a webhook carries an implicit secret in its path, so it never travels
   * plaintext. (Ported from development PR #105.)
   */
  get SLACK_WEBHOOK_URL(): string | null {
    const raw = process.env.SLACK_WEBHOOK_URL?.trim();
    if (!raw) return null;
    if (!/^https:\/\//i.test(raw)) {
      if (!slackUrlWarned) {
        slackUrlWarned = true;
        console.warn(
          "[config] SLACK_WEBHOOK_URL rejected: must be an https:// URL. Slack notifications disabled.",
        );
      }
      return null;
    }
    return raw;
  },

  /**
   * Optional Microsoft Teams incoming-webhook URL (Workflows app) for team
   * notifications — same events as SLACK_WEBHOOK_URL, posted as Adaptive
   * Cards. Empty/unset = connector off. https only — a webhook carries an
   * implicit secret in its path, so it never travels plaintext. Named
   * MSTEAMS_* deliberately: "teams" in this codebase means user groups.
   */
  get MSTEAMS_WEBHOOK_URL(): string | null {
    const raw = process.env.MSTEAMS_WEBHOOK_URL?.trim();
    if (!raw) return null;
    if (!/^https:\/\//i.test(raw)) {
      if (!msteamsUrlWarned) {
        msteamsUrlWarned = true;
        console.warn(
          "[config] MSTEAMS_WEBHOOK_URL rejected: must be an https:// URL. Microsoft Teams notifications disabled.",
        );
      }
      return null;
    }
    return raw;
  },

  get FEATURE_WORKFLOW_PLANE(): boolean {
    return process.env.FEATURE_WORKFLOW_PLANE === "true";
  },
  /**
   * Content-type toggles — soft-disable a node type server-wide. DEFAULT ON:
   * missing/unset/anything-but-"false" = enabled, so existing deployments see
   * zero behavior change. Only CREATION of the type is refused when disabled;
   * existing nodes of that type still read/render/version (never data loss).
   * Runnable types (agent/skill/tool) are NOT governed here — they stay gated
   * by FEATURE_WORKFLOW_PLANE. Superadmin-editable at runtime via
   * /admin/settings (type_artifact_enabled / type_table_enabled).
   */
  get TYPE_ARTIFACT_ENABLED(): boolean {
    return process.env.TYPE_ARTIFACT_ENABLED !== "false";
  },
  get TYPE_TABLE_ENABLED(): boolean {
    return process.env.TYPE_TABLE_ENABLED !== "false";
  },
  /**
   * Hootie in the nest: the assistant side panel on every page of the UI and
   * its POST /nests/:id/chat route. Default OFF (since 1.28, CU-wdqcq03ewc):
   * an admin opts in from Server settings → Hootie (hootie_enabled) or the deploy
   * sets HOOTIE_ENABLED=true. Off → the route 404s and the launcher is
   * hidden. Answering additionally needs a model key (PromptOwl's gateway from
   * the licence, or an own-provider key); without one the route answers 503,
   * not 404 — the feature is on, it just isn't configured yet. Its name/logo/colour/greeting are enterprise-only
   * (src/hootie/brand.ts).
   */
  get HOOTIE_ENABLED(): boolean {
    return process.env.HOOTIE_ENABLED === "true";
  },
  /**
   * Hootie speaks first on Home (PO-1654): a briefing of what changed and
   * what waits, and event cards. Default on; "false" makes it wait to be
   * asked. Superadmin-editable (hootie_proactive); each person can turn it
   * off for themselves from the briefing card.
   */
  /**
   * Email a nest (PRD §5.2, §5.4). Durable daily caps, counted in the
   * database (nest_email_log / hootie_asks) so a restart doesn't reset them.
   * WELCOME_EMAILS_PER_SHARER_DAY: welcome emails one person can trigger per
   * UTC day (each team member counts as one); past it the add still succeeds.
   * ASK_PER_*: placeless Hootie asks (MCP, REST) per person (a hired agent
   * counts against its hirer), per nest and per server, per UTC day. Panel
   * turns are not counted.
   */
  get WELCOME_EMAILS_PER_SHARER_DAY(): number {
    return positiveInt(process.env.WELCOME_EMAILS_PER_SHARER_DAY, 20);
  },
  get ASK_PER_PERSON_DAY(): number {
    return positiveInt(process.env.ASK_PER_PERSON_DAY, 100);
  },
  get ASK_PER_NEST_DAY(): number {
    return positiveInt(process.env.ASK_PER_NEST_DAY, 500);
  },
  get ASK_PER_SERVER_DAY(): number {
    return positiveInt(process.env.ASK_PER_SERVER_DAY, 2000);
  },
  /**
   * Signs the stateless unsubscribe links in nest emails (PRD §5.3.3). Unset →
   * a key derived from the server's secrets master key (src/shared/secret-box.ts),
   * so links work with nothing to configure. Changing it invalidates old links.
   */
  get EMAIL_UNSUB_SECRET(): string {
    return process.env.EMAIL_UNSUB_SECRET || "";
  },
  /**
   * Email a nest, rollup 2 (PRD §5.3, §10.3): replies to nest emails go to
   * Hootie. Needs all four: the switch, the reply domain SES receives for,
   * the SNS topic SES publishes inbound mail to (POST /email/inbound/sns
   * accepts only that topic), and the secret that signs reply addresses.
   * Changing EMAIL_REPLY_SECRET invalidates every reply address.
   */
  get EMAIL_NEST_REPLIES(): boolean {
    return process.env.EMAIL_NEST_REPLIES === "true";
  },
  get EMAIL_REPLY_DOMAIN(): string {
    return (process.env.EMAIL_REPLY_DOMAIN || "").trim().toLowerCase();
  },
  get EMAIL_INBOUND_TOPIC_ARN(): string {
    return (process.env.EMAIL_INBOUND_TOPIC_ARN || "").trim();
  },
  get EMAIL_REPLY_SECRET(): string {
    return process.env.EMAIL_REPLY_SECRET || "";
  },
  /**
   * Service desk: a nest's help address (`help@<slug>.<SERVICE_DESK_DOMAIN>`)
   * turns email into service requests. Rides the same SES → SNS path as email
   * replies (EMAIL_INBOUND_TOPIC_ARN). Off unless "true".
   */
  get SERVICE_DESK_ENABLED(): boolean {
    return process.env.SERVICE_DESK_ENABLED === "true";
  },
  /** The parent domain of help addresses; each nest gets a subdomain. Unset: EMAIL_REPLY_DOMAIN. */
  get SERVICE_DESK_DOMAIN(): string {
    return (process.env.SERVICE_DESK_DOMAIN || process.env.EMAIL_REPLY_DOMAIN || "").trim().toLowerCase();
  },
  /** "2": accept only SNS SignatureVersion 2 (SHA256). Unset: 1 or 2. Set the topic's SignatureVersion to 2 first. */
  get EMAIL_SNS_SIGNATURE_VERSION(): string {
    return (process.env.EMAIL_SNS_SIGNATURE_VERSION || "").trim();
  },
  /** Emailed questions per person per nest, per nest, and per server, per UTC day (PRD §5.4). */
  get EMAIL_ASK_PER_PERSON_DAY(): number {
    return positiveInt(process.env.EMAIL_ASK_PER_PERSON_DAY, 20);
  },
  get EMAIL_ASK_PER_NEST_DAY(): number {
    return positiveInt(process.env.EMAIL_ASK_PER_NEST_DAY, 200);
  },
  get EMAIL_ASK_PER_SERVER_DAY(): number {
    return positiveInt(process.env.EMAIL_ASK_PER_SERVER_DAY, 1000);
  },
  /** Refusal emails the whole server sends per hour (PRD §5.3.10); past it they are logged, not sent. */
  get EMAIL_REFUSALS_PER_SERVER_HOUR(): number {
    return positiveInt(process.env.EMAIL_REFUSALS_PER_SERVER_HOUR, 100);
  },
  get HOOTIE_PROACTIVE(): boolean {
    return process.env.HOOTIE_PROACTIVE !== "false";
  },
  /** Model Hootie answers with. Superadmin-editable at runtime via
   *  /admin/settings (hootie_model): a plain name from the model list. */
  get HOOTIE_MODEL(): string {
    return process.env.HOOTIE_MODEL || "claude-sonnet-5"; // efficient default (pricing spec §6.6)
  },
  /**
   * First-run onboarding (PO-1185): the welcome screen a signed-in person with
   * no nest of their own sees instead of an empty nest list. Default ON.
   * Superadmin-editable at runtime via /admin/settings (onboarding_enabled).
   */
  get ONBOARDING_ENABLED(): boolean {
    return process.env.ONBOARDING_ENABLED !== "false";
  },
  /**
   * Which extra source buttons the first-run "Add more sources" step shows,
   * as a comma list: `github`, `gdrive`. Default none: Upload files and Skip
   * only. Turn `github` on once the ContextNest Distill GitHub app is in the
   * GitHub marketplace, and `gdrive` once Google has approved the Drive app
   * (Google Drive also needs GOOGLE_DRIVE_CLIENT_ID and _SECRET set).
   */
  get ONBOARDING_SOURCE_BUTTONS(): string[] {
    return (process.env.ONBOARDING_SOURCE_BUTTONS || "")
      .split(",")
      .map((v) => v.trim().toLowerCase())
      .filter(Boolean);
  },
  /**
   * Server-side "Distill a site or repo" (PO-1185): the server fetches a public
   * https URL and writes nodes into the caller's nest with the default ontology
   * prompt. Default ON: it runs only with an own model key (distillCredential,
   * never PromptOwl credits), and is rate limited per person. Off, or with no
   * model key, the welcome screen hands the same prompt to the person's
   * connected agent. Superadmin-editable at runtime via /admin/settings
   * (distill_enabled).
   */
  get DISTILL_ENABLED(): boolean {
    return process.env.DISTILL_ENABLED !== "false";
  },
  /**
   * The PromptOwl-hosted server (nest.promptowl.ai): the distill uses only
   * the model gateway in Server settings and ignores a nest's own key.
   */
  get DISTILL_SERVER_KEY_ONLY(): boolean {
    return process.env.DISTILL_SERVER_KEY_ONLY === "true";
  },
  /**
   * The Google OAuth web client of this server, for the Distill page. A
   * person connects Google Drive with it, so a Drive folder or file can be
   * distilled. The feature is on when both are set. Editable via /admin/settings.
   */
  get GOOGLE_DRIVE_CLIENT_ID(): string | null {
    return process.env.GOOGLE_DRIVE_CLIENT_ID || null;
  },
  get GOOGLE_DRIVE_CLIENT_SECRET(): string | null {
    return process.env.GOOGLE_DRIVE_CLIENT_SECRET || null;
  },
  /**
   * The GitHub App of this server, for the Distill page. A person connects a
   * GitHub account with it, so a private repository can be distilled. The
   * feature is on when all five are set. Editable via /admin/settings.
   */
  get GITHUB_APP_ID(): string | null {
    return process.env.GITHUB_APP_ID || null;
  },
  get GITHUB_APP_SLUG(): string | null {
    return process.env.GITHUB_APP_SLUG || null;
  },
  get GITHUB_APP_CLIENT_ID(): string | null {
    return process.env.GITHUB_APP_CLIENT_ID || null;
  },
  get GITHUB_APP_CLIENT_SECRET(): string | null {
    return process.env.GITHUB_APP_CLIENT_SECRET || null;
  },
  get GITHUB_APP_PRIVATE_KEY(): string | null {
    return process.env.GITHUB_APP_PRIVATE_KEY || null;
  },
  /**
   * Self-serve Slack (PO-1185): any signed-in person may connect their own
   * Slack workspace to a nest they own through the hosted Slack app. Needs
   * Surfaces and the hosted Slack app on (and its credentials set by a server
   * admin). Default OFF. Superadmin-editable via /admin/settings
   * (surfaces_slack_self_serve).
   */
  get SURFACES_SLACK_SELF_SERVE(): boolean {
    return process.env.SURFACES_SLACK_SELF_SERVE === "true";
  },
  /** Testing aid: log Hootie's full model request and answer (nest content!).
   *  Off by default; summaries (model, key tail, tokens) are always logged. */
  get HOOTIE_DEBUG_LOG(): boolean {
    return process.env.HOOTIE_DEBUG_LOG === "true";
  },
  /**
   * The server's own model gateway (Enterprise, licence feature byok): a
   * LiteLLM / Bedrock / Azure / Ollama front speaking Anthropic's
   * /v1/messages. With ANTHROPIC_API_KEY as its key it routes Hootie AND agent
   * runs (via the run bundle's env floor) — one setting, superadmin-editable
   * (anthropic_base_url). Used only as a pair with the key; empty = off.
   */
  get ANTHROPIC_BASE_URL(): string {
    return (process.env.ANTHROPIC_BASE_URL || "").trim().replace(/\/$/, "");
  },
  /**
   * po-1419: a model call on an own key (a nest's, or the server's own
   * gateway) that fails for billing, auth, rate limit, 5xx or no connection
   * is retried once on PromptOwl's licence gateway. Default ON (it only acts
   * when the licence has a gateway); "false" turns it off, for byok servers
   * that must not send content to PromptOwl (air-gapped, data residency).
   * Superadmin-editable (model_fallback_promptowl; MCP context_model_route_*).
   */
  get MODEL_FALLBACK_PROMPTOWL(): boolean {
    return process.env.MODEL_FALLBACK_PROMPTOWL !== "false";
  },
  /**
   * Sub-agent runs: lets a run spawn nested runs (an external runner calling
   * back into POST /run for a child agent). Gated SEPARATELY from the base
   * plane because recursion is the risky surface — unbounded fan-out,
   * re-entrancy, resource exhaustion. Off by default; must clear a security
   * review before an operator turns it on. Requires FEATURE_WORKFLOW_PLANE too.
   */
  get FEATURE_SUBAGENT_RUNS(): boolean {
    return process.env.FEATURE_SUBAGENT_RUNS === "true";
  },
  /**
   * Metacognition agents (CU-wdqcq041jm): agent nodes the SERVER runs as a
   * persona — a native ReAct loop on the nest's model key that reads within a
   * configured scope and changes the nest only by filing proposals for review.
   * Off by default. Requires FEATURE_WORKFLOW_PLANE (runs, schedules and the
   * run trace are the plane's). This is the one place the server executes an
   * agent itself; see WORKFLOW_PLANE.md.
   */
  get FEATURE_METACOGNITION(): boolean {
    return process.env.FEATURE_METACOGNITION === "true";
  },
  /** Surfaces master switch (Slack/Teams/email → nest). Off by default; also
   *  needs the workflow plane and metacognition (see src/surfaces/flags.ts). */
  get FEATURE_SURFACES(): boolean {
    return process.env.FEATURE_SURFACES === "true";
  },
  /** AES-256 key (base64 or hex, 32 bytes) for the Surfaces chat buffer. Unset → nothing is buffered. */
  get SURFACES_BUFFER_KEY(): string | undefined {
    return process.env.SURFACES_BUFFER_KEY;
  },
  /** Overrides the Surfaces judge model (else the listener's, else the default). */
  get SURFACES_JUDGE_MODEL(): string | undefined {
    return process.env.SURFACES_JUDGE_MODEL || undefined;
  },
  /** Default per-nest monthly Surfaces spend cap, in micro-dollars (0/unset → built-in default). */
  get SURFACES_DEFAULT_CAP_MICROS(): number {
    return Number(process.env.SURFACES_DEFAULT_CAP_MICROS) || 0;
  },
  /** Organization name Surfaces uses in chat copy (callers pick their own fallback wording). */
  get SURFACES_ORG_NAME(): string | undefined {
    return process.env.SURFACES_ORG_NAME || undefined;
  },
  /** The server's one Slack app: its credentials. */
  get SURFACES_SLACK_HOSTED_CLIENT_ID(): string | null {
    return process.env.SURFACES_SLACK_HOSTED_CLIENT_ID || null;
  },
  get SURFACES_SLACK_HOSTED_CLIENT_SECRET(): string | null {
    return process.env.SURFACES_SLACK_HOSTED_CLIENT_SECRET || null;
  },
  get SURFACES_SLACK_HOSTED_SIGNING_SECRET(): string | null {
    return process.env.SURFACES_SLACK_HOSTED_SIGNING_SECRET || null;
  },
  /**
   * Experimental: the cross-nest document stream (CU-wdqcq02crv) — GET
   * /me/stream and the Stream page, one card per node version across every
   * nest the caller can read. Off by default; off → the route 404s and the UI
   * hides the page. Superadmin-editable at runtime via /admin/settings
   * (experimental_doc_stream_enabled). Experimental: its shape may change or
   * the feature may go away.
   */
  get EXPERIMENTAL_DOC_STREAM(): boolean {
    return process.env.EXPERIMENTAL_DOC_STREAM === "true";
  },

  /**
   * Experimental: document pins (CU-wdqcq02crw). Editorial pins (a steward pins
   * documents to the front of a nest for everyone, in an order they choose) and
   * personal pins (my own bookmark row). Off by default; a superadmin flips it
   * under Settings → Features (`experimental_doc_pins`) with no restart. Off →
   * every /nests/:id/pins route 404s and the UI renders no pin control. May
   * change or disappear.
   */
  get EXPERIMENTAL_DOC_PINS(): boolean {
    return process.env.EXPERIMENTAL_DOC_PINS === "true";
  },

  /**
   * Internal agent runners (chat as orchestration): bare host names, comma
   * separated, that an agent wake-up target may use even though they resolve
   * to a private address — e.g. `runner` for a compose service on this
   * server's own network (ai-os-reference). http or https, exact host match,
   * no userinfo. IP literals and localhost are ignored: name the service.
   * Unset (the default) → only public https targets, as before.
   * Superadmin-editable at runtime via /admin/settings (agent_webhook_internal_hosts).
   */
  get AGENT_WEBHOOK_INTERNAL_HOSTS(): string[] {
    return (process.env.AGENT_WEBHOOK_INTERNAL_HOSTS || "")
      .split(",")
      .map((h) => h.trim().toLowerCase())
      .filter(isInternalRunnerHost);
  },
  /**
   * Experimental: the agent team stream, S1 channels (PO-1179). Slack-style
   * channels inside a nest where agents and people post and reply; a channel
   * is a node under `channels/`, its messages are that node's comment threads.
   * Off by default; off → every /nests/:id/channels route 404s, the MCP
   * channel tools are not offered and the UI hides Channels. Superadmin
   * switchable live under Settings → Features
   * (`experimental_agent_stream_enabled`). May change or disappear.
   */
  get EXPERIMENTAL_AGENT_STREAM(): boolean {
    // An alias of TEAM_CHAT_ENABLED since the team chat harness (PO-1197):
    // either name turns the same thing on. Kept so existing deploys and
    // settings rows keep working; TEAM_CHAT_ENABLED supersedes it.
    return this.TEAM_CHAT_ENABLED;
  },
  /**
   * The team chat harness (PO-1197): channels, direct and group messages,
   * private channels, presence, the live event stream and the chat MCP tools.
   * Off unless set, but a NEW installation stores it on at first boot
   * (db/settings.ts seedNewInstallDefaults); an existing server keeps what it
   * has. On by `TEAM_CHAT_ENABLED=true` (or its older alias
   * `EXPERIMENTAL_AGENT_STREAM=true`), or by a superadmin under Settings
   * (`team_chat_enabled`), live, no restart. Off → every /nests/:id/channels,
   * /conversations and /chat route and every /me/chat route answers 404, the
   * chat MCP tools are not offered, `GET /nests/:id` says `chat: false`, and
   * nothing else changes. A nest's owner or admin can also turn chat off for
   * that one nest (`PATCH /nests/:id/chat/settings`).
   */
  get TEAM_CHAT_ENABLED(): boolean {
    return process.env.TEAM_CHAT_ENABLED === "true" || process.env.EXPERIMENTAL_AGENT_STREAM === "true";
  },
  /**
   * Cold start in channels, story 1 (PO-1549): a new channel's first message,
   * from the nest agent, names up to three documents that match its name and
   * purpose. On unless `CHANNEL_OPENER=false`. No model is called.
   */
  get CHANNEL_OPENER(): boolean {
    return process.env.CHANNEL_OPENER !== "false";
  },
  /**
   * Every ordinary nest starts with an open #general that everyone added to
   * the nest is in (PO-1853, channels/general.ts). Team chat on only. On
   * unless `GENERAL_CHANNEL=false`.
   */
  get GENERAL_CHANNEL(): boolean {
    return process.env.GENERAL_CHANNEL !== "false";
  },
  /**
   * Cold start in channels, story 2 (PO-1550; decision D3, PROPOSED): a new
   * public channel starts with the nest agent ON, in asks mode (it reads only
   * what is said after it is on and runs only when someone asks it to
   * remember: no timer calls a model). Never in a private channel or a
   * direct message. Off unless the server admin allows it: Settings →
   * Features → Team chat (`channel_agent_default_on`) or
   * `CHANNEL_AGENT_DEFAULT_ON=true`. Needs metacognition on.
   */
  get CHANNEL_AGENT_DEFAULT_ON(): boolean {
    return process.env.CHANNEL_AGENT_DEFAULT_ON === "true";
  },
  /**
   * Cold start in channels, story 5 (PO-1553): a cheap check every few
   * messages in a channel the agent watches decides whether the full run
   * should look now. Off unless `CHANNEL_TURN_CHECK=true`; its accuracy is to
   * be measured before it is on by default. Messages are the only trigger: no
   * timer calls the check.
   */
  get CHANNEL_TURN_CHECK(): boolean {
    return process.env.CHANNEL_TURN_CHECK === "true";
  },
  /** Messages between checks in one channel (2 to 10; default 3). */
  get CHANNEL_TURN_CHECK_EVERY(): number {
    const n = Math.floor(Number(process.env.CHANNEL_TURN_CHECK_EVERY));
    return Number.isFinite(n) && n >= 2 && n <= 10 ? n : 3;
  },
  /** Checks per nest per UTC day (1 to 10000; default 200). Past it: no checks until midnight UTC; asks still work. */
  get CHANNEL_TURN_CHECK_PER_DAY(): number {
    const n = Math.floor(Number(process.env.CHANNEL_TURN_CHECK_PER_DAY));
    return Number.isFinite(n) && n >= 1 && n <= 10_000 ? n : 200;
  },
  /** Approve always (PO-1552): most saves an hour per consent (1 to 100; default 5). Past it, it asks. */
  get CHANNEL_APPROVE_ALWAYS_PER_HOUR(): number {
    const n = Number(process.env.CHANNEL_APPROVE_ALWAYS_PER_HOUR);
    return Number.isInteger(n) && n >= 1 && n <= 100 ? n : 5;
  },
  /** The small model the check uses (the gateway resolves the name). */
  get CHANNEL_TURN_CHECK_MODEL(): string {
    return process.env.CHANNEL_TURN_CHECK_MODEL || "claude-haiku-4-5";
  },
  /**
   * Development only: let a metacognition agent's feeds and MCP servers be
   * plain-http or private addresses (a local MCP server, a feed on the LAN).
   * Off, which is the only safe production setting: the server fetches these
   * from its own network position.
   */
  get METACOGNITION_ALLOW_PRIVATE_URLS(): boolean {
    return process.env.METACOGNITION_ALLOW_PRIVATE_URLS === "true";
  },
  /** Manual/hook starts per metacognition agent per hour; bounds spend. */
  get METACOGNITION_STARTS_PER_HOUR(): number {
    return Number(process.env.METACOGNITION_STARTS_PER_HOUR) || 30;
  },
  /** Notifications one metacognition agent may send in any 24 hours, across runs. */
  get METACOGNITION_NOTIFY_PER_DAY(): number {
    return Number(process.env.METACOGNITION_NOTIFY_PER_DAY) || 20;
  },
  /** How often a running metacognition agent checks for a person's cancel (ms). */
  get METACOGNITION_CANCEL_POLL_MS(): number {
    return Number(process.env.METACOGNITION_CANCEL_POLL_MS) || 2000;
  },
  /** Hard ceiling on sub-agent nesting depth — keeps the call tree finite
   *  (haltable / statically bounded). Clamped to [1, 32]. */
  get SUBAGENT_MAX_DEPTH(): number {
    const n = parseInt(process.env.SUBAGENT_MAX_DEPTH || "8", 10);
    return Number.isFinite(n) ? Math.min(32, Math.max(1, n)) : 8;
  },
  /** Max direct children a single run may spawn. Depth bounds the tree's
   *  height; this bounds its width — together they cap total size so a
   *  runner can't fork-bomb the DB. Clamped to [1, 128]. */
  get SUBAGENT_MAX_CHILDREN(): number {
    const n = parseInt(process.env.SUBAGENT_MAX_CHILDREN || "16", 10);
    return Number.isFinite(n) ? Math.min(128, Math.max(1, n)) : 16;
  },
  /**
   * Agent-run retention in days (the runs + run_steps tables behind the Run
   * Trace and the per-agent activity history). 0 = keep forever, the default:
   * a run is the record of what an agent did, and an operator should choose to
   * drop it. Finished runs older than this are pruned hourly; a running run is
   * never pruned. Same [0, 3650] range as TRACE_RETENTION_DAYS. Editable at
   * runtime from the admin Settings page (/admin/settings).
   */
  get RUN_RETENTION_DAYS(): number {
    const n = parseInt(process.env.RUN_RETENTION_DAYS || "0", 10);
    if (!Number.isFinite(n) || n < 0) return 0;
    return Math.min(n, 3650);
  },
  /** Max steps a single run may accumulate — bounds a runaway/hostile
   *  runner's step log. Clamped to [10, 100000]. */
  get RUN_MAX_STEPS(): number {
    const n = parseInt(process.env.RUN_MAX_STEPS || "10000", 10);
    return Number.isFinite(n) ? Math.min(100000, Math.max(10, n)) : 10000;
  },
  /** Max concurrently-RUNNING root (depth-0) runs per nest. The subagent
   *  depth/fan-out caps bound a single tree; this bounds how many trees a
   *  caller can start at once, so root triggers can't flood the nest. */
  get RUN_MAX_CONCURRENT_ROOTS(): number {
    const n = parseInt(process.env.RUN_MAX_CONCURRENT_ROOTS || "50", 10);
    return Number.isFinite(n) ? Math.min(1000, Math.max(1, n)) : 50;
  },
  /** Agent event API (po-1186): run steps a single credential may post per
   *  minute (REST + MCP, every run). Excess → 429 + Retry-After. */
  get AGENT_EVENTS_RATE_PER_MIN(): number {
    const n = parseInt(process.env.AGENT_EVENTS_RATE_PER_MIN || "600", 10);
    return Number.isFinite(n) ? Math.min(100000, Math.max(1, n)) : 600;
  },
  /** Agent event API (po-1186): runs a single credential may start per minute. */
  get AGENT_RUNS_RATE_PER_MIN(): number {
    const n = parseInt(process.env.AGENT_RUNS_RATE_PER_MIN || "60", 10);
    return Number.isFinite(n) ? Math.min(10000, Math.max(1, n)) : 60;
  },
  get AUTH_MODE(): "open" | "key" {
    // Default is "key" — requires an explicit AUTH_MODE=open to run
    // without authentication. Safer default for public deployments;
    // local/dev users opt in explicitly.
    return (process.env.AUTH_MODE || "key") as "open" | "key";
  },
  /**
   * Optional SMTP connection URL for email notifications, e.g.
   * smtps://user:pass@smtp.example.com:465. smtp:// or smtps:// only.
   * Empty/unset = email connector off. Requires NOTIFY_EMAIL_FROM/_TO.
   */
  get SMTP_URL(): string | null {
    const raw = process.env.SMTP_URL?.trim();
    if (!raw) return null;
    if (!/^smtps?:\/\//i.test(raw)) {
      console.warn(
        "[config] SMTP_URL rejected: must be an smtp:// or smtps:// URL. Email notifications disabled.",
      );
      return null;
    }
    return raw;
  },
  /**
   * Email transport: "smtp" (SMTP_URL, default) or "ses" (AWS SES via the SDK,
   * for deployments that can't use SMTP). Anything else falls back to smtp.
   */
  get EMAIL_PROVIDER(): "smtp" | "ses" {
    return process.env.EMAIL_PROVIDER?.trim().toLowerCase() === "ses" ? "ses" : "smtp";
  },
  /** AWS region for SES, e.g. us-east-1. Required when EMAIL_PROVIDER=ses. */
  get SES_REGION(): string | null {
    return process.env.SES_REGION?.trim() || null;
  },
  /**
   * Optional static SES credentials. Both unset → the AWS default credential
   * chain (IAM role, AWS_* env, shared profile). The secret is write-only.
   */
  get SES_ACCESS_KEY_ID(): string | null {
    return process.env.SES_ACCESS_KEY_ID?.trim() || null;
  },
  get SES_SECRET_ACCESS_KEY(): string | null {
    return process.env.SES_SECRET_ACCESS_KEY?.trim() || null;
  },
  /**
   * From address for notification emails. Shape-validated here (not only in
   * the /admin/settings PATCH) so a value set directly via env/Docker can't
   * reach nodemailer's envelope unchecked. Invalid = connector off.
   */
  get NOTIFY_EMAIL_FROM(): string | null {
    const raw = process.env.NOTIFY_EMAIL_FROM?.trim();
    if (!raw) return null;
    if (!isEmailish(raw)) {
      if (!emailFromWarned) {
        emailFromWarned = true;
        console.warn(
          "[config] NOTIFY_EMAIL_FROM rejected: must be a plain email address. Email notifications disabled.",
        );
      }
      return null;
    }
    return raw;
  },
  /**
   * Comma-separated recipient list for notification emails. Shape-validated
   * here for the same env-bypass reason as NOTIFY_EMAIL_FROM. Invalid (any
   * entry malformed) = connector off.
   */
  get NOTIFY_EMAIL_TO(): string | null {
    const raw = process.env.NOTIFY_EMAIL_TO?.trim();
    if (!raw) return null;
    if (!isEmailListish(raw)) {
      if (!emailToWarned) {
        emailToWarned = true;
        console.warn(
          "[config] NOTIFY_EMAIL_TO rejected: must be a comma-separated list of email addresses. Email notifications disabled.",
        );
      }
      return null;
    }
    return raw;
  },
  /**
   * Per-nest notification digest window in milliseconds. A burst of governance
   * events on one nest inside this window collapses into a single digest
   * message instead of one post per event. Empty / non-numeric / negative /
   * unset → 15000 (15s).
   */
  get NOTIFY_DEBOUNCE_MS(): number {
    // Guard empty-but-set (NOTIFY_DEBOUNCE_MS=) first: Number("") is 0, not
    // NaN, so it would otherwise yield a 0ms window instead of the default.
    const raw = process.env.NOTIFY_DEBOUNCE_MS?.trim();
    if (!raw) return 15_000;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? n : 15_000;
  },
  /**
   * CORS origin allowlist. Comma-separated list of origins or "*".
   * Defaults to "*" in open mode (read-heavy, no credentials to steal)
   * and a locked-down list in key mode (Bearer tokens flow, CSRF matters).
   */
  get CORS_ORIGINS(): string[] | "*" {
    const raw = process.env.CORS_ORIGINS;
    if (raw === "*") return "*";
    if (raw) return raw.split(",").map((s) => s.trim()).filter(Boolean);
    // Sensible defaults
    if ((process.env.AUTH_MODE || "key") === "open") return "*";
    return ["http://localhost:5173", "http://localhost:3838"];
  },
  /**
   * Who may frame this server, as a CSP `frame-ancestors` source list.
   *
   * Defaults to `'self'`: no other site can embed the UI, which is what stops
   * a hostile page from framing it invisibly and stealing clicks from a
   * signed-in operator. Deployments that are *meant* to be embedded name the
   * embedding origin — e.g. the PromptOwl Data Room iframes this server, so
   * that install sets `FRAME_ANCESTORS="https://app.promptowl.ai"`.
   *
   * Comma-separated; `'self'` is always included. `*` allows any site to frame
   * this server and disables the protection.
   *
   * Note we deliberately do NOT also send `X-Frame-Options` — it only
   * understands "same origin", so it would block a sibling subdomain that
   * `frame-ancestors` is configured to allow. Every browser that matters
   * honours `frame-ancestors`, and it wins where both are present.
   */
  get FRAME_ANCESTORS(): string {
    const raw = process.env.FRAME_ANCESTORS?.trim();
    if (!raw) return "'self'";
    if (raw === "*") return "*";
    const sources = raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    return [...new Set(["'self'", ...sources])].join(" ");
  },
  /** Requests per minute a single headless access key (CU-wdqcq0314u) may
   *  make. The keys are handed to outside parties by design, so the limit is
   *  what stops one from becoming an unmetered scraping endpoint. Per key,
   *  in-memory (same single-instance limiter as the auth endpoints). Clamped
   *  to [1, 100000]; default 120. */
  get HEADLESS_KEY_RATE_LIMIT_PER_MIN(): number {
    const n = parseInt(process.env.HEADLESS_KEY_RATE_LIMIT_PER_MIN || "120", 10);
    return Number.isFinite(n) ? Math.min(100000, Math.max(1, n)) : 120;
  },
  /**
   * Max JSON body size in bytes. Prevents DoS via giant payloads.
   * Default: 10 MB. Override via MAX_BODY_BYTES env.
   */
  get MAX_BODY_BYTES() {
    return parseInt(process.env.MAX_BODY_BYTES || String(10 * 1024 * 1024), 10);
  },
  /**
   * Max video upload size in bytes. Default 30 MB — kept under Cloud Run's
   * 32 MiB HTTP/1 request-body limit so a too-big video is rejected cleanly by
   * our own check (clear message) instead of a bare 413 from the platform.
   * Raise via VIDEO_MAX_MB only when the deployment can actually accept it
   * (e.g. not behind Cloud Run, or on HTTP/2 / direct-to-bucket upload).
   */
  get VIDEO_MAX_BYTES() {
    const mb = parseInt(process.env.VIDEO_MAX_MB || "30", 10);
    return (Number.isFinite(mb) && mb > 0 ? mb : 30) * 1024 * 1024;
  },
  /**
   * Push Confirmation Gate — max serialized size (bytes) of a single held push
   * (pending_pushes.payload_blob). A gated push carries its FULL staged payload
   * so a later confirm applies it byte-for-byte, so it must be bounded like any
   * other stored body. Default 5 MB; override via MAX_PENDING_PUSH_BYTES.
   */
  get MAX_PENDING_PUSH_BYTES() {
    const n = parseInt(
      process.env.MAX_PENDING_PUSH_BYTES || String(5 * 1024 * 1024),
      10,
    );
    return Number.isFinite(n) && n > 0 ? n : 5 * 1024 * 1024;
  },
  /**
   * Push Confirmation Gate — time-to-live (ms) for a held push before it lazily
   * expires (reported as `expired`, and no longer confirmable). Default 7 days;
   * override via PENDING_PUSH_TTL_MS.
   */
  get PENDING_PUSH_TTL_MS() {
    const n = parseInt(
      process.env.PENDING_PUSH_TTL_MS || String(7 * 24 * 60 * 60 * 1000),
      10,
    );
    return Number.isFinite(n) && n > 0 ? n : 7 * 24 * 60 * 60 * 1000;
  },

  /**
   * Max PDF upload size in bytes (POST /nests/:id/nodes/pdf). Default 25 MB —
   * under Cloud Run's 32 MiB HTTP/1 request-body limit, with room for the
   * multipart framing, so an oversized PDF is refused by our own check (413
   * with a clear message) rather than by the platform. Read per request, so a
   * change takes effect without a restart. Override via PDF_MAX_MB.
   */
  get PDF_MAX_BYTES() {
    const mb = parseInt(process.env.PDF_MAX_MB || "25", 10);
    return (Number.isFinite(mb) && mb > 0 ? mb : 25) * 1024 * 1024;
  },

  /**
   * Max .pptx/.docx/.xlsx upload size in bytes (POST /nests/:id/nodes/office), the
   * file as uploaded (compressed). Default 25 MB, for the PDF cap's reasons;
   * what it may inflate to is capped separately (office-extract.ts). Read per
   * request. Override via OFFICE_MAX_MB.
   */
  get OFFICE_MAX_BYTES() {
    const mb = parseInt(process.env.OFFICE_MAX_MB || "25", 10);
    return (Number.isFinite(mb) && mb > 0 ? mb : 25) * 1024 * 1024;
  },

  /**
   * File operations one import keeps in flight (engine `limits.ioConcurrency`).
   * Unset leaves the engine default (32). Raise it on a network mount (gcsfuse).
   */
  get IMPORT_IO_CONCURRENCY(): number | undefined {
    const n = parseInt(process.env.IMPORT_IO_CONCURRENCY || "", 10);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  },
  /**
   * How long a nest's document list stays cached (nodes/engine.ts), in ms. Raise it
   * on a single instance on a network mount, where each refresh reads every file.
   */
  get DISCOVERY_TTL_MS(): number {
    const n = Number(process.env.DISCOVERY_TTL_MS);
    return Number.isFinite(n) && n > 0 ? n : 30_000;
  },
};
