/**
 * AuthContext — single source of truth for browser auth state.
 *
 * Auth is cookie-based: the server sets an httpOnly session cookie on
 * /auth/login, /auth/register, /auth/promptowl. JS cannot read the
 * cookie value; the browser auto-attaches it to same-origin requests.
 * This context derives auth state from `/auth/admin-status` (the only
 * way the client can see "am I logged in").
 *
 * Stale-fetch protection: every refresh bumps a sequence number. Only
 * the latest fetch may write state. Prevents an older in-flight call
 * from clobbering newer state on rapid login/logout cycles.
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type PropsWithChildren,
} from "react";
import * as api from "../lib/api";
import { clearFirstRunProgress, firstRunStore } from "../lib/first-run";
import { DEFAULT_HOOTIE_BRAND, type HootieBrand } from "../lib/api";
import { initAnalytics, identifyUser } from "../lib/analytics";
import { setChannelsOn } from "../lib/queries";
import { captureOAuthReturn, takeOAuthReturn } from "../lib/oauth-return";
import { clearChatDrafts, keepOnlyChatDraftsOf } from "../lib/chat-drafts";
import { clearOutbox, OTHER_PERSON_EVENT, setSender } from "../lib/chat-send";
import { createIdentityTracker, hardReset } from "../lib/identity-switch";

type AuthMode = "open" | "key" | null;
type Me = {
  id?: string;
  email: string;
  name: string | null;
  is_admin: boolean;
} | null;

export interface AdminStatus {
  claimed: boolean;
  admin: { email: string; name: string | null } | null;
  me: Me;
}

export type LoginSuccessUser = {
  id: string;
  email: string;
  name?: string | null;
  is_admin: boolean;
};

export interface AuthContextValue {
  authMode: AuthMode;
  logoUrl: string | null;
  serverVersion: string | null;
  adminStatus: AdminStatus | null;
  authenticated: boolean;
  isAdmin: boolean;
  /** Public feature flag from /health — the server's route gate, so the UI
   *  hides the workflow plane exactly when the API would 404 it. */
  workflowPlaneEnabled: boolean;
  /** Public feature flag from /health — import teams from PromptOwl (default
   *  OFF). Off → /teams/promptowl 404s, so the UI hides the panel to match. */
  promptowlTeamsEnabled: boolean;
  /** Content-type toggles from /health (default ON). The editor's type picker
   *  hides a disabled type exactly when the API would refuse creating it;
   *  existing nodes of the type stay readable. */
  typeArtifactEnabled: boolean;
  typeTableEnabled: boolean;
  /** From /health — the server runs the MCP OAuth authorization server, so a
   *  claude.ai / ChatGPT connector can sign each person in (no shared key). */
  mcpOauthEnabled: boolean;
  /** From /health — mail transport is set up, so sharing can send email
   *  (the share dialog's welcome-email checkbox shows only then). */
  emailConfigured: boolean;
  /** From /health — the sharer's daily welcome-email limit (the share notice names it). */
  welcomeEmailsPerSharerDay: number;
  /** The server accepts `task` nodes — the board's "+ Add task" makes tasks
   *  (which skip review) rather than documents. */
  typeTaskEnabled: boolean;
  typeViewEnabled: boolean;
  /** Public feature flag from /health — Hootie in the nest (default OFF;
   *  admins opt in). Off → the launcher is hidden exactly when
   *  POST /nests/:id/chat would 404. */
  hootieEnabled: boolean;
  /** Metacognition agents (FEATURE_METACOGNITION + the workflow plane). */
  metacognitionEnabled: boolean;
  /** Experimental cross-nest document stream (/health experimental.doc_stream). */
  docStreamEnabled: boolean;
  /** Surfaces (Slack → nest) is on (/health surfaces_enabled): the Control room page shows. */
  surfacesEnabled: boolean;
  /** Experimental document pins (/health experimental.doc_pins). */
  docPinsEnabled: boolean;
  /** Experimental agent team stream channels (/health experimental.agent_stream). */
  agentStreamEnabled: boolean;
  /** The assistant's name/logo/colour/greeting from /health — the admin's
   *  custom identity on an enterprise licence, the default Hootie otherwise. */
  hootieBrand: HootieBrand;
  /** The navigation rail color from /health (PO-1430): the admin's hex, or
   *  null for the default navy. */
  navColor: string | null;
  /** Whether the server holds an Anthropic key (presence only, from /health).
   *  Hootie stays visible without one — it explains what's missing instead. */
  runnerKeyConfigured: boolean;
  /** From /health (PO-1633): why there is no model key, in the same words
   *  agent runs and Settings use; null once a credential resolves. */
  modelKeyReason: string | null;
  /** From /health — this server hosts several organizations (the
   *  PromptOwl-hosted deployment). The nest visibility picker confirms before
   *  'Organization' and words its tiers by it. Default false. */
  sharedDeployment: boolean;
  /** From /health — who may widen a nest to public / org ("admins" = server
   *  admins only). The visibility pickers disable a blocked tier with the
   *  reason; the server refuses it regardless. Default owners. */
  nestPublicVisibility: "owners" | "admins";
  nestOrgVisibility: "owners" | "admins";
  /** Public feature flag from /health — sub-agent (nested) runs. Gated
   *  separately from the plane; when off the UI hides the "spawn sub-agent"
   *  option exactly when the API would reject a parent_run_id (400). */
  subagentRunsEnabled: boolean;
  /** Server's sub-agent recursion caps from /health (env-overridable). The
   *  Runs picker validates against these real values, not hardcoded defaults,
   *  so an operator's override stays in sync with the grey-outs. */
  subagentMaxDepth: number;
  subagentMaxChildren: number;
  loading: boolean;
  error: string | null;
  refresh: () => Promise<AdminStatus | null>;
  /** Re-read the public feature flags from /health and update them live —
   *  call after an admin toggles a flag in Settings so gated UI (workflow
   *  plane, sub-agent runs) reacts without a full page reload. */
  refreshHealth: () => Promise<void>;
  loginSuccess: (user?: LoginSuccessUser) => void;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: PropsWithChildren) {
  const [authMode, setAuthMode] = useState<AuthMode>(null);
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  const [serverVersion, setServerVersion] = useState<string | null>(null);
  const [workflowPlaneEnabled, setWorkflowPlaneEnabled] = useState(false);
  const [promptowlTeamsEnabled, setPromptowlTeamsEnabled] = useState(false);
  // Content types default ON (mirrors config.ts — only an explicit "false"
  // disables), so the picker doesn't flicker types away while /health loads.
  const [typeArtifactEnabled, setTypeArtifactEnabled] = useState(true);
  const [sharedDeployment, setSharedDeployment] = useState(false);
  const [nestPublicVisibility, setNestPublicVisibility] = useState<"owners" | "admins">("owners");
  const [nestOrgVisibility, setNestOrgVisibility] = useState<"owners" | "admins">("owners");
  const [typeTableEnabled, setTypeTableEnabled] = useState(true);
  const [mcpOauthEnabled, setMcpOauthEnabled] = useState(false);
  const [emailConfigured, setEmailConfigured] = useState(false);
  const [welcomeEmailsPerSharerDay, setWelcomeEmailsPerSharerDay] = useState(20);
  const [typeTaskEnabled, setTypeTaskEnabled] = useState(false);
  const [typeViewEnabled, setTypeViewEnabled] = useState(false);
  // Default OFF (mirrors config.ts: only an explicit "true" enables), so the
  // launcher never flashes on a server that has it off while /health loads.
  const [hootieEnabled, setHootieEnabled] = useState(false);
  const [metacognitionEnabled, setMetacognitionEnabled] = useState(false);
  const [docStreamEnabled, setDocStreamEnabled] = useState(false);
  const [surfacesEnabled, setSurfacesEnabled] = useState(false);
  const [docPinsEnabled, setDocPinsEnabled] = useState(false);
  const [agentStreamEnabled, setAgentStreamEnabled] = useState(false);
  const [hootieBrand, setHootieBrand] = useState<HootieBrand>(DEFAULT_HOOTIE_BRAND);
  const [navColor, setNavColor] = useState<string | null>(null);
  const [runnerKeyConfigured, setRunnerKeyConfigured] = useState(false);
  const [modelKeyReason, setModelKeyReason] = useState<string | null>(null);
  const [subagentRunsEnabled, setSubagentRunsEnabled] = useState(false);
  // Defaults mirror config.ts; overwritten by /health so operator overrides
  // flow through to the picker.
  const [subagentMaxDepth, setSubagentMaxDepth] = useState(8);
  const [subagentMaxChildren, setSubagentMaxChildren] = useState(16);
  const [adminStatus, setAdminStatus] = useState<AdminStatus | null>(null);
  const [authenticated, setAuthenticated] = useState(false);
  const [loading, setLoading] = useState(true);
  // Before any child renders, so the authorize URL is parked first.
  useState(captureOAuthReturn);
  const [error, setError] = useState<string | null>(null);

  const seqRef = useRef(0);
  // Who this page has been signed in as — an identity change reloads the page
  // (lib/identity-switch.ts), so nothing opened as the previous person survives.
  const identity = useRef(createIdentityTracker());

  // Derive `authenticated` from whether the server says we have a user.
  // In open mode the server treats every caller as the anonymous admin,
  // so we always render the dashboard regardless of cookie state.
  const deriveAuthenticated = useCallback(
    (mode: AuthMode, me: Me): boolean => {
      if (mode === "open") return true;
      return !!me;
    },
    [],
  );

  const refreshHealth = useCallback(async () => {
    try {
      const h = await api.getHealth();
      setLogoUrl(h.logo_url ?? null);
      setWorkflowPlaneEnabled(!!h.workflow_plane_enabled);
      setPromptowlTeamsEnabled(!!h.promptowl_teams_enabled);
      setTypeArtifactEnabled(h.type_artifact_enabled !== false);
      setTypeTableEnabled(h.type_table_enabled !== false);
      setMcpOauthEnabled(h.mcp_oauth_enabled === true);
      setEmailConfigured(h.email_configured === true);
      if (typeof h.welcome_emails_per_sharer_day === "number") setWelcomeEmailsPerSharerDay(h.welcome_emails_per_sharer_day);
      setTypeTaskEnabled(h.type_task_enabled === true);
      setTypeViewEnabled(h.type_view_enabled === true);
      setHootieEnabled(h.hootie_enabled === true);
      setMetacognitionEnabled(h.metacognition_enabled === true);
      setDocStreamEnabled(h.experimental?.doc_stream === true);
      setSurfacesEnabled(h.surfaces_enabled === true);
      setDocPinsEnabled(h.experimental?.doc_pins === true);
      setAgentStreamEnabled(h.experimental?.agent_stream === true);
      // The read layer keeps channel nodes out of document listings while on.
      setChannelsOn(h.experimental?.agent_stream === true);
      setHootieBrand(h.hootie_brand ?? DEFAULT_HOOTIE_BRAND);
      setNavColor(typeof h.nav_color === "string" ? h.nav_color : null);
      setRunnerKeyConfigured(!!h.runner_key_configured);
      setModelKeyReason(typeof h.model_key_reason === "string" ? h.model_key_reason : null);
      setSharedDeployment(!!h.shared_deployment);
      setNestPublicVisibility(h.nest_public_visibility === "admins" ? "admins" : "owners");
      setNestOrgVisibility(h.nest_org_visibility === "admins" ? "admins" : "owners");
      setSubagentRunsEnabled(!!h.subagent_runs_enabled);
      if (typeof h.subagent_max_depth === "number") setSubagentMaxDepth(h.subagent_max_depth);
      if (typeof h.subagent_max_children === "number") setSubagentMaxChildren(h.subagent_max_children);
    } catch {
      /* keep the last-known flags on a transient health failure */
    }
  }, []);

  useEffect(() => {
    if (adminStatus?.me) {
      keepOnlyChatDraftsOf(adminStatus.me.email);
      setSender(adminStatus.me);
    }
    // Every path that sets adminStatus lands here, so a switch to another
    // person resets even when the sibling-tab refresh lost the seq race.
    if (identity.current.seen(adminStatus?.me?.email ?? null)) hardReset(window, "/");
    // Product analytics: tie events to this person by an email hash (no-op
    // when analytics is off); signing out forgets them.
    identifyUser(adminStatus?.me?.email ?? null);
  }, [adminStatus?.me?.email, adminStatus?.me?.id]);

  const refresh = useCallback(async () => {
    const mySeq = ++seqRef.current;
    try {
      const s = await api.getAdminStatus();
      if (seqRef.current !== mySeq) return null;
      setAdminStatus(s);
      // Don't downgrade open-mode to false even if /admin-status returns
      // me:null — authMode is the gate for that.
      setAuthenticated(authMode === "open" ? true : !!s.me);
      return s;
    } catch {
      /* silent; surfaced via error state elsewhere */
      return null;
    }
  }, [authMode]);

  useEffect(() => {
    // Clear any token left over from the localStorage era. Cookie-based
    // sessions replaced it; lingering localStorage is dead weight.
    api.clearLegacyLocalStorage();

    let cancelled = false;
    (async () => {
      try {
        const h = await api.getHealth();
        if (cancelled) return;
        const mode = h.auth_mode as AuthMode;
        setAuthMode(mode);
        setLogoUrl(h.logo_url ?? null);
        setServerVersion(h.version ?? null);
        setWorkflowPlaneEnabled(!!h.workflow_plane_enabled);
        setPromptowlTeamsEnabled(!!h.promptowl_teams_enabled);
        setTypeArtifactEnabled(h.type_artifact_enabled !== false);
        setTypeTableEnabled(h.type_table_enabled !== false);
        setMcpOauthEnabled(h.mcp_oauth_enabled === true);
        setEmailConfigured(h.email_configured === true);
        if (typeof h.welcome_emails_per_sharer_day === "number") setWelcomeEmailsPerSharerDay(h.welcome_emails_per_sharer_day);
        setTypeTaskEnabled(h.type_task_enabled === true);
        setTypeViewEnabled(h.type_view_enabled === true);
        setHootieEnabled(h.hootie_enabled === true);
        setMetacognitionEnabled(h.metacognition_enabled === true);
        setDocStreamEnabled(h.experimental?.doc_stream === true);
        setSurfacesEnabled(h.surfaces_enabled === true);
        setDocPinsEnabled(h.experimental?.doc_pins === true);
        setAgentStreamEnabled(h.experimental?.agent_stream === true);
        // The read layer keeps channel nodes out of document listings while on.
        setChannelsOn(h.experimental?.agent_stream === true);
        setHootieBrand(h.hootie_brand ?? DEFAULT_HOOTIE_BRAND);
        setNavColor(typeof h.nav_color === "string" ? h.nav_color : null);
        setRunnerKeyConfigured(!!h.runner_key_configured);
        setModelKeyReason(typeof h.model_key_reason === "string" ? h.model_key_reason : null);
        setSharedDeployment(!!h.shared_deployment);
        setNestPublicVisibility(h.nest_public_visibility === "admins" ? "admins" : "owners");
        setNestOrgVisibility(h.nest_org_visibility === "admins" ? "admins" : "owners");
        setSubagentRunsEnabled(!!h.subagent_runs_enabled);
        // Product analytics, if the operator configured a PostHog project.
        // No-op when the server sends no key (unset, or telemetry switched off).
        initAnalytics(h.posthog_key, h.posthog_host);
        if (typeof h.subagent_max_depth === "number") setSubagentMaxDepth(h.subagent_max_depth);
        if (typeof h.subagent_max_children === "number") setSubagentMaxChildren(h.subagent_max_children);

        const status = await api.getAdminStatus();
        if (cancelled) return;
        setAdminStatus(status);
        setAuthenticated(deriveAuthenticated(mode, status.me));
      } catch {
        if (!cancelled) setError("Cannot connect to server");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [deriveAuthenticated]);

  // Signed in (by any method) mid MCP OAuth flow: go back to the consent page.
  useEffect(() => {
    if (loading || !authenticated) return;
    const back = takeOAuthReturn();
    if (back) window.location.assign(back);
  }, [authenticated, loading]);

  // Swap browser tab favicon to the operator's custom logo when set.
  // The fallback href in index.html stays as the inline 🪺 SVG.
  useEffect(() => {
    if (!logoUrl) return;
    const link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (link) link.href = logoUrl;
  }, [logoUrl]);

  // Listen for 401s from any api.request — the server says our session
  // is invalid. Reset state so the user is bounced back to the login
  // gate without a manual refresh.
  useEffect(() => {
    const onUnauth = () => {
      ++seqRef.current;
      setAuthenticated(authMode === "open");
      setAdminStatus((prev) => (prev ? { ...prev, me: null } : prev));
    };
    window.addEventListener("auth:unauthorized", onUnauth);
    return () => window.removeEventListener("auth:unauthorized", onUnauth);
  }, [authMode]);

  // Cross-tab sync — logout / login in one tab fires a `storage` event in
  // every other tab on the same origin. Refresh from /auth/admin-status
  // so each tab settles to whatever the server says is current.
  //
  // Why this matters in AUTH_MODE=open: the server treats anonymous
  // callers as the open-mode admin, so a logged-out tab still gets 200s
  // on writes. No 401 ever fires, so the existing `auth:unauthorized`
  // signal can't tear down stale admin UI. The storage event closes
  // that gap without polling.
  //
  // The visibilitychange handler is the safety net: any tab that was
  // backgrounded across a logout in another tab will reconcile when
  // it regains focus, even if the storage event was missed (e.g. tab
  // was sleeping under aggressive browser power saving).
  useEffect(() => {
    const KEY = "cnst_auth_tick";
    const onStorage = (e: StorageEvent) => {
      if (e.key !== KEY) return;
      // Auth changed in a sibling tab — this tab's read cache may belong to
      // the previous identity.
      api.invalidateNestReads();
      void refresh().then((s) => {
        // Signed out there: what was typed here since goes too.
        if (s && !s.me && identity.current.siblingNeedsReset(null)) clearChatDrafts();
        // Signed out or switched in that tab: start this one clean too.
        if (s && identity.current.siblingNeedsReset(s.me?.email ?? null)) hardReset(window, "/");
      });
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    window.addEventListener("storage", onStorage);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener(OTHER_PERSON_EVENT, onVisible);
    return () => {
      window.removeEventListener(OTHER_PERSON_EVENT, onVisible);
      window.removeEventListener("storage", onStorage);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh]);

  // Notify sibling tabs that auth state changed. Writes a monotonically
  // increasing value to localStorage so the `storage` event fires even
  // when the new value matches the prior one (back-to-back logouts).
  // Same-tab listeners do NOT receive storage events, so the local
  // state update above still has to run independently.
  const broadcastAuthChange = useCallback(() => {
    try {
      localStorage.setItem("cnst_auth_tick", String(Date.now()));
    } catch {
      // Private mode / storage disabled — cross-tab sync degrades to
      // the visibilitychange safety net.
    }
  }, []);

  const loginSuccess = useCallback(
    (user?: LoginSuccessUser) => {
      const mySeq = ++seqRef.current;
      // The read cache may still hold the previous identity's responses
      // (anonymous view, or another user on a shared machine) — access is
      // per-user, so never let them cross an auth transition.
      api.invalidateNestReads();
      if (user && identity.current.signInNeedsReset(user.email)) {
        // Someone else was signed in on this page before: reload as this
        // person rather than reuse anything the previous one had open.
        broadcastAuthChange();
        hardReset(window, "/");
        return;
      }
      if (user) {
        const name = user.name ?? null;
        setAdminStatus((prev) => ({
          claimed: prev?.claimed ?? true,
          admin: prev?.admin ?? { email: user.email, name },
          me: { id: user.id, email: user.email, name, is_admin: user.is_admin },
        }));
        setAuthenticated(true);
      }
      broadcastAuthChange();
      // Reconcile from server in the background — guarded by seq so a
      // stale response can't overwrite this optimistic flip.
      (async () => {
        try {
          const s = await api.getAdminStatus();
          if (seqRef.current === mySeq) {
            setAdminStatus(s);
            setAuthenticated(deriveAuthenticated(authMode, s.me));
          }
        } catch {
          /* silent */
        }
      })();
    },
    [authMode, broadcastAuthChange, deriveAuthenticated],
  );

  const logout = useCallback(async () => {
    ++seqRef.current;
    // If this session was started via OIDC SSO, the server set a readable
    // marker cookie. Route logout through GET /auth/oidc/logout so the IdP
    // session ends too (RP-initiated logout) — otherwise the next "Sign in
    // with SSO" click silently re-authenticates. That endpoint tears the
    // local session down server-side and redirects back to "/", so we hand
    // the whole tab over to it rather than calling api.logout().
    const ssoSession = document.cookie
      .split(";")
      .some((c) => c.trim().startsWith("cnst_sso_session="));
    // Forget the analytics identity, this tab's first-run progress and what was written in the chat before the page goes away (the SSO path skips api.logout).
    identifyUser(null);
    clearFirstRunProgress(firstRunStore());
    clearOutbox();
    clearChatDrafts();
    if (ssoSession) {
      window.location.assign("/auth/oidc/logout");
      return;
    }
    try {
      await api.logout();
    } catch {
      // Even if the server call fails, treat the client as logged out —
      // the cookie may already be invalid and we don't want a stuck UI.
    }
    // Drop the read cache with the session — cached nest data belongs to the
    // identity that just signed out.
    api.invalidateNestReads();
    setAuthenticated(authMode === "open");
    setAdminStatus((prev) => (prev ? { ...prev, me: null } : prev));
    broadcastAuthChange();
    // A full page load ends every live stream, timer, in-flight read and
    // screen state the signed-out person had (lib/identity-switch.ts).
    hardReset(window, "/");
  }, [authMode, broadcastAuthChange]);

  const isAdmin = !!adminStatus?.me?.is_admin;

  return (
    <AuthContext.Provider
      value={{
        authMode,
        logoUrl,
        serverVersion,
        adminStatus,
        authenticated,
        isAdmin,
        workflowPlaneEnabled,
        promptowlTeamsEnabled,
        typeArtifactEnabled,
        typeTableEnabled,
        mcpOauthEnabled,
        emailConfigured,
        welcomeEmailsPerSharerDay,
        typeTaskEnabled,
        typeViewEnabled,
        hootieEnabled,
        metacognitionEnabled,
        docStreamEnabled,
        surfacesEnabled,
        docPinsEnabled,
        agentStreamEnabled,
        hootieBrand,
        navColor,
        runnerKeyConfigured,
        modelKeyReason,
        sharedDeployment,
        nestPublicVisibility,
        nestOrgVisibility,
        subagentRunsEnabled,
        subagentMaxDepth,
        subagentMaxChildren,
        loading,
        error,
        refresh,
        refreshHealth,
        loginSuccess,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside <AuthProvider>");
  }
  return ctx;
}
