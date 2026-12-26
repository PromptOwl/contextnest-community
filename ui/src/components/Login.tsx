import React, { useEffect, useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import * as api from "../lib/api";
import { attributionProps, landingAttribution, track } from "../lib/analytics";
import { CopyButton } from "@/components/ui/copy-button";
import { useAuth } from "../auth/AuthContext";
import { toast } from "sonner";

// Invite and share emails link here with ?invite=<email> — the address the
// invite went to, used to prefill and guide the sign-in.
const inviteEmail =
  typeof window !== "undefined"
    ? new URLSearchParams(window.location.search).get("invite")?.trim() || null
    : null;

// A reader who followed "Make your own nest" on a published page (/p/<slug>)
// arrives with ?ref=share (PO-1365). They came to make an account, so the form
// opens on Register where this server lets people register themselves.
const cameFromShare =
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).get("ref") === "share";

// "Get ContextNest free" on contextnest.ai links here with ?signup=1 (and to
// /distill, so the new account lands on Distill). Same rule as a share: open on
// Register where this server lets people register themselves.
const cameToSignUp =
  typeof window !== "undefined" &&
  new URLSearchParams(window.location.search).get("signup") === "1";

export function Login() {
  const { loginSuccess, logoUrl } = useAuth();
  const [mode, setMode] = useState<"login" | "register" | "promptowl">("login");
  const [email, setEmail] = useState(inviteEmail ?? "");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [deviceUrl, setDeviceUrl] = useState<string | null>(null);
  const [deviceCode, setDeviceCode] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);

  // PromptOwl sign-in gate (PROMPTOWL_SIGN_IN_GATE on the server). When
  // "admin-only", the button is hidden unless the admin opens the login
  // page with ?admin=1; when "disabled" it's hidden entirely. The server
  // enforces this regardless — this just keeps the UI honest.
  const [promptowlGate, setPromptowlGate] = useState<
    "open" | "admin-only" | "disabled"
  >("open");
  // Manual (email/password) sign-in mode (MANUAL_SIGN_IN on the server):
  //   "open"        — credential form + self-register.
  //   "invite-only" — credential form + "activate invite" (claim) only.
  //   "disabled"    — no credential form at all.
  // The server enforces all of this; the UI just stays honest.
  const [manualMode, setManualMode] = useState<
    "open" | "invite-only" | "disabled"
  >("open");
  // OIDC SSO (OIDC_* settings on the server). The server reports
  // oidc_enabled=true only when the flow is fully configured, so the button
  // never dead-ends. Issuer host picks the label (Microsoft / Google / SSO).
  const [oidc, setOidc] = useState<{ enabled: boolean; issuer: string }>({
    enabled: false,
    issuer: "",
  });
  // Google via PromptOwl — the server sends the URL only when it accepts
  // PromptOwl SSO tickets. A first-time Google user gets a PromptOwl account
  // there and a ContextNest account here (GET /auth/sso provisions it).
  const [googleUrl, setGoogleUrl] = useState("");
  const adminMode =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).has("admin");
  const showPromptOwl =
    promptowlGate === "open" || (promptowlGate === "admin-only" && adminMode);
  // Same gate as the PromptOwl button: this path signs in through PromptOwl.
  const showGoogle = !!googleUrl && showPromptOwl && !deviceUrl;
  const showManual = manualMode !== "disabled";
  const allowSelfRegister = manualMode === "open";

  // Label the SSO button by IdP host so the common cases read naturally.
  const ssoLabel = (() => {
    try {
      const host = new URL(oidc.issuer).host;
      if (host === "login.microsoftonline.com") return "Sign in with Microsoft";
      if (host === "accounts.google.com") return "Sign in with Google";
    } catch {
      // Unparseable issuer — fall through to the generic label.
    }
    return "Sign in with SSO";
  })();

  useEffect(() => {
    let cancelled = false;
    api
      .getHealth()
      .then((h) => {
        if (cancelled) return;
        setPromptowlGate(h.promptowl_sign_in_gate ?? "open");
        setManualMode(h.manual_sign_in ?? "open");
        const registerOpen = (h.manual_sign_in ?? "open") === "open";
        if ((cameFromShare || cameToSignUp) && registerOpen) setMode("register");
        // The sign-up step of the contextnest.ai funnel, with where the visit
        // came from and whether the page could open on Register.
        if (cameToSignUp) track("signup_page_arrival", { ...attributionProps(landingAttribution()), register_open: registerOpen });
        setOidc({ enabled: !!h.oidc_enabled, issuer: h.oidc_issuer ?? "" });
        setGoogleUrl(h.promptowl_google_url ?? "");
      })
      .catch(() => {
        if (!cancelled && cameToSignUp)
          track("signup_page_arrival", { ...attributionProps(landingAttribution()), register_open: false });
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Counted once per arrival, so sign-ups that start on a shared page can be
  // told apart (a no-op on a server with analytics off).
  useEffect(() => {
    if (cameFromShare) track("share_page_arrival", { ref: "share" });
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const res =
        mode === "register"
          ? await api.register(email, password, name)
          : await api.login(email, password);
      loginSuccess(
        res.user
          ? {
              id: res.user.id,
              email: res.user.email,
              name: res.user.name,
              is_admin: !!res.user.is_admin,
            }
          : undefined,
      );
    } catch (err: any) {
      // Same hint for every address — it must not reveal who was invited.
      setError(
        mode === "login" && err.status === 401
          ? `Invalid email or password. If you were invited, ${showPromptOwl ? "continue with PromptOwl using the invited email, or " : ""}use the temporary password from your invite email, or ask your admin to reset it.`
          : err.message,
      );
    } finally {
      setLoading(false);
    }
  };

  const handlePromptOwl = async () => {
    setError(null);
    setLoading(true);
    try {
      const device = await api.startDeviceAuth();
      // Pass the invited address on so PromptOwl can offer it at sign-in/up.
      const url = inviteEmail
        ? `${device.verificationUrl}${device.verificationUrl.includes("?") ? "&" : "?"}email=${encodeURIComponent(inviteEmail)}`
        : device.verificationUrl;
      setDeviceUrl(url);
      setDeviceCode(device.deviceCode);
      window.open(url, "_blank", "noopener,noreferrer");

      // Poll for approval. Only "pending" keeps the loop alive — any
      // other status (denied/rejected/expired/cancelled/unknown) is
      // terminal so the user isn't stuck on "Waiting for approval...".
      for (let i = 0; i < 180; i++) {
        await new Promise((r) => setTimeout(r, 2000));
        const poll = await api.pollDeviceAuth(device.deviceCode, device.clientSecret);
        if (poll.status === "approved" && poll.token) {
          const exchange = await api.exchangePromptOwlToken(poll.token);
          // A different PromptOwl account won't see what was shared with the
          // invited address — say so rather than land them on an empty server.
          const signedInAs = exchange.user?.email?.toLowerCase();
          if (inviteEmail && signedInAs && signedInAs !== inviteEmail.toLowerCase()) {
            toast.warning(
              `You signed in as ${signedInAs}, but the invite was for ${inviteEmail}. Nests shared with ${inviteEmail} won't show here — sign out and continue with PromptOwl using that email.`,
              { duration: 15000 },
            );
          }
          loginSuccess(
            exchange.user
              ? {
                  id: exchange.user.id,
                  email: exchange.user.email,
                  name: exchange.user.name,
                  is_admin: !!exchange.user.is_admin,
                }
              : undefined,
          );
          return;
        }
        if (poll.status === "pending") continue;

        const terminalMsg =
          poll.status === "denied" || poll.status === "rejected"
            ? "Login request was denied. Please try again to create a new authentication request."
            : poll.status === "expired"
              ? "Login expired. Try again."
              : poll.status === "cancelled"
                ? "Login cancelled. Try again."
                : `Login failed (status: ${poll.status}). Try again.`;
        setError(terminalMsg);
        setDeviceUrl(null);
        setDeviceCode(null);
        setLoading(false);
        return;
      }
      // Loop exhausted — 180 * 2s = 6 min w/o approval.
      setError("Login timed out waiting for approval. Try again.");
      setDeviceUrl(null);
      setDeviceCode(null);
      setLoading(false);
    } catch (err: any) {
      setError(err.message);
      setDeviceUrl(null);
      setDeviceCode(null);
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-background">
      <div className="w-full max-w-sm space-y-6 p-6">
        <div className="text-center">
          {logoUrl ? (
            <img
              src={logoUrl}
              alt=""
              className="h-12 w-12 mx-auto object-contain"
            />
          ) : (
            <span className="text-4xl">🪺</span>
          )}
          <h1 className="text-xl font-semibold mt-2">ContextNest</h1>
          <p className="text-sm text-muted-foreground">Community Server</p>
        </div>

        {inviteEmail && !deviceUrl && (
          <div className="rounded-md border border-primary/30 bg-primary/5 p-3 text-sm space-y-1">
            <p>
              You were invited as <strong>{inviteEmail}</strong>.
            </p>
            <p className="text-xs text-muted-foreground">
              {showPromptOwl
                ? "Continue with PromptOwl using this email — you can create a PromptOwl account there if you don't have one. Or sign in below with the temporary password from your invite email."
                : "Sign in below with the temporary password from your invite email."}
            </p>
          </div>
        )}

        {/* PromptOwl Login — hidden when the gate restricts it (server
            still enforces). Admin reaches it via ?admin=1. */}
        {showPromptOwl && (
          <button
            onClick={handlePromptOwl}
            disabled={loading}
            data-testid="login-promptowl-button"
            className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg border border-border bg-card hover:bg-secondary text-sm font-medium transition-colors"
          >
            {loading && deviceUrl
              ? "Waiting for approval..."
              : inviteEmail
                ? "Continue with PromptOwl"
                : "Login with PromptOwl"}
          </button>
        )}

        {showGoogle && (
          <a
            href={googleUrl}
            data-testid="login-google-button"
            className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg border border-border bg-card hover:bg-secondary text-sm font-medium transition-colors"
          >
            Sign in with Google
          </a>
        )}

        {/* OIDC SSO — a plain link: GET /auth/oidc/login 302s to the IdP and
            the callback lands back on "/" with a session cookie (or
            ?sso_error=<code>, which App.tsx surfaces as a toast). */}
        {/* An OIDC issuer of Google would duplicate the button above. */}
        {oidc.enabled && !deviceUrl && !(showGoogle && ssoLabel === "Sign in with Google") && (
          <a
            href="/auth/oidc/login"
            className="w-full flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg border border-border bg-card hover:bg-secondary text-sm font-medium transition-colors"
          >
            {ssoLabel}
          </a>
        )}

        {deviceUrl && (
          <div className="rounded-md border bg-muted/40 p-3 space-y-2">
            <p className="text-xs text-muted-foreground">
              A new tab opened at{" "}
              <a
                href={deviceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary underline"
              >
                PromptOwl
              </a>
              . If it asks for a verification code, use this:
            </p>
            {deviceCode && (
              <div className="flex items-center gap-2">
                <code className="flex-1 bg-background border rounded px-2 py-1.5 text-xs font-mono break-all">
                  {deviceCode}
                </code>
                <CopyButton text={deviceCode} label="Copy" />
              </div>
            )}
          </div>
        )}

        {/* Hide email/password path while PromptOwl device-auth flow is
            live — keeps focus on the active flow and avoids accidental
            credential entry mid-poll — or when manual sign-in is disabled. */}
        {!deviceUrl && showManual && (
          <>
            {(showPromptOwl || showGoogle || oidc.enabled) && (
              <div className="relative">
                <div className="absolute inset-0 flex items-center">
                  <div className="w-full border-t border-border" />
                </div>
                <div className="relative flex justify-center text-xs uppercase">
                  <span className="bg-background px-2 text-muted-foreground">or</span>
                </div>
              </div>
            )}

            {/* Email/Password */}
            <form onSubmit={handleSubmit} className="space-y-3">
              {mode === "register" && (
                <input
                  type="text"
                  placeholder="Name"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  data-testid="login-name-input"
                  className="w-full px-3 py-2 rounded-md border border-input bg-background text-sm"
                />
              )}
              <input
                type="email"
                placeholder="Email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                data-testid="login-email-input"
                className="w-full px-3 py-2 rounded-md border border-input bg-background text-sm"
              />
              <div className="relative">
                <input
                  type={showPassword ? "text" : "password"}
                  placeholder="Password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  data-testid="login-password-input"
                  className="w-full px-3 py-2 pr-9 rounded-md border border-input bg-background text-sm"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  tabIndex={-1}
                  className="absolute inset-y-0 right-0 flex items-center px-2 text-muted-foreground hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-r-md"
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              </div>
              <button
                type="submit"
                disabled={loading}
                data-testid="login-submit-button"
                className="w-full py-2.5 px-4 rounded-lg bg-primary text-primary-foreground text-sm font-medium hover:opacity-90 disabled:opacity-50"
              >
                {loading ? "..." : mode === "register" ? "Create Account" : "Login"}
              </button>
            </form>
          </>
        )}

        {error && (
          <p className="text-sm text-destructive text-center" data-testid="login-error">{error}</p>
        )}

        {/* Self sign-up link — open mode only. Invited users don't self-serve:
            their admin shares a password; they log in and change it. */}
        {!deviceUrl && showManual && allowSelfRegister && (
          <p className="text-xs text-center text-muted-foreground">
            {mode === "login" ? (
              <>
                No account?{" "}
                <button onClick={() => setMode("register")} data-testid="login-register-toggle" className="text-primary underline">
                  Register
                </button>
              </>
            ) : (
              <>
                Have an account?{" "}
                <button onClick={() => setMode("login")} className="text-primary underline">
                  Login
                </button>
              </>
            )}
          </p>
        )}

        {/* Nothing to show: manual off, PromptOwl hidden for this visitor,
            and no SSO. The admin-only ?admin=1 link below still lets the
            admin in. */}
        {!deviceUrl && !showManual && !showPromptOwl && !showGoogle && !oidc.enabled && (
          <p className="text-sm text-center text-muted-foreground">
            Sign-in is restricted on this server. Contact your admin for access.
          </p>
        )}

        {/* Admin reaches PromptOwl sign-in here when it's gated off the
            main page. */}
        {promptowlGate === "admin-only" && !adminMode && !deviceUrl && (
          <p className="text-xs text-center text-muted-foreground">
            <a href="?admin=1" className="text-primary underline">
              Admin sign-in
            </a>
          </p>
        )}
      </div>
    </div>
  );
}
