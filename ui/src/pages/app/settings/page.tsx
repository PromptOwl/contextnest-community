/**
 * SettingsPage — server-level admin settings. A home for toggles that aren't
 * per-nest. Every field persists to the same /admin/settings endpoint, so the
 * page edits a local DRAFT and commits everything with one global Save (next
 * to the title) instead of a Save button per card. Cards are grouped into
 * tabs by role so the page stays short. Add a new setting to a tab's <Card>
 * list and to that tab's `keys` (so the unsaved-changes dot tracks it).
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { KeyRound, Shield, Loader2, Eye, EyeOff, Users, Globe2, Plus, Trash2, Pencil, Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { PageTitle } from "@/components/ui/page-title";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { BetaBadge } from "@/components/ui/beta-badge";
import type { AdminSettings, SignInGate, ManualSignIn, CommunitySite } from "../../../lib/api";
import {
  sendTestNotification,
  addCommunitySite,
  updateCommunitySite as updateCommunitySiteApi,
  removeCommunitySite,
} from "../../../lib/api";
import { bypassNavGuard, setNavGuard } from "../../../lib/nav-guard";
import { reads } from "../../../lib/queries";
import { CopyButton } from "@/components/ui/copy-button";
import { getAdminSettings, updateAdminSettings } from "../../../lib/api";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ModelPicker } from "@/components/ModelPicker";
import { useAuth } from "../../../auth/AuthContext";
import { AgentConnectPanel } from "./AgentConnectPanel";
import { LicensePanel } from "./LicensePanel";
import { NetworkStatusPanel } from "./NetworkStatusPanel";
import { NavColorField } from "./NavColorField";
import { SlackLinksPanel } from "./SlackLinksPanel";
import hootieIcon from "../../../assets/hootie.svg";
import { HootieInstructions } from "../../../components/HootieInstructions";
import { toast } from "sonner";
import { generateBufferKey } from "../../../lib/control-room-setup";
import { SlackAppCard } from "../control-room/SlackAppCard";
import { modelSourceLine } from "../../../lib/model-key-copy";
import { useAppNav } from "../../../lib/app-nav";

interface SettingsPageProps {
  settings: AdminSettings | null;
  onUpdate: (
    patch: Partial<AdminSettings>,
  ) => void | Promise<void>;
}

const GOOGLE_ISSUER = "https://accounts.google.com";

const GATE_OPTIONS: { value: SignInGate; label: string; hint: string }[] = [
  { value: "open", label: "Everyone", hint: "Anyone can sign in with PromptOwl." },
  { value: "admin-only", label: "Admins only", hint: "Only the server admin can use PromptOwl sign-in." },
  { value: "disabled", label: "Off", hint: "Hide PromptOwl sign-in." },
];

const MANUAL_OPTIONS: { value: ManualSignIn; label: string; hint: string }[] = [
  { value: "open", label: "Everyone", hint: "Anyone can sign in and create their own account." },
  { value: "invite-only", label: "Invite only", hint: "Invited users sign in and set a password; no self sign-up." },
  { value: "disabled", label: "Off", hint: "No email & password sign-in — PromptOwl only." },
];

/**
 * Which settings live under each tab. `keys` drives the tab's unsaved-changes
 * dot AND maps a rejected-save field back to its tab: the server returns errors
 * keyed by field name (`fieldErrors`), so a bad From address focuses
 * Notifications by exact key — no message-text scraping.
 */
const TABS: {
  id: string;
  label: string;
  keys: (keyof AdminSettings)[];
  /** Hide the tab unless this holds for the draft. */
  visible?: (d: AdminSettings) => boolean;
}[] = [
  {
    id: "basic",
    label: "Basic",
    keys: [
      "community_name",
      "public_base_url",
      "logo_url",
      "nav_color",
      "manual_sign_in",
      "promptowl_sign_in_gate",
      "posthog_key",
      "posthog_host",
      "max_body_bytes",
      "trace_retention_days",
      "import_io_concurrency",
      "message_log_retention_days",
      "message_log_store_bodies",
      "run_retention_days",
    ],
  },
  {
    // Every on/off feature switch. Switches with their own config (SSO)
    // open a dedicated tab while on.
    id: "features",
    label: "Features",
    keys: [
      "workflow_plane_enabled",
      "subagent_runs_enabled",
      "metacognition_enabled",
      "surfaces_enabled",
      "onboarding_enabled",
      "distill_enabled",
      "github_app_id",
      "github_app_slug",
      "github_app_client_id",
      "github_app_client_secret",
      "github_app_private_key",
      "google_drive_client_id",
      "google_drive_client_secret",
      "experimental_doc_stream_enabled",
      "experimental_doc_pins",
      "team_chat_enabled",
      "channel_agent_default_on",
      "agent_webhook_internal_hosts",
      "subagent_max_depth",
      "subagent_max_children",
      "promptowl_teams_enabled",
      "type_artifact_enabled",
      "type_table_enabled",
      "telemetry_enabled",
      "nest_creation",
      "nest_public_visibility",
      "nest_org_visibility",
      "people_suggest_all_users",
      "shared_deployment",
      "oidc_enabled",
      "sso_token_exchange_enabled",
      "openai_apps_challenge",
    ],
  },
  {
    id: "sso",
    label: "Single sign-on",
    visible: (d) => d.oidc_enabled || d.sso_token_exchange_enabled,
    keys: [
      "oidc_issuer",
      "oidc_client_id",
      "oidc_client_secret",
      "oidc_allowed_domains",
      "oidc_auto_provision",
      "oidc_department_tagging",
      "mcp_signing_secret",
      "mcp_token_ttl_seconds",
      "ms_token_exchange_enabled",
      "ms_client_id",
      "ms_tenant_id",
      "google_token_exchange_enabled",
      "google_client_id",
      "mcp_oauth_enabled",
    ],
  },
  {
    // Surfaces (Slack → nest): shown while the Features switch is on.
    id: "surfaces",
    label: "Surfaces",
    visible: (d) => !!d.surfaces_enabled,
    keys: [
      "surfaces_buffer_key",
      "surfaces_judge_model",
      "surfaces_quiet_minutes",
      "surfaces_max_auto_judges",
      "surfaces_default_cap_usd",
      "surfaces_org_name",
      "surfaces_slack_self_serve",
    ],
  },
  {
    // The in-app chatbot, with the model key it depends on.
    id: "hootie",
    label: "Hootie",
    keys: [
      "provider_keys",
      "anthropic_base_url",
      "anthropic_api_key",
      "model_fallback_promptowl",
      "hootie_enabled",
      "hootie_proactive",
      "hootie_model",
      "hootie_name",
      "hootie_logo_url",
      "hootie_accent_color",
      "hootie_greeting",
    ],
  },
  {
    id: "notifications",
    label: "Notifications",
    keys: [
      "slack_webhook_url",
      "msteams_webhook_url",
      "email_provider",
      "smtp_url",
      "ses_region",
      "ses_access_key_id",
      "ses_secret_access_key",
      "notify_email_from",
      "notify_email_to",
    ],
  },
  {
    // Not draft-backed like the tabs above — sites are added/edited/removed
    // immediately via their own API calls (like the superadmins panel on the
    // Teammates page), so this tab has no keys to track for the unsaved dot.
    id: "community-sites",
    label: "Community sites",
    keys: [],
  },
  {
    // Docs only — nothing here persists, so no keys for the unsaved dot.
    id: "agents",
    label: "Connecting agents",
    keys: [],
  },
  {
    // Read-only health checks, probes and the deployment guide.
    id: "network",
    label: "Network & status",
    keys: [],
  },
  {
    id: "license",
    label: "License",
    keys: [],
  },
];

/**
 * Attributes that keep credential managers out of the settings fields.
 *
 * Nothing on this page is the admin's OWN credential — they're server-side
 * secrets (OIDC client secret, Anthropic key, SMTP URL). Left alone, Chrome
 * and the password-manager extensions read a `type="password"` box as a login
 * form and stuff the admin's saved password into it, which then SAVES as the
 * server's config on the next PATCH. Silent, and confusing to unpick.
 *
 * Three different opt-outs because they honour different things:
 *   - autoComplete="new-password" — the only value Chrome/Safari respect on a
 *     password input; plain "off" is ignored there by design.
 *   - data-1p-ignore / data-lpignore — 1Password and LastPass ignore the
 *     autocomplete attribute entirely and need their own vendor opt-out.
 */
const noAutofill = (type: string) =>
  ({
    autoComplete: type === "password" ? "new-password" : "off",
    "data-1p-ignore": true,
    "data-lpignore": "true",
    "data-form-type": "other",
  }) as const;

/** Controlled text input bound straight to the draft (no per-field Save). */
/** Providers an Enterprise (byok) server can add its own key for. */
const OWN_PROVIDERS = [
  ["claude", "Anthropic"],
  ["openai", "OpenAI"],
  ["gemini", "Google Gemini"],
  ["grok", "xAI Grok"],
  ["groq", "Groq"],
] as const;

/**
 * Own-provider key rows (inside the Model keys card). Write-only like any
 * secret: staged in the draft as `provider_keys` (string = set, null =
 * clear) and sent with the global Save; PromptOwl checks and keeps them in its
 * model gateway, this server only sees the masked tail.
 */
function ProviderKeyFields({
  draft,
  current,
  fieldErrors,
  set,
}: {
  draft: Record<string, string | null>;
  current: Record<string, { masked: string }>;
  fieldErrors: Record<string, string>;
  set: (next: Record<string, string | null>) => void;
}) {
  const stage = (p: string, v: string | null | undefined) => {
    const next = { ...draft };
    // Typing then deleting must not read as "clear": empty = untouched.
    if (v === undefined || v === "") delete next[p];
    else next[p] = v;
    set(next);
  };
  return (
    <>
        {OWN_PROVIDERS.map(([p, label]) => (
          <div key={p} className="space-y-1.5" data-testid={`settings-provider-${p}`}>
            <Label htmlFor={`provider-key-${p}`}>{label}</Label>
            <div className="text-xs text-muted-foreground">
              {draft[p] === null
                ? "Will be cleared when you save."
                : current[p]
                  ? `Current: ••••${current[p].masked}`
                  : "Not set."}
            </div>
            <TextField
              id={`provider-key-${p}`}
              type="password"
              error={fieldErrors[`provider_keys.${p}`]}
              value={typeof draft[p] === "string" ? (draft[p] as string) : ""}
              placeholder="Paste to set or replace"
              onChange={(v) => stage(p, v)}
            />
            {current[p] && draft[p] !== null && (
              <button type="button" className="text-xs text-destructive hover:underline" onClick={() => stage(p, null)}>
                Clear key
              </button>
            )}
            {draft[p] === null && (
              <button type="button" className="text-xs text-muted-foreground hover:underline" onClick={() => stage(p, undefined)}>
                Keep current key
              </button>
            )}
          </div>
        ))}
    </>
  );
}

/** Hootie's model: one of the models this server's key can reach (PromptOwl's
 *  team models on the gateway, the provider's on an own key). If the list
 *  can't be loaded, a name can still be typed. */
function HootieModelField({
  value,
  error,
  onChange,
  reloadKey,
}: {
  value: string;
  error?: string;
  onChange: (v: string) => void;
  /** Changes when the own-provider keys change, so the list is fetched again. */
  reloadKey?: string;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor="hootie-model">Model</Label>
      <ModelPicker
        id="hootie-model"
        testId="settings-hootie-model"
        value={value}
        onChange={onChange}
        error={error}
        reloadKey={reloadKey}
        hint={(n) =>
          n
            ? `The model Hootie answers with — ${n} available on this server.`
            : "The model Hootie answers with. The list of available models couldn't be loaded, so type its name (through a gateway, the gateway's name for it)."
        }
      />
    </div>
  );
}

/** A write-only secret: shows set / not set, takes a new value, or clears (null). */
function SecretField({
  id,
  label,
  isSet,
  value,
  onChange,
  placeholder,
  error,
  action,
  multiline,
}: {
  id: string;
  label: string;
  isSet: boolean;
  value: string | null | undefined;
  onChange: (v: string | null | undefined) => void;
  placeholder?: string;
  error?: string;
  /** A control beside the label (po-1448: Generate for the buffer key). */
  action?: ReactNode;
  /** A value with line ends (a PEM key): a one-line input removes them on paste. */
  multiline?: boolean;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={id}>{label}</Label>
        {action}
      </div>
      <div className="text-xs text-muted-foreground">
        {value === null ? "Will be cleared when you save." : isSet ? "Set (hidden)." : "Not set."}
      </div>
      {multiline ? (
        <>
          <Textarea id={id} className="font-mono text-xs" rows={4} spellCheck={false} autoComplete="off" aria-invalid={!!error} value={typeof value === "string" ? value : ""} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
          {error && <p className="text-xs text-destructive">{error}</p>}
        </>
      ) : (
        <TextField id={id} type="password" error={error} value={typeof value === "string" ? value : ""} placeholder={placeholder} onChange={onChange} />
      )}
      {isSet && value !== null && (
        <button type="button" className="text-xs text-destructive hover:underline" onClick={() => onChange(null)}>
          Clear
        </button>
      )}
      {value === null && (
        <button type="button" className="text-xs text-muted-foreground hover:underline" onClick={() => onChange(undefined)}>
          Keep current value
        </button>
      )}
    </div>
  );
}

/**
 * po-1448: make a buffer key in the browser. It reaches the server only on
 * Save. Replacing a saved key asks first: what Nest holds now can't be read.
 */
function GenerateBufferKey({ isSet, onKey }: { isSet: boolean; onKey: (key: string) => void }) {
  const [confirm, setConfirm] = useState(false);
  const make = () => {
    onKey(generateBufferKey());
    setConfirm(false);
    toast.success("New key ready. Click Save to use it.");
  };
  return (
    <>
      <Button type="button" variant="outline" size="sm" className="h-7 px-2 text-xs" onClick={() => (isSet ? setConfirm(true) : make())} data-testid="generate-buffer-key">
        Generate
      </Button>
      <AlertDialog open={confirm} onOpenChange={setConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Replace the buffer key?</AlertDialogTitle>
            <AlertDialogDescription>
              Messages Nest is holding right now were encrypted with the old key and will be lost. Approved notes aren&apos;t affected. Nothing changes until you click Save.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={make}>Generate a new key</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** The registration steps of the GitHub App (Distill page), with the callback URL of this server. */
function GoogleDriveGuide({ baseUrl }: { baseUrl: string | null | undefined }) {
  const callback = baseUrl ? `${baseUrl.replace(/\/+$/, "")}/connections/google/callback` : null;
  return (
    <details className="rounded-md border px-3 py-2 text-sm" data-testid="google-drive-guide">
      <summary className="cursor-pointer font-medium">How to make the Google client</summary>
      <ol className="mt-2 list-decimal space-y-2 pl-5 text-foreground/80">
        <li>
          In the Google Cloud console, open a project and turn on the Google Drive API.
        </li>
        <li>
          Set up the OAuth consent screen. Add the scope <code className="rounded bg-muted px-1 text-xs">drive.readonly</code>.
        </li>
        <li>
          Choose the audience. "Internal" (Google Workspace only) needs no Google review. An "External" app in "Testing" status gets tokens that stop after 7 days, so schedules stop too. An "External" app in production needs Google verification, because <code className="rounded bg-muted px-1 text-xs">drive.readonly</code> is a restricted scope.
        </li>
        <li>
          Open{" "}
          <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noreferrer" className="underline">
            Credentials
          </a>{" "}
          and create an OAuth client ID of the type "Web application".
        </li>
        {callback ? (
          <li>
            Add this authorized redirect URI:
            <div className="mt-1 flex min-w-0 items-center gap-2">
              <code className="min-w-0 truncate rounded bg-muted px-1.5 py-0.5 text-xs">{callback}</code>
              <CopyButton text={callback} toastMessage="Copied" />
            </div>
          </li>
        ) : (
          <li className="text-red-800">Set Public base URL in the Basic tab first. The redirect URI is built from it.</li>
        )}
        <li>Copy the client ID and the client secret into the fields below.</li>
      </ol>
    </details>
  );
}

function GithubAppGuide({ baseUrl }: { baseUrl: string | null | undefined }) {
  const callback = baseUrl ? `${baseUrl.replace(/\/+$/, "")}/connections/github/callback` : null;
  return (
    <details className="rounded-md border px-3 py-2 text-sm" data-testid="github-app-guide">
      <summary className="cursor-pointer font-medium">How to register the app</summary>
      <ol className="mt-2 list-decimal space-y-2 pl-5 text-foreground/80">
        <li>
          Open{" "}
          <a href="https://github.com/settings/apps/new" target="_blank" rel="noreferrer" className="underline">
            github.com/settings/apps/new
          </a>
          , or the same page of your organization.
        </li>
        {callback ? (
          <li>
            Set the callback URL:
            <div className="mt-1 flex min-w-0 items-center gap-2">
              <code className="min-w-0 truncate rounded bg-muted px-1.5 py-0.5 text-xs">{callback}</code>
              <CopyButton text={callback} toastMessage="Copied" />
            </div>
          </li>
        ) : (
          <li className="text-red-800">Set Public base URL in the Basic tab first. The callback URL is built from it.</li>
        )}
        <li>Turn on "Request user authorization (OAuth) during installation".</li>
        <li>Keep "Expire user authorization tokens" on.</li>
        <li>Turn the webhook off.</li>
        <li>Set the repository permissions Contents and Metadata to read-only. Set no other permission.</li>
        <li>Create a private key. Copy the App ID, the slug, the client ID and the client secret into the fields below.</li>
      </ol>
    </details>
  );
}

export function TextField({
  id,
  value,
  placeholder,
  onChange,
  type = "text",
  error,
}: {
  /** Set it when a <Label htmlFor> points here, or the label labels nothing. */
  id?: string;
  value: string;
  placeholder?: string;
  onChange: (v: string) => void;
  type?: string;
  /** The server's reason this field was rejected on the last save. */
  error?: string;
}) {
  // Secret fields get a show/hide toggle so an admin can verify what they
  // typed. noAutofill stays keyed on the DECLARED type (password), so revealing
  // it doesn't re-open the door to credential managers stuffing the box.
  const isPassword = type === "password";
  const [reveal, setReveal] = useState(false);
  return (
    <div className="flex-1">
      {/* The reveal button spans the input alone, so an error line below
          doesn't stretch it. */}
      <div className="relative">
      <Input
        id={id}
        value={value}
        type={isPassword && reveal ? "text" : type}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={!!error}
        className={`flex-1 ${isPassword ? "pr-9" : ""} ${error ? "border-destructive focus-visible:ring-destructive" : ""}`}
        {...noAutofill(type)}
      />
      {isPassword && (
        // po-1525: a saved secret never comes back to the browser, so an empty
        // box has nothing to reveal: disable the eye and say why.
        <button
          type="button"
          tabIndex={-1}
          disabled={!value}
          onClick={() => setReveal((r) => !r)}
          className="absolute inset-y-0 right-0 flex items-center px-2.5 text-muted-foreground hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:text-muted-foreground"
          title={!value ? "Saved values stay hidden. Type a new value to show it." : reveal ? "Hide" : "Show"}
          aria-label={reveal ? "Hide value" : "Show value"}
        >
          {reveal ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
        </button>
      )}
      </div>
      {error && <p className="mt-1 text-xs text-destructive">{error}</p>}
    </div>
  );
}

/** Megabytes input that reads/writes the draft's byte count. */
function MbField({
  bytes,
  onChange,
}: {
  bytes: number;
  onChange: (bytes: number) => void;
}) {
  const [mb, setMb] = useState(String(Math.round(bytes / (1024 * 1024))));
  useEffect(() => setMb(String(Math.round(bytes / (1024 * 1024)))), [bytes]);
  return (
    <div className="flex items-center gap-2 max-w-xs">
      <Input
        type="number"
        value={mb}
        onChange={(e) => {
          setMb(e.target.value);
          const n = Number(e.target.value);
          if (Number.isFinite(n) && n > 0)
            onChange(Math.floor(n * 1024 * 1024));
        }}
        {...noAutofill("number")}
      />
      <span className="text-sm text-muted-foreground shrink-0">MB</span>
    </div>
  );
}

/** Small integer input bound to the draft. Keeps a local string so the field
 *  can go transiently empty while typing; only pushes valid integers up. */
function NumField({
  value,
  onChange,
  min,
  max,
}: {
  value: number;
  onChange: (n: number) => void;
  min?: number;
  max?: number;
}) {
  const [s, setS] = useState(String(value));
  useEffect(() => setS(String(value)), [value]);
  return (
    <Input
      type="number"
      min={min}
      max={max}
      value={s}
      className="max-w-[7rem]"
      onChange={(e) => {
        setS(e.target.value);
        const n = Number(e.target.value);
        if (Number.isInteger(n)) onChange(n);
      }}
      {...noAutofill("number")}
    />
  );
}

function SettingsPage({ settings, onUpdate }: SettingsPageProps) {
  // Local editable copy. Re-synced whenever the server value changes (initial
  // load, and after a successful save — which clears the dirty state).
  // Write-only fields (secrets, `provider_keys`) are edited through the same
  // draft + `set()` + global Save: absent = untouched, string = set, null = clear.
  const [draft, setDraft] = useState<AdminSettings | null>(settings);
  const [saving, setSaving] = useState(false);
  const qc = useQueryClient();
  // Auth mode isn't an admin setting — it's boot-time config, reported on
  // /health and already derived once in AuthContext. The Connecting-agents
  // tab needs it so open-mode deployments aren't told to send a credential
  // that doesn't exist; read it from there rather than mounting a second
  // query, so there's one place that decides what "open mode" means.
  const { authMode } = useAuth();
  // Error from the last failed save (shape validation or SMTP verify), shown
  // inline near the fields. Cleared on the next edit or a successful save.
  const [saveError, setSaveError] = useState<string | null>(null);
  // Per-field reasons from the same failed save, shown on the fields themselves.
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  // Controlled tab so a failed save can jump the admin to the tab holding the
  // rejected field — otherwise the error banner points at fields on a tab
  // they've navigated away from.
  // Opened on a tab: Hootie's "Open Server settings" names one (openPage's
  // section), and Back from Hootie's system nest links to `?tab=hootie`.
  const { initialSection } = useAppNav();
  const [activeTab, setActiveTab] = useState<string>(() => {
    const want = initialSection ?? new URLSearchParams(window.location.search).get("tab");
    return want && TABS.some((t) => t.id === want) ? want : "basic";
  });
  // SSO provider picked before an issuer is typed (enterprise with no issuer yet).
  const [oidcPick, setOidcPick] = useState<"google" | "enterprise" | null>(null);
  // Switching SSO off while on its tab hides that tab — fall back to Features.
  const visibleTabs = TABS.filter((t) => !t.visible || (draft && t.visible(draft)));
  const currentTab = visibleTabs.some((t) => t.id === activeTab) ? activeTab : "features";
  useEffect(() => {
    if (settings) setDraft(settings);
  }, [settings]);

  // Community sites — official sites trusted for SSO auto-login. Not part of
  // the settings draft: each row is its own resource, added/edited/removed
  // immediately (mirrors the superadmins panel on the Teammates page).
  const [communitySites, setCommunitySites] = useState<CommunitySite[] | null>(null);
  const [communitySitesError, setCommunitySitesError] = useState<string | null>(null);
  const fetchCommunitySites = async () => {
    try {
      // Invalidate first so a call after a write (add/edit/delete/toggle)
      // always hits the network instead of returning the stale cached list —
      // same reasoning as ApiKeysPage's refresh().
      await qc.invalidateQueries({ queryKey: reads.communitySites().queryKey });
      const res = await qc.fetchQuery(reads.communitySites());
      setCommunitySites(res.community_sites);
      setCommunitySitesError(null);
    } catch (e: any) {
      setCommunitySitesError(e.message);
    }
  };
  useEffect(() => {
    fetchCommunitySites();
  }, []);
  const [siteDialog, setSiteDialog] = useState<
    { mode: "add" } | { mode: "edit"; site: CommunitySite } | null
  >(null);
  const [siteForm, setSiteForm] = useState({ name: "", url: "", secret: "", is_active: true });
  const [siteSaving, setSiteSaving] = useState(false);
  const [siteFormError, setSiteFormError] = useState<string | null>(null);
  const [deleteSiteTarget, setDeleteSiteTarget] = useState<CommunitySite | null>(null);
  const [deletingSite, setDeletingSite] = useState(false);

  const openAddSiteDialog = () => {
    setSiteForm({ name: "", url: "", secret: "", is_active: true });
    setSiteFormError(null);
    setSiteDialog({ mode: "add" });
  };
  const openEditSiteDialog = (site: CommunitySite) => {
    setSiteForm({ name: site.name, url: site.url, secret: "", is_active: site.is_active });
    setSiteFormError(null);
    setSiteDialog({ mode: "edit", site });
  };
  const saveSiteDialog = async () => {
    if (!siteDialog) return;
    setSiteSaving(true);
    setSiteFormError(null);
    try {
      if (siteDialog.mode === "add") {
        await addCommunitySite({
          name: siteForm.name.trim(),
          url: siteForm.url.trim(),
          secret: siteForm.secret.trim(),
          is_active: siteForm.is_active,
        });
      } else {
        const patch: Partial<{ name: string; url: string; secret: string; is_active: boolean }> = {
          name: siteForm.name.trim(),
          url: siteForm.url.trim(),
          is_active: siteForm.is_active,
        };
        if (siteForm.secret.trim()) patch.secret = siteForm.secret.trim();
        await updateCommunitySiteApi(siteDialog.site.id, patch);
      }
      setSiteDialog(null);
      await fetchCommunitySites();
    } catch (e: any) {
      setSiteFormError(e.message);
    } finally {
      setSiteSaving(false);
    }
  };
  const toggleSiteActive = async (site: CommunitySite) => {
    try {
      await updateCommunitySiteApi(site.id, { is_active: !site.is_active });
      await fetchCommunitySites();
    } catch (e: any) {
      toast.error(e.message);
    }
  };
  const confirmDeleteSite = async () => {
    if (!deleteSiteTarget) return;
    setDeletingSite(true);
    try {
      await removeCommunitySite(deleteSiteTarget.id);
      setDeleteSiteTarget(null);
      await fetchCommunitySites();
    } catch (e: any) {
      toast.error(e.message);
    } finally {
      setDeletingSite(false);
    }
  };

  // Same alphabet and length the server serves (OPENAI_APPS_CHALLENGE_RE in
  // src/config.ts); checked here so a bad paste is flagged before the 400.
  const openaiToken = (draft?.openai_apps_challenge ?? "").trim();
  const openaiTokenError =
    openaiToken && !/^[A-Za-z0-9._-]{1,512}$/.test(openaiToken)
      ? "Paste the token exactly as OpenAI shows it: letters, digits, dashes, underscores or dots, no spaces."
      : undefined;

  const set = (patch: Partial<AdminSettings>) => {
    setDraft((d) => (d ? { ...d, ...patch } : d));
    // Any edit invalidates a prior save error — let the admin retry cleanly.
    setSaveError(null);
    setFieldErrors({});
  };

  // null and "" are equivalent for the nullable string fields (backend stores
  // "" as null), so normalize before comparing to avoid a phantom dirty state.
  const dirtyKeys = useMemo(() => {
    if (!draft || !settings) return [] as (keyof AdminSettings)[];
    const base = settings as unknown as Record<string, unknown>;
    return (Object.keys(draft) as (keyof AdminSettings)[]).filter((k) => {
      // Write-only keys: the server hands back only a mask/presence flag, so
      // there's no value to diff against — "staged" means a non-empty string
      // (set) or null (clear). Everything else diffs by value like normal.
      if (
        k === "anthropic_api_key" ||
        k === "oidc_client_secret" ||
        k === "mcp_signing_secret" ||
        k === "ses_secret_access_key" ||
        k === "surfaces_buffer_key" ||
        k === "surfaces_slack_hosted_client_secret" ||
        k === "surfaces_slack_hosted_signing_secret" ||
        k === "github_app_client_secret" ||
        k === "github_app_private_key" ||
        k === "google_drive_client_secret"
      ) {
        const v = draft[k];
        return (typeof v === "string" && v.trim() !== "") || v === null;
      }
      if (k === "provider_keys") return Object.keys(draft.provider_keys ?? {}).length > 0;
      return (
        ((draft as unknown as Record<string, unknown>)[k] ?? "") !==
        (base[k] ?? "")
      );
    });
  }, [draft, settings]);
  const isDirty = dirtyKeys.length > 0;
  // Leaving with unsaved settings asks first, as on the Structure rules page.
  const [leave, setLeave] = useState<(() => void) | null>(null);
  useEffect(() => {
    if (!isDirty) return;
    setNavGuard((proceed) => {
      setLeave(() => proceed);
      return true;
    });
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => {
      setNavGuard(null);
      window.removeEventListener("beforeunload", warn);
    };
  }, [isDirty]);
  const dirtyInTab = (keys: (keyof AdminSettings)[]) =>
    keys.some((k) => dirtyKeys.includes(k));

  const save = async () => {
    if (!draft || !isDirty) return;
    const patch: Partial<AdminSettings> = {};
    for (const k of dirtyKeys) (patch as Record<string, unknown>)[k] = draft[k];
    setSaving(true);
    setSaveError(null);
    setFieldErrors({});
    try {
      await onUpdate(patch);
    } catch (e: any) {
      // Surface the server's reason inline so the admin sees exactly why the
      // save was blocked, and keep the draft so the values stay put for
      // correction. Focus the tab that owns the rejected field so the banner and
      // the offending input are visible together. The server keys each error by
      // field name (`fieldErrors`) — match on that exactly; fall back to "the
      // first tab with an edited field" only if the body carried no field keys.
      setSaveError(e?.message || "Failed to save settings");
      const errs: Record<string, string> = e?.body?.fieldErrors ?? {};
      setFieldErrors(errs);
      const badFields = Object.keys(errs);
      const owns = (t: (typeof TABS)[number]) =>
        // "provider_keys.openai" belongs to the tab holding "provider_keys".
        badFields.some((f) => (t.keys as string[]).includes(f.split(".")[0]));
      const offending = badFields.length
        ? TABS.find(owns)
        : TABS.find((t) => t.keys.some((k) => dirtyKeys.includes(k)));
      if (offending) setActiveTab(offending.id);
    } finally {
      setSaving(false);
    }
  };
  // Discard asks first — it throws away every unsaved edit (CU-wdqcq06a1t).
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const discard = () => {
    setConfirmDiscard(false);
    if (settings) setDraft(settings);
    setOidcPick(null);
    setSaveError(null);
    setFieldErrors({});
  };

  // "Send test" for the Slack/Teams webhook cards. The server tests the SAVED
  // webhook (it reads config), so the button keys off `settings`, not `draft`:
  // nothing saved → disabled; unsaved edits → a hint that the test hits the
  // old value until Save.
  const [testing, setTesting] = useState<null | "slack" | "teams">(null);
  const sendTest = async (channel: "slack" | "teams") => {
    setTesting(channel);
    try {
      await sendTestNotification(channel);
      toast.success(
        `Test ${channel === "slack" ? "Slack" : "Teams"} notification sent — check the channel.`,
      );
    } catch (e: any) {
      toast.error(e?.message || "Test notification failed.");
    } finally {
      setTesting(null);
    }
  };
  const testButton = (
    channel: "slack" | "teams",
    field: "slack_webhook_url" | "msteams_webhook_url",
  ) => (
    <div className="mt-3 flex items-center gap-2">
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={testing === channel || !settings?.[field]}
        onClick={() => sendTest(channel)}
      >
        {testing === channel && (
          <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
        )}
        Send test
      </Button>
      {dirtyKeys.includes(field) && (
        <span className="text-xs text-muted-foreground">
          Save first — the test uses the saved URL.
        </span>
      )}
    </div>
  );

  return (
    <div>
      <PageTitle
        icon={Shield}
        title="Server settings"
        description="Server-wide options. Changes apply on Save and persist across restarts."
        // Under the 4rem app header: Save and "Unsaved changes" stay in reach.
        className="sticky top-16 z-20 mb-3 border-b bg-background py-3"
        actions={
          settings && (
            <>
              {isDirty && (
                <span className="text-xs text-muted-foreground mr-1">
                  Unsaved changes
                </span>
              )}
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setConfirmDiscard(true)}
                disabled={!isDirty || saving}
              >
                Discard
              </Button>
              <Button size="sm" onClick={save} disabled={!isDirty || saving}>
                {saving && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}
                Save changes
              </Button>
            </>
          )
        }
      />

      <AlertDialog open={confirmDiscard} onOpenChange={setConfirmDiscard}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Discard unsaved changes?</AlertDialogTitle>
            <AlertDialogDescription>
              Your edits go back to the last saved settings. This can't be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={discard} data-testid="settings-discard-confirm">
              Discard
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={leave !== null} onOpenChange={(o) => !o && setLeave(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Leave without saving?</AlertDialogTitle>
            <AlertDialogDescription>Your changes to the server settings haven't been saved and will be lost.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Stay</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const go = leave;
                setLeave(null);
                if (go) bypassNavGuard(go);
              }}
              data-testid="settings-leave-confirm"
            >
              Leave
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {saveError && (
        <div
          role="alert"
          className="mb-4 rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          <div className="font-medium">Couldn't save settings</div>
          <div className="mt-0.5 text-destructive/90">{saveError}</div>
        </div>
      )}

      {!draft ? (
        <div className="flex items-center gap-2 text-sm text-muted-foreground py-10">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading settings…
        </div>
      ) : (
        <Tabs value={currentTab} onValueChange={setActiveTab}>
          {/* Wraps: the tabs are wider than the page beside the sidebar. */}
          <TabsList className="h-auto flex-wrap justify-start">
            {visibleTabs.map((t) => (
              <TabsTrigger key={t.id} value={t.id} className="gap-1.5">
                {t.label}
                {dirtyInTab(t.keys) && (
                  <span
                    className="h-1.5 w-1.5 rounded-full bg-primary"
                    aria-label="unsaved changes"
                  />
                )}
              </TabsTrigger>
            ))}
          </TabsList>

          {/* Basic */}
          <TabsContent value="basic" className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Community</CardTitle>
                <CardDescription>
                  How this server names and presents itself.
                </CardDescription>
              </CardHeader>
              <CardContent className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label htmlFor="community-name">Community name</Label>
                  <TextField
                    id="community-name"
                    error={fieldErrors.community_name}
                    value={draft.community_name ?? ""}
                    placeholder="Acme Community"
                    onChange={(v) => set({ community_name: v })}
                  />
                  <p className="text-xs text-muted-foreground">
                    The name of this community. Leave empty if unsure.
                  </p>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="public-base-url">Public base URL</Label>
                  <TextField
                    id="public-base-url"
                    error={fieldErrors.public_base_url}
                    value={draft.public_base_url ?? ""}
                    placeholder="https://nest.yourcompany.com"
                    onChange={(v) => set({ public_base_url: v })}
                  />
                  <p className="text-xs text-muted-foreground">
                    This server's public https address, used for share links,
                    SSO redirects and Slack. Slack can't reach localhost or a
                    private network address.
                  </p>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="logo-url">Logo</Label>
                  <TextField
                    id="logo-url"
                    value={draft.logo_url ?? ""}
                    placeholder="https://example.com/logo.svg"
                    onChange={(v) => set({ logo_url: v })}
                  />
                  <p className="text-xs text-muted-foreground">
                    URL of the logo shown in the header. Leave empty for the
                    default.
                  </p>
                </div>
              </CardContent>
            </Card>

            <Card>
              {/* The heading sits in the field's first column, so the preview starts level with it (po-1586). */}
              <CardContent className="pt-6">
                <NavColorField
                  heading={
                    <div className="space-y-1.5">
                      <CardTitle className="text-base">Navigation color</CardTitle>
                      <CardDescription>
                        The color of the left navigation, for everyone on this server.
                      </CardDescription>
                    </div>
                  }
                  value={draft.nav_color ?? ""}
                  error={fieldErrors.nav_color}
                  logoUrl={draft.logo_url || hootieIcon}
                  onChange={(v) => set({ nav_color: v })}
                />
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Shield className="h-4 w-4 text-muted-foreground" />
                  Manual sign-in
                </CardTitle>
                <CardDescription>
                  Email &amp; password sign-in. Independent of PromptOwl — you
                  can't turn this fully off while PromptOwl sign-in is also off.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {MANUAL_OPTIONS.map((opt) => {
                    const active = draft.manual_sign_in === opt.value;
                    // Can't pick "Off" while PromptOwl is also off (lockout —
                    // the server rejects it); disable that one option.
                    const locked =
                      opt.value === "disabled" &&
                      draft.promptowl_sign_in_gate === "disabled";
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        disabled={locked}
                        onClick={() =>
                          !active &&
                          !locked &&
                          set({ manual_sign_in: opt.value })
                        }
                        className={`text-left rounded-lg border p-3 transition-colors ${
                          active
                            ? "border-primary bg-primary/5 ring-1 ring-primary"
                            : locked
                              ? "opacity-50 cursor-not-allowed"
                              : "hover:bg-muted/50"
                        }`}
                        aria-pressed={active}
                      >
                        <div className="text-sm font-medium">{opt.label}</div>
                        <div className="text-xs text-muted-foreground mt-0.5">
                          {opt.hint}
                        </div>
                      </button>
                    );
                  })}
                </div>
                {draft.manual_sign_in === "open" && draft.oidc_ready && (
                  <p className="mt-3 rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                    Single sign-on is on, but anyone can still create a
                    password account here that your identity provider never
                    sees and can't disable. Everyone in your directory already
                    gets in through SSO — choose Invite only.
                  </p>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Shield className="h-4 w-4 text-muted-foreground" />
                  PromptOwl sign-in
                </CardTitle>
                <CardDescription>
                  Who can sign in to this server using their PromptOwl account.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {GATE_OPTIONS.map((opt) => {
                    const active = draft.promptowl_sign_in_gate === opt.value;
                    // Can't pick "Off" while manual sign-in is also off (lockout —
                    // the server rejects it); disable that one option.
                    const locked =
                      opt.value === "disabled" &&
                      draft.manual_sign_in === "disabled";
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        disabled={locked}
                        onClick={() =>
                          !active &&
                          !locked &&
                          set({ promptowl_sign_in_gate: opt.value })
                        }
                        className={`text-left rounded-lg border p-3 transition-colors ${
                          active
                            ? "border-primary bg-primary/5 ring-1 ring-primary"
                            : locked
                              ? "opacity-50 cursor-not-allowed"
                              : "hover:bg-muted/50"
                        }`}
                        aria-pressed={active}
                      >
                        <div className="text-sm font-medium">{opt.label}</div>
                        <div className="text-xs text-muted-foreground mt-0.5">
                          {opt.hint}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Product analytics</CardTitle>
                <CardDescription>
                  Usage events go to PromptOwl's PostHog project unless you put
                  in your own key; clearing it goes back to PromptOwl's. Sent
                  only while usage telemetry (Features tab) is on.
                </CardDescription>
              </CardHeader>
              <CardContent className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <TextField
                  error={fieldErrors.posthog_key}
                  value={draft.posthog_key ?? ""}
                  placeholder="Project API key — phc_..."
                  onChange={(v) => set({ posthog_key: v })}
                />
                <TextField
                  error={fieldErrors.posthog_host}
                  value={draft.posthog_host ?? ""}
                  placeholder="Host — https://us.i.posthog.com"
                  onChange={(v) => set({ posthog_host: v })}
                />
              </CardContent>
            </Card>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Max upload size</CardTitle>
                  <CardDescription>
                    Largest request/file accepted, in megabytes. Raise this if big
                    HTML artifacts (decks, dashboards) get rejected.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <MbField
                    bytes={draft.max_body_bytes}
                    onChange={(bytes) => set({ max_body_bytes: bytes })}
                  />
                </CardContent>
              </Card>

              {/* Activity-trace retention (api_events rolling window) */}
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">
                    Activity trace retention
                  </CardTitle>
                  <CardDescription>
                    How many days of activity-trace rows (API requests and MCP
                    tool calls) to keep. Older rows are pruned opportunistically.
                    Set 0 to keep activity forever.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="flex items-center gap-2">
                    <NumField
                      value={draft.trace_retention_days}
                      min={0}
                      max={3650}
                      onChange={(n) => set({ trace_retention_days: n })}
                    />
                    <span className="text-sm text-muted-foreground shrink-0">
                      days
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground mt-1">
                    0–3650 — 0 disables pruning entirely.
                  </p>
                </CardContent>
              </Card>

              {/* Folder-import I/O bound (engine limits.ioConcurrency) */}
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Import concurrency</CardTitle>
                  <CardDescription>
                    How many files a folder import reads and writes at once.
                    On network storage (Cloud Storage) a higher value makes
                    large imports faster; each file in flight uses memory.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <NumField
                    value={draft.import_io_concurrency}
                    min={1}
                    max={256}
                    onChange={(n) => set({ import_io_concurrency: n })}
                  />
                  <p className="text-xs text-muted-foreground mt-1">
                    1–256 — default 32.
                  </p>
                </CardContent>
              </Card>

              {/* Superadmin message log (outbound_messages) */}
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Message log</CardTitle>
                  <CardDescription>
                    Every email, Slack and Teams post, webhook, inbox
                    notification and agent comment this server sends is logged
                    for superadmins (Workspace settings → Message log). Passwords, sign-in
                    links, keys and webhook URLs are redacted before storage.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div>
                    <div className="flex items-center gap-2">
                      <NumField
                        value={draft.message_log_retention_days}
                        min={0}
                        max={3650}
                        onChange={(n) => set({ message_log_retention_days: n })}
                      />
                      <span className="text-sm text-muted-foreground shrink-0">
                        days
                      </span>
                    </div>
                    <p className="text-xs text-muted-foreground mt-1">
                      How long to keep messages. 0 keeps them forever. Who
                      viewed the log is kept for a year regardless.
                    </p>
                  </div>
                  <div className="flex items-start justify-between gap-4 pt-4 border-t">
                    <div className="pr-4">
                      <div className="text-sm font-medium">Store message bodies</div>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        Off keeps only who, when, where and whether it was
                        delivered — no second copy of what people wrote.
                      </p>
                    </div>
                    <Switch
                      checked={draft.message_log_store_bodies}
                      onCheckedChange={(v) => set({ message_log_store_bodies: v })}
                    />
                  </div>
                </CardContent>
              </Card>

              {/* Agent-run retention (runs + run_steps) */}
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Agent run retention</CardTitle>
                  <CardDescription>
                    How many days of finished agent runs, and their step-by-step
                    traces, to keep. Proposals and comments an agent made stay;
                    only their link to the trace stops resolving. Pruned hourly.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <div className="flex items-center gap-2">
                    <NumField
                      value={draft.run_retention_days}
                      min={0}
                      max={3650}
                      onChange={(n) => set({ run_retention_days: n })}
                    />
                    <span className="text-sm text-muted-foreground shrink-0">
                      days
                    </span>
                  </div>
                  <p className="text-xs text-muted-foreground mt-1">
                    0–3650 — 0 (the default) keeps every run.
                  </p>
                </CardContent>
              </Card>
            </div>
          </TabsContent>

          {/* Features */}
          <TabsContent value="features" className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
            {/* Workflow plane ("turing" track) */}
            <Card>
              <CardHeader>
                <CardTitle className="text-base">
                  Workflow plane <BetaBadge className="ml-1 align-middle" />
                </CardTitle>
                <CardDescription>
                  Typed edges, an edge-type registry, and governed runs — the
                  automation layer. Optional; off by default. Turning it on adds
                  API surface and UI views but changes nothing until someone
                  creates an edge.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="flex items-center justify-between">
                  <span className="text-sm">
                    {draft.workflow_plane_enabled ? "On" : "Off"}
                  </span>
                  <Switch
                    checked={draft.workflow_plane_enabled}
                    onCheckedChange={(v) =>
                      set({
                        workflow_plane_enabled: v,
                        // Turning the plane off makes sub-agent runs inert; keep
                        // the two consistent so the server never sees the
                        // dependent-flag-without-parent state.
                        ...(v ? {} : { subagent_runs_enabled: false, metacognition_enabled: false, surfaces_enabled: false }),
                      })
                    }
                  />
                </div>
              </CardContent>
            </Card>

            {/* Metacognition agents — server-run, so they need the plane */}
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Metacognition agents</CardTitle>
                <CardDescription>
                  Agent documents this server runs itself, as a named persona,
                  on the nest's model key. They read the folders they are given
                  and only ever file proposals for review — they never publish.
                  Runs use PromptOwl credits, or your own key. Requires the
                  workflow plane.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="flex items-center justify-between">
                  <span className="text-sm">
                    {draft.metacognition_enabled ? "On" : "Off"}
                    {!draft.workflow_plane_enabled && (
                      <span className="text-muted-foreground">
                        {" "}
                        · enable the workflow plane first
                      </span>
                    )}
                  </span>
                  <Switch
                    checked={draft.metacognition_enabled}
                    disabled={!draft.workflow_plane_enabled}
                    onCheckedChange={(v) => set({ metacognition_enabled: v, ...(v ? {} : { surfaces_enabled: false }) })}
                  />
                </div>
              </CardContent>
            </Card>

            {/* Surfaces — Slack → nest; reuses the plane and metacognition */}
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Surfaces</CardTitle>
                <CardDescription>
                  Nest listens in connected Slack channels and drafts what's
                  worth keeping into the nest for a person to approve. Requires
                  the workflow plane and metacognition agents. Its settings open
                  in the Surfaces tab.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="flex items-center justify-between">
                  <span className="text-sm">
                    {draft.surfaces_enabled ? "On" : "Off"}
                    {!(draft.workflow_plane_enabled && draft.metacognition_enabled) && (
                      <span className="text-muted-foreground"> · enable the workflow plane and metacognition first</span>
                    )}
                  </span>
                  <Switch
                    checked={!!draft.surfaces_enabled}
                    disabled={!(draft.workflow_plane_enabled && draft.metacognition_enabled)}
                    onCheckedChange={(v) => set({ surfaces_enabled: v })}
                    aria-label="Surfaces"
                  />
                </div>
              </CardContent>
            </Card>

            {/* First-run onboarding (PO-1185) */}
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Getting started screen</CardTitle>
                <CardDescription>
                  A welcome screen for a person who signs in, owns no nest and
                  was invited to none: create their nest in one click, connect
                  their agents, then fill it. They can skip it and open it
                  again from Home. Someone invited to a nest lands on it.
                  On by default.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="flex items-center justify-between">
                  <span className="text-sm">{draft.onboarding_enabled !== false ? "On" : "Off"}</span>
                  <Switch
                    checked={draft.onboarding_enabled !== false}
                    onCheckedChange={(v) => set({ onboarding_enabled: v })}
                    aria-label="Getting started screen"
                  />
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Distill a site or repo</CardTitle>
                <CardDescription>
                  Lets a person give a public https address (a site or a public
                  GitHub repo) and have this server write a first set of
                  documents into their nest. It uses Hootie's model key and is
                  limited to a few runs an hour per person. Off, or with no
                  model key, people get a prompt to give their own agent
                  instead. On by default.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="flex items-center justify-between">
                  <span className="text-sm">{draft.distill_enabled !== false ? "On" : "Off"}</span>
                  <Switch
                    checked={draft.distill_enabled !== false}
                    onCheckedChange={(v) => set({ distill_enabled: v })}
                    aria-label="Distill a site or repo"
                  />
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">GitHub App for Distill</CardTitle>
                <CardDescription>
                  Lets a person connect a GitHub account on the Distill page and
                  distill a private repository. It is on when all five values
                  are set. Without it, public repositories work as before.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <p className="text-sm">{settings?.github_app_ready ? "On" : "Off: not all values are set."}</p>
                <GithubAppGuide baseUrl={draft.public_base_url} />
                <div className="space-y-1.5">
                  <Label htmlFor="github-app-id">App ID</Label>
                  <TextField id="github-app-id" error={fieldErrors.github_app_id} value={draft.github_app_id ?? ""} onChange={(v) => set({ github_app_id: v })} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="github-app-slug">Slug</Label>
                  <TextField id="github-app-slug" error={fieldErrors.github_app_slug} value={draft.github_app_slug ?? ""} placeholder="The last part of github.com/apps/<slug>" onChange={(v) => set({ github_app_slug: v })} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="github-app-client-id">Client ID</Label>
                  <TextField id="github-app-client-id" error={fieldErrors.github_app_client_id} value={draft.github_app_client_id ?? ""} onChange={(v) => set({ github_app_client_id: v })} />
                </div>
                <SecretField
                  id="github-app-client-secret"
                  label="Client secret"
                  isSet={!!settings?.github_app_client_secret_set}
                  value={draft.github_app_client_secret}
                  onChange={(v) => set({ github_app_client_secret: v })}
                  error={fieldErrors.github_app_client_secret}
                />
                <SecretField
                  id="github-app-private-key"
                  label="Private key"
                  multiline
                  isSet={!!settings?.github_app_private_key_set}
                  value={draft.github_app_private_key}
                  onChange={(v) => set({ github_app_private_key: v })}
                  placeholder="-----BEGIN RSA PRIVATE KEY-----"
                  error={fieldErrors.github_app_private_key}
                />
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Google Drive for Distill</CardTitle>
                <CardDescription>
                  Lets a person connect Google Drive on the Distill page and
                  distill a Drive folder or file, also on a schedule. It is on
                  when both values are set.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <p className="text-sm">{settings?.google_drive_ready ? "On" : "Off: not all values are set."}</p>
                <GoogleDriveGuide baseUrl={draft.public_base_url} />
                <div className="space-y-1.5">
                  <Label htmlFor="google-drive-client-id">Client ID</Label>
                  <TextField
                    id="google-drive-client-id"
                    error={fieldErrors.google_drive_client_id}
                    value={draft.google_drive_client_id ?? ""}
                    placeholder="1234-abc.apps.googleusercontent.com"
                    onChange={(v) => set({ google_drive_client_id: v })}
                  />
                </div>
                <SecretField
                  id="google-drive-client-secret"
                  label="Client secret"
                  isSet={!!settings?.google_drive_client_secret_set}
                  value={draft.google_drive_client_secret}
                  onChange={(v) => set({ google_drive_client_secret: v })}
                  error={fieldErrors.google_drive_client_secret}
                />
              </CardContent>
            </Card>

            {/* Experimental: cross-nest document stream — its own switch */}
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Document stream (experimental)</CardTitle>
                <CardDescription>
                  A Stream page (and a Stream tab on each nest) showing every
                  document version across the nests a person can read, newest
                  first, filterable by nest, topic, type and author, with the
                  document's comments inline. Off by default. Experimental: it
                  may change or disappear in a later release.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="flex items-center justify-between">
                  <span className="text-sm">
                    {draft.experimental_doc_stream_enabled ? "On" : "Off"}
                  </span>
                  <Switch
                    checked={draft.experimental_doc_stream_enabled}
                    onCheckedChange={(v) => set({ experimental_doc_stream_enabled: v })}
                    aria-label="Document stream (experimental)"
                  />
                </div>
              </CardContent>
            </Card>

            {/* Team chat (PO-1197, PO-1200) — the server switch; a nest's
                owner can also turn it off for that nest in its settings. */}
            <Card data-testid="settings-team-chat">
              <CardHeader>
                <CardTitle className="text-base">Team chat</CardTitle>
                <CardDescription>
                  Channels, direct and group messages, threads, reactions,
                  presence and live updates inside each nest, for the people
                  added to it and their agents. Agents take part over MCP and
                  show as "agent, on behalf of person". A launcher on every nest
                  page opens it beside the page. Off by default; off hides it
                  everywhere, and each nest's owner can turn it off for that
                  nest alone.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="flex items-center justify-between">
                  <span className="text-sm">
                    {draft.team_chat_enabled ? "On" : "Off"}
                  </span>
                  <Switch
                    checked={draft.team_chat_enabled}
                    onCheckedChange={(v) => set({ team_chat_enabled: v })}
                    aria-label="Team chat"
                    data-testid="settings-team-chat-switch"
                  />
                </div>
                {/* Cold start story 2 (PO-1550): decision D3, PROPOSED. */}
                <div className="mt-4 flex items-start justify-between gap-4">
                  <div>
                    <Label htmlFor="channel-agent-default-on">Nest agent on in new channels</Label>
                    <p className="text-xs text-muted-foreground">
                      A new public channel starts with the nest's agent listening. It reads only what is said after it is on,
                      runs only when someone asks it to remember, and saves nothing without a person. Never in private
                      channels or direct messages. Any member can turn it off in a channel.
                    </p>
                  </div>
                  <Switch
                    id="channel-agent-default-on"
                    checked={!!draft.channel_agent_default_on}
                    onCheckedChange={(v) => set({ channel_agent_default_on: v })}
                    aria-label="Nest agent on in new channels"
                    data-testid="settings-channel-agent-default-switch"
                  />
                </div>
                <div className="space-y-1.5 mt-4">
                  <Label htmlFor="agent-internal-hosts">Internal agent runner hosts</Label>
                  <TextField
                    id="agent-internal-hosts"
                    error={fieldErrors.agent_webhook_internal_hosts}
                    value={draft.agent_webhook_internal_hosts ?? ""}
                    placeholder="runner"
                    onChange={(v) => set({ agent_webhook_internal_hosts: v })}
                  />
                  <p className="text-xs text-muted-foreground">
                    Host names on this server's own network that an agent webhook may target, comma separated
                    (e.g. <code>runner</code> for <code>http://runner:8787/wake</code>). Every other private
                    address stays blocked. Leave empty to allow public https targets only.
                  </p>
                </div>
              </CardContent>
            </Card>

            {/* Experimental: document pins (CU-wdqcq02crw) — its own switch */}
            <Card>
              <CardHeader>
                <CardTitle className="text-base">
                  Document pins (experimental)
                </CardTitle>
                <CardDescription>
                  Pin documents to the front of a nest. Stewards pin for
                  everyone, in the order they choose; anyone who can read a
                  document can pin it for themselves. Pins show as a strip
                  above the nest's document list. Experimental — this may
                  change or disappear.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="flex items-center justify-between">
                  <span className="text-sm">
                    {draft.experimental_doc_pins ? "On" : "Off"}
                  </span>
                  <Switch
                    checked={!!draft.experimental_doc_pins}
                    onCheckedChange={(v) => set({ experimental_doc_pins: v })}
                    data-testid="settings-experimental-doc-pins"
                  />
                </div>
              </CardContent>
            </Card>

            {/* Import teams from PromptOwl */}
            <Card>
              <CardHeader>
                <CardTitle className="text-base">
                  Import teams from PromptOwl
                </CardTitle>
                <CardDescription>
                  Lets users who signed in with PromptOwl pull their PromptOwl
                  teams in as local teams. Off by default. When off, the
                  PromptOwl Teams panel is hidden and the import API is
                  unavailable.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="flex items-center justify-between">
                  <span className="text-sm">
                    {draft.promptowl_teams_enabled ? "On" : "Off"}
                  </span>
                  <Switch
                    checked={draft.promptowl_teams_enabled}
                    onCheckedChange={(v) => set({ promptowl_teams_enabled: v })}
                  />
                </div>
              </CardContent>
            </Card>

            {/* Sub-agent runs (recursion) — gated separately from the plane */}
            <Card>
              <CardHeader>
                <CardTitle className="text-base">
                  Sub-agent runs (recursion)
                </CardTitle>
                <CardDescription>
                  Lets a run spawn nested sub-agent runs (a call tree). Bounded
                  by depth, fan-out and re-entrancy caps so the tree stays
                  finite. This opens a recursion surface — enable it only after
                  reviewing the caps for your deployment. Requires the workflow
                  plane.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="flex items-center justify-between">
                  <span className="text-sm">
                    {draft.subagent_runs_enabled ? "On" : "Off"}
                    {!draft.workflow_plane_enabled && (
                      <span className="text-muted-foreground">
                        {" "}
                        · enable the workflow plane first
                      </span>
                    )}
                  </span>
                  <Switch
                    checked={draft.subagent_runs_enabled}
                    disabled={!draft.workflow_plane_enabled}
                    onCheckedChange={(v) => set({ subagent_runs_enabled: v })}
                  />
                </div>

                {/* Recursion caps — the numbers the Runs picker validates
                    against. Editable here so an admin doesn't need env access;
                    same [min,max] the server clamps to. */}
                {draft.subagent_runs_enabled && (
                  <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <div className="text-sm font-medium mb-1">Max depth</div>
                      <NumField
                        value={draft.subagent_max_depth}
                        min={1}
                        max={32}
                        onChange={(n) => set({ subagent_max_depth: n })}
                      />
                      <p className="text-xs text-muted-foreground mt-1">
                        1–32 — how deep the sub-agent call tree may nest.
                      </p>
                    </div>
                    <div>
                      <div className="text-sm font-medium mb-1">
                        Max sub-agents per run
                      </div>
                      <NumField
                        value={draft.subagent_max_children}
                        min={1}
                        max={128}
                        onChange={(n) => set({ subagent_max_children: n })}
                      />
                      <p className="text-xs text-muted-foreground mt-1">
                        1–128 — fan-out a single run may spawn.
                      </p>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Content types — per-type creation toggles (default on).
                Soft-disable: turning one off refuses NEW nodes of the type;
                existing nodes still read/render/version. */}
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Content types</CardTitle>
                <CardDescription>
                  Which node types can be created on this server. Turning one
                  off hides it from the editor and refuses new creations —
                  existing nodes of that type stay readable and versioned.
                  Runnable types (agent, skill, tool) are governed by the
                  workflow plane.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-sm">
                    Artifacts (hosted HTML) —{" "}
                    {draft.type_artifact_enabled ? "On" : "Off"}
                  </span>
                  <Switch
                    checked={draft.type_artifact_enabled}
                    onCheckedChange={(v) => set({ type_artifact_enabled: v })}
                  />
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-sm">
                    Tables (CSV fact stores) —{" "}
                    {draft.type_table_enabled ? "On" : "Off"}
                  </span>
                  <Switch
                    checked={draft.type_table_enabled}
                    onCheckedChange={(v) => set({ type_table_enabled: v })}
                  />
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Usage telemetry</CardTitle>
                <CardDescription>
                  Send anonymous usage counts and product analytics to
                  PromptOwl. Off by default on a self-hosted server, so all
                  usage data stays on it.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="flex items-center justify-between">
                  <span className="text-sm">
                    {draft.telemetry_enabled ? "On" : "Off"}
                  </span>
                  <Switch
                    checked={draft.telemetry_enabled}
                    onCheckedChange={(v) => set({ telemetry_enabled: v })}
                  />
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <KeyRound className="h-4 w-4 text-muted-foreground" />
                  Single sign-on (OIDC)
                </CardTitle>
                <CardDescription>
                  Let teammates sign in with your identity provider. Google
                  works on every plan; Microsoft Entra ID, Okta and other
                  OpenID Connect issuers need an Enterprise licence. Turn it
                  on, then configure it on the Single sign-on tab.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex items-center justify-between">
                  <span className="text-sm">
                    {draft.oidc_enabled ? "On" : "Off"}
                  </span>
                  <Switch
                    checked={draft.oidc_enabled}
                    onCheckedChange={(v) => set({ oidc_enabled: v })}
                  />
                </div>
              </CardContent>
            </Card>

            {/* Agent OAuth — the authorization server MCP clients sign into.
                Default off; refuses to turn on without a public base URL,
                because the metadata must name this server's exact address. */}
            <Card>
              <CardHeader>
                <CardTitle>Agent OAuth — sign-in for MCP clients</CardTitle>
                <CardDescription>
                  Let Claude, ChatGPT, Grok or Cursor sign a person in to this
                  server and receive a token scoped to <em>them</em>, instead
                  of being handed a shared API key. This is what makes each
                  person see their own nests: a key pasted by several people
                  makes all of them the same user here, so they all see
                  whatever its owner can see.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-sm">
                    {draft.mcp_oauth_enabled ? "On" : "Off"}
                  </span>
                  <Switch
                    checked={draft.mcp_oauth_enabled}
                    onCheckedChange={(v) => set({ mcp_oauth_enabled: v })}
                  />
                </div>

                {!draft.public_base_url?.trim() && (
                  <div
                    role="alert"
                    className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                  >
                    Blocked: set the public base URL on the Basic tab first.
                    The discovery documents have to name this server's exact
                    address, and a guessed one fails the client's check with no
                    useful error.
                  </div>
                )}

                <p className="text-xs text-muted-foreground">
                  While this is on, an MCP client that arrives without a
                  credential is answered with a sign-in challenge rather than a
                  flat refusal. Existing API keys keep working exactly as
                  before.
                </p>

                <div className="space-y-1 pt-2">
                  <Label htmlFor="openai-apps-challenge">OpenAI domain token</Label>
                  <TextField
                    id="openai-apps-challenge"
                    error={fieldErrors.openai_apps_challenge ?? openaiTokenError}
                    value={draft.openai_apps_challenge ?? ""}
                    placeholder="Paste the token from OpenAI's app setup"
                    onChange={(v) => set({ openai_apps_challenge: v })}
                  />
                  <p className="text-xs text-muted-foreground">
                    To publish this server as a ChatGPT app, OpenAI checks that
                    you own the domain by reading this token at{" "}
                    <code>/.well-known/openai-apps-challenge</code>. It is
                    public by design. Leave empty to turn the check off.
                  </p>
                </div>
              </CardContent>
            </Card>

            {/* Agent SSO — token exchange. Security-critical, OFF by default. */}
            <Card>
              <CardHeader>
                <CardTitle>Agent SSO — token exchange</CardTitle>
                <CardDescription>
                  Let an external agent, acting for a user your IdP already
                  authenticated (Microsoft Entra / Google), exchange that IdP's
                  ID token for a short-lived MCP bearer — no second login.
                  Configure it on the Single sign-on tab.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex items-center justify-between">
                  <span className="text-sm">
                    {draft.sso_token_exchange_enabled ? "On" : "Off"}
                  </span>
                  <Switch
                    checked={draft.sso_token_exchange_enabled}
                    onCheckedChange={(v) =>
                      set({ sso_token_exchange_enabled: v })
                    }
                  />
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Plus className="h-4 w-4 text-muted-foreground" />
                  Nest creation
                </CardTitle>
                <CardDescription>
                  Who can create and import nests on this server.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="flex items-center justify-between">
                  <div className="pr-4">
                    <div className="text-sm font-medium">
                      Let everyone create nests
                    </div>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Off, only server admins can create or import nests, and
                      everyone else works in the nests shared with them. On,
                      any signed-in user can create their own.
                    </p>
                  </div>
                  <Switch
                    checked={draft.nest_creation === "everyone"}
                    onCheckedChange={(v) =>
                      set({ nest_creation: v ? "everyone" : "admins" })
                    }
                  />
                </div>
              </CardContent>
            </Card>

            {/* Who may widen a nest past its roster. Owners (default) is
                today's behaviour; server admins only stops an owner publishing
                by accident. The server enforces it on REST and MCP; the
                visibility pickers disable the tier and say why. */}
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Globe2 className="h-4 w-4 text-muted-foreground" />
                  Nest visibility
                </CardTitle>
                <CardDescription>
                  Who can open a nest beyond the people added to it. Making a
                  nest private is always allowed, and nests that are already
                  public or organization-wide stay as they are. This covers
                  whole nests only: single-document public links are separate.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {([
                  ["nest_public_visibility", "Who can make nests public", "Public nests are readable by anyone on the internet with the URL."],
                  ["nest_org_visibility", "Who can make nests organization-wide", draft.shared_deployment
                    ? "Organization nests are readable by every account on this server — other organizations included."
                    : "Organization nests are readable by everyone signed in to this server."],
                ] as const).map(([field, label, hint], i) => (
                  <div
                    key={field}
                    className={`flex items-start justify-between gap-4 ${i > 0 ? "pt-4 border-t" : ""}`}
                  >
                    <div className="pr-4">
                      <div className="text-sm font-medium">{label}</div>
                      <p className="text-xs text-muted-foreground mt-0.5">{hint}</p>
                    </div>
                    <Select
                      value={draft[field] ?? "owners"}
                      onValueChange={(v) => set({ [field]: v as "owners" | "admins" })}
                    >
                      <SelectTrigger className="h-8 w-[190px]" aria-label={label} data-testid={`settings-${field}`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="owners">Nest owners</SelectItem>
                        <SelectItem value="admins">Server admins only</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                ))}
              </CardContent>
            </Card>

            {/* Who the add-a-person pickers may offer. Default OFF, and the
                copy says why in the admin's own terms: on a server shared by
                unrelated customers this hands one customer's staff another
                customer's addresses. */}
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <Users className="h-4 w-4 text-muted-foreground" />
                  People directory
                </CardTitle>
                <CardDescription>
                  What the "add a person" fields suggest when inviting someone
                  to a nest, a team, or a stewardship role.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="flex items-start justify-between gap-4 pb-4">
                  <div className="pr-4">
                    <div className="text-sm font-medium">
                      Suggest everyone on this server
                    </div>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      When enabled, the pickers suggest every registered
                      account on this server.
                    </p>
                    <ul className="text-xs text-muted-foreground mt-1.5 space-y-0.5">
                      <li><b className="text-foreground/80">Off:</b> only people the inviter already shares a nest or team with.</li>
                      <li><b className="text-foreground/80">On:</b> every registered account — right when this server is one organisation, wrong when it hosts several, because it shows users each other's email addresses.</li>
                      <li><b className="text-foreground/80">In either state:</b> anyone can still be invited by typing their email address.</li>
                    </ul>
                  </div>
                  <Switch
                    checked={draft.people_suggest_all_users}
                    onCheckedChange={(v) => set({ people_suggest_all_users: v })}
                  />
                </div>
                <div className="flex items-start justify-between gap-4 pt-4 border-t">
                  <div className="pr-4">
                    <div className="text-sm font-medium">
                      This server hosts several organizations
                    </div>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      A nest's Organization tier is readable by every account
                      on this server.
                    </p>
                    <ul className="text-xs text-muted-foreground mt-1.5 space-y-0.5">
                      <li><b className="text-foreground/80">Off:</b> the server is one company and the Organization tier applies in one click.</li>
                      <li><b className="text-foreground/80">On:</b> for the PromptOwl-hosted service, or any install shared by unrelated customers — opening a nest to Organization asks for the same acknowledgement as Public. Enforced by the server, not only the UI, and the visibility picker explains who the tier really reaches.</li>
                    </ul>
                  </div>
                  <Switch
                    checked={draft.shared_deployment}
                    onCheckedChange={(v) => set({ shared_deployment: v })}
                    data-testid="settings-shared-deployment"
                  />
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          {/* Single sign-on — config for the two SSO switches on Features.
              The tab only shows while one of them is on. */}
          <TabsContent value="sso" className="space-y-4">
            {draft.oidc_enabled && (() => {
              // One OIDC config, two cards: Google (every plan) and enterprise
              // IdPs (licence feature sso). The issuer decides which card is on.
              const issuer = draft.oidc_issuer?.trim() ?? "";
              const provider: "google" | "enterprise" | null =
                issuer === GOOGLE_ISSUER ? "google" : issuer !== "" ? "enterprise" : oidcPick;
              const locked = settings?.sso_available === false;
              const savedIssuer = settings?.oidc_issuer ?? "";
              const grandfathered = locked && savedIssuer !== "" && savedIssuer !== GOOGLE_ISSUER;
              const pick = (p: "google" | "enterprise" | null) => {
                setOidcPick(p);
                set({ oidc_issuer: p === "google" ? GOOGLE_ISSUER : "" });
              };
              const setEnterpriseIssuer = (v: string) => {
                setOidcPick("enterprise");
                set({ oidc_issuer: v });
              };
              // "On with a dead flow" is legal server state — the login button
              // just hides. Mirrors isOidcReady against the draft.
              const secretPresent =
                draft.oidc_client_secret === null
                  ? false
                  : typeof draft.oidc_client_secret === "string" &&
                      draft.oidc_client_secret.trim() !== ""
                    ? true
                    : !!settings?.oidc_client_secret_set;
              const ready = !!issuer && !!draft.oidc_client_id?.trim() && secretPresent;
              const tenant =
                /^https:\/\/login\.microsoftonline\.com\/([^/]+)\/v2\.0$/.exec(issuer)?.[1] ?? "";
              const looksLikeGuid =
                /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tenant);
              const credentials = (
                <>
                  <div>
                    <div className="text-sm font-medium mb-1">Client ID</div>
                    <TextField
                      value={draft.oidc_client_id ?? ""}
                      placeholder="Application (client) ID from your IdP app registration"
                      onChange={(v) => set({ oidc_client_id: v })}
                    />
                  </div>

                  {/* Client secret — write-only, same pattern as the Anthropic
                      key: the server only reports presence, never the value. */}
                  <div>
                    <div className="text-sm font-medium mb-1">Client secret</div>
                    <div className="text-xs text-muted-foreground mb-2">
                      {draft.oidc_client_secret === null
                        ? "Will be cleared when you save."
                        : settings?.oidc_client_secret_set
                          ? "A client secret is set. Paste a new one to replace it."
                          : "Not set."}
                    </div>
                    <TextField
                      error={fieldErrors.oidc_client_secret}
                      type="password"
                      value={
                        typeof draft.oidc_client_secret === "string"
                          ? draft.oidc_client_secret
                          : ""
                      }
                      placeholder="Paste to set or replace"
                      onChange={(v) => set({ oidc_client_secret: v })}
                    />
                    {settings?.oidc_client_secret_set &&
                      draft.oidc_client_secret !== null && (
                        <button
                          type="button"
                          className="mt-2 text-xs text-destructive hover:underline"
                          onClick={() => set({ oidc_client_secret: null })}
                        >
                          Clear secret
                        </button>
                      )}
                    {draft.oidc_client_secret === null && (
                      <button
                        type="button"
                        className="mt-2 text-xs text-muted-foreground hover:underline"
                        onClick={() => set({ oidc_client_secret: undefined })}
                      >
                        Keep current secret
                      </button>
                    )}
                  </div>

                  {/* Redirect URI — read-only; the admin pastes this into the
                      IdP's app registration. Derived from the public base URL
                      when set, else this browser's origin. */}
                  <div>
                    <div className="text-sm font-medium mb-1">Redirect URI</div>
                    {(() => {
                      const base = (
                        draft.public_base_url || window.location.origin
                      ).replace(/\/$/, "");
                      const redirectUri = `${base}/auth/oidc/callback`;
                      return (
                        <div className="flex items-center gap-2">
                          <code className="flex-1 bg-muted/40 border rounded px-2 py-1.5 text-xs font-mono break-all">
                            {redirectUri}
                          </code>
                          <CopyButton text={redirectUri} label="Copy" />
                        </div>
                      );
                    })()}
                    <p className="text-xs text-muted-foreground mt-1">
                      Register this exact URI in your IdP's app registration
                      (Entra: Authentication → Web redirect URIs; Google:
                      Authorized redirect URIs).
                    </p>
                  </div>
                </>
              );
              return (
                <>
                  {!ready && (
                    <div
                      role="alert"
                      className="rounded-md border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400"
                    >
                      Enabled but not configured — the SSO sign-in button stays
                      hidden until a provider is picked and its client ID and
                      client secret are set.
                    </div>
                  )}

                  <Card data-testid="settings-sso-google">
                    <CardHeader>
                      <CardTitle className="flex items-center gap-2 text-base">
                        <KeyRound className="h-4 w-4 text-muted-foreground" />
                        Google sign-in
                      </CardTitle>
                      <CardDescription>
                        Sign in with Google accounts. Available on every plan.
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-medium">Google</span>
                        <Switch
                          aria-label="Use Google sign-in"
                          checked={provider === "google"}
                          onCheckedChange={(v) => pick(v ? "google" : null)}
                        />
                      </div>
                      {provider === "google" && credentials}
                    </CardContent>
                  </Card>

                  <Card data-testid="settings-sso-enterprise">
                    <CardHeader>
                      <CardTitle className="flex items-center gap-2 text-base">
                        <Shield className="h-4 w-4 text-muted-foreground" />
                        Enterprise single sign-on
                        <Badge variant="secondary" className="gap-1">
                          {locked && <Lock className="h-3 w-3" />}
                          Enterprise
                        </Badge>
                      </CardTitle>
                      <CardDescription>
                        Microsoft Entra ID, Okta or any OpenID Connect issuer.
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      {locked && (
                        <p
                          className={`text-xs ${grandfathered ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground"}`}
                          data-testid="settings-sso-locked"
                        >
                          {grandfathered
                            ? "Sign-in with your current identity provider keeps working. Changing it, or turning it back on after turning it off, needs an Enterprise licence."
                            : "Needs an Enterprise licence. Google sign-in above works on every plan."}
                        </p>
                      )}
                      <fieldset disabled={locked} className="space-y-4 disabled:opacity-60">
                        <div className="flex items-center justify-between">
                          <span className="text-sm font-medium">Enterprise identity provider</span>
                          <Switch
                            aria-label="Use an enterprise identity provider"
                            checked={provider === "enterprise"}
                            onCheckedChange={(v) => pick(v ? "enterprise" : null)}
                          />
                        </div>
                        {provider === "enterprise" && (
                          <>
                            <div>
                              <label className="text-sm font-medium" htmlFor="entra-tenant">
                                Microsoft Entra ID — Directory (tenant) ID
                              </label>
                              <p className="mb-1.5 text-xs text-muted-foreground">
                                On your app registration's Overview page in Entra. Fills
                                in the issuer below.
                              </p>
                              <Input
                                id="entra-tenant"
                                value={tenant}
                                placeholder="00000000-0000-0000-0000-000000000000"
                                autoComplete="off"
                                spellCheck={false}
                                onChange={(e) => {
                                  const t = e.target.value.trim();
                                  setEnterpriseIssuer(t ? `https://login.microsoftonline.com/${t}/v2.0` : "");
                                }}
                              />
                              {tenant && !looksLikeGuid && (
                                <p role="alert" className="mt-1.5 text-xs text-amber-700 dark:text-amber-400">
                                  Use the tenant GUID. <code>common</code>,{" "}
                                  <code>organizations</code> or a domain name won't
                                  match Entra's discovery document, and sign-in fails.
                                </p>
                              )}
                            </div>
                            <div>
                              <div className="text-sm font-medium mb-1">Issuer URL</div>
                              <TextField
                                error={fieldErrors.oidc_issuer}
                                value={draft.oidc_issuer ?? ""}
                                placeholder="https://login.microsoftonline.com/{tenant}/v2.0 or https://acme.okta.com"
                                onChange={setEnterpriseIssuer}
                              />
                              <p className="text-xs text-muted-foreground mt-1">
                                Okta or another provider: paste its issuer. https:// only.
                                Must serve /.well-known/openid-configuration.
                              </p>
                            </div>
                            {credentials}
                          </>
                        )}
                      </fieldset>
                    </CardContent>
                  </Card>
                </>
              );
            })()}
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  Sign-up rules
                </CardTitle>
                <CardDescription>
                  Who may sign in or be exchanged a token. Shared by single sign-on and agent SSO.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div>
                  <div className="text-sm font-medium mb-1">
                    Allowed email domains
                  </div>
                  <TextField
                    error={fieldErrors.oidc_allowed_domains}
                    value={draft.oidc_allowed_domains ?? ""}
                    placeholder="acme.com, contractors.acme.com — empty allows any"
                    onChange={(v) => set({ oidc_allowed_domains: v })}
                  />
                  <p className="text-xs text-muted-foreground mt-1">
                    Only accounts whose email domain is listed may sign in.
                    Leave empty to allow any domain your IdP asserts.
                  </p>
                </div>

                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-sm font-medium">
                      Auto-provision new users
                    </div>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Create an account on first SSO sign-in. Turn off to allow
                      only users you've already invited.
                    </p>
                  </div>
                  <Switch
                    checked={draft.oidc_auto_provision}
                    onCheckedChange={(v) => set({ oidc_auto_provision: v })}
                  />
                </div>

                <div className="flex items-center justify-between">
                  <div>
                    <div className="text-sm font-medium">
                      Department auto-tagging
                    </div>
                    <p className="text-xs text-muted-foreground mt-0.5">
                      Tag new documents with the creator's directory department
                      (requires the department claim from your IdP).
                    </p>
                  </div>
                  <Switch
                    checked={draft.oidc_department_tagging}
                    onCheckedChange={(v) => set({ oidc_department_tagging: v })}
                  />
                </div>

                {/* Auto-provision + no allowlist = anyone the issuer will
                    authenticate gets an account. Harmless on a single-tenant
                    Entra directory (the issuer IS the allowlist), wide open on
                    a multi-tenant or consumer issuer like Google. The two
                    settings are individually reasonable, so warn on the
                    combination — an admin reading either field alone won't see
                    it, and it silently overrides an invite-only server. */}
                {draft.oidc_enabled &&
                  draft.oidc_auto_provision &&
                  !draft.oidc_allowed_domains?.trim() && (
                    <div
                      role="alert"
                      className="rounded-md border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400"
                    >
                      Anyone your issuer can authenticate will get an account on
                      first sign-in — with a consumer or multi-tenant issuer
                      (e.g. Google), that's any account on the internet, and it
                      applies even when manual sign-in is invite-only. Set
                      allowed email domains above, or turn auto-provision off.
                    </div>
                  )}
              </CardContent>
            </Card>
            {draft.sso_token_exchange_enabled && (
              <Card>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base">
                    Agent SSO — token exchange
                  </CardTitle>
                  <CardDescription>
                    Signing secret, token lifetime and the identity providers agents may exchange from.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  {/* The server REFUSES this combination on save (and refuses to
                      mint on it), so say why here instead of leaving the admin a
                      field error. */}
                  {(draft.ms_token_exchange_enabled ||
                    draft.google_token_exchange_enabled) &&
                    draft.oidc_auto_provision &&
                    !draft.oidc_allowed_domains?.trim() && (
                      <div
                        role="alert"
                        className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                      >
                        Blocked: with auto-provision on and no allowed email
                        domains, anyone with an account at that provider could
                        sign themselves up and mint a token. Set allowed email
                        domains above, or turn auto-provision off.
                      </div>
                    )}

                  {(() => {
                    const secretPresent =
                      draft.mcp_signing_secret === null
                        ? false
                        : typeof draft.mcp_signing_secret === "string" &&
                            draft.mcp_signing_secret.trim() !== ""
                          ? true
                          : !!settings?.mcp_signing_secret_set;
                    // A provider counts as ready only with the ids its verifier
                    // needs — the toggle alone leaves the backend answering
                    // provider_misconfigured on every request, and this banner is
                    // the only signal the admin gets.
                    const msReady =
                      draft.ms_token_exchange_enabled &&
                      !!draft.ms_client_id?.trim() &&
                      !!draft.ms_tenant_id?.trim();
                    const googleReady =
                      draft.google_token_exchange_enabled &&
                      !!draft.google_client_id?.trim();
                    if (
                      !draft.sso_token_exchange_enabled ||
                      (secretPresent && (msReady || googleReady))
                    )
                      return null;
                    return (
                      <div
                        role="alert"
                        className="rounded-md border border-amber-500/50 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-400"
                      >
                        Enabled but not ready — the endpoint needs a signing
                        secret and at least one provider turned on with its client
                        ID filled in (plus the tenant ID for Microsoft).
                      </div>
                    );
                  })()}

                  <div>
                    <div className="text-sm font-medium mb-1">
                      MCP signing secret
                    </div>
                    <div className="text-xs text-muted-foreground mb-2">
                      {draft.mcp_signing_secret === null
                        ? "Will be cleared when you save."
                        : settings?.mcp_signing_secret_set
                          ? "A signing secret is set. Paste a new one to replace it."
                          : "Not set. Use a long random string — this signs the MCP tokens the exchange mints."}
                    </div>
                    <TextField
                      error={fieldErrors.mcp_signing_secret}
                      type="password"
                      value={
                        typeof draft.mcp_signing_secret === "string"
                          ? draft.mcp_signing_secret
                          : ""
                      }
                      placeholder="Paste to set or replace (16+ characters)"
                      onChange={(v) => set({ mcp_signing_secret: v })}
                    />
                    {settings?.mcp_signing_secret_set &&
                      draft.mcp_signing_secret !== null && (
                        <button
                          type="button"
                          className="mt-2 text-xs text-destructive hover:underline"
                          onClick={() => set({ mcp_signing_secret: null })}
                        >
                          Clear secret
                        </button>
                      )}
                    {draft.mcp_signing_secret === null && (
                      <button
                        type="button"
                        className="mt-2 text-xs text-muted-foreground hover:underline"
                        onClick={() => set({ mcp_signing_secret: undefined })}
                      >
                        Keep current secret
                      </button>
                    )}
                  </div>

                  <div>
                    <div className="text-sm font-medium mb-1">
                      Token lifetime (seconds)
                    </div>
                    <TextField
                      error={fieldErrors.mcp_token_ttl_seconds}
                      type="number"
                      value={String(draft.mcp_token_ttl_seconds ?? 300)}
                      placeholder="300"
                      onChange={(v) =>
                        // Clearing the box means "default", not 0 — 0 would fail
                        // the 30–3600 check and block the whole save.
                        set({
                          mcp_token_ttl_seconds: v.trim() === "" ? 300 : Number(v),
                        })
                      }
                    />
                    <p className="text-xs text-muted-foreground mt-1">
                      30–3600. Short by design — a minted token expires quickly.
                    </p>
                  </div>

                  <div className="border-t pt-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-medium">Microsoft Entra</span>
                      <Switch
                        checked={draft.ms_token_exchange_enabled}
                        onCheckedChange={(v) =>
                          set({ ms_token_exchange_enabled: v })
                        }
                      />
                    </div>
                    <div>
                      <div className="text-sm font-medium mb-1">
                        Client (application) ID
                      </div>
                      <TextField
                        value={draft.ms_client_id ?? ""}
                        placeholder="Entra app (client) ID — the token audience"
                        onChange={(v) => set({ ms_client_id: v })}
                      />
                    </div>
                    <div>
                      <div className="text-sm font-medium mb-1">Tenant ID</div>
                      <TextField
                        value={draft.ms_tenant_id ?? ""}
                        placeholder="Directory (tenant) ID — builds the issuer"
                        onChange={(v) => set({ ms_tenant_id: v })}
                      />
                    </div>
                  </div>

                  <div className="border-t pt-4 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-sm font-medium">Google</span>
                      <Switch
                        checked={draft.google_token_exchange_enabled}
                        onCheckedChange={(v) =>
                          set({ google_token_exchange_enabled: v })
                        }
                      />
                    </div>
                    <div>
                      <div className="text-sm font-medium mb-1">
                        OAuth client ID
                      </div>
                      <TextField
                        value={draft.google_client_id ?? ""}
                        placeholder="Google OAuth client ID — the token audience"
                        onChange={(v) => set({ google_client_id: v })}
                      />
                    </div>
                  </div>

                  <div className="rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                    Your agent calls{" "}
                    <code className="text-[11px]">POST /auth/token-exchange</code>{" "}
                    with the IdP ID token and receives a short-lived MCP bearer for{" "}
                    <code className="text-[11px]">/mcp</code> and{" "}
                    <code className="text-[11px]">/index</code>. The token is
                    verified by signature, issuer, audience (the client id above)
                    and expiry. Security-critical — keep it off until reviewed.
                    For a public IdP like Google, set the allowed email domains
                    above so only your organization can exchange.
                  </div>
                </CardContent>
              </Card>
            )}
          </TabsContent>

          {/* Surfaces — Slack → nest */}
          <TabsContent value="surfaces" className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Surfaces</CardTitle>
                <CardDescription>
                  Without a buffer key, Nest stores nothing from chat and never
                  proposes anything. Slack also needs the public URL (Basic) and a
                  model key (Hootie). Empty fields fall back to the server's
                  environment or the default.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <SecretField
                  id="surfaces-buffer-key"
                  label="Buffer key"
                  isSet={!!settings?.surfaces_buffer_key_set}
                  value={draft.surfaces_buffer_key}
                  onChange={(v) => set({ surfaces_buffer_key: v })}
                  placeholder="32 bytes, base64 or hex. Click Generate, or run: openssl rand -base64 32"
                  error={fieldErrors.surfaces_buffer_key}
                  action={<GenerateBufferKey isSet={!!settings?.surfaces_buffer_key_set} onKey={(k) => set({ surfaces_buffer_key: k })} />}
                />
                <div className="space-y-1.5">
                  <Label htmlFor="surfaces-judge-model">Judge model</Label>
                  <ModelPicker
                    id="surfaces-judge-model"
                    testId="settings-judge-model"
                    value={draft.surfaces_judge_model ?? ""}
                    onChange={(v) => set({ surfaces_judge_model: v })}
                    error={fieldErrors.surfaces_judge_model}
                    hint={(n) => `Judges Slack conversations, unless a listener has its own model. Empty: Hootie's model.${n ? "" : " The list of models couldn't be loaded, so type its name."}`}
                  />
                  {!!draft.surfaces_judge_model && (
                    <Button type="button" variant="ghost" size="sm" onClick={() => set({ surfaces_judge_model: "" })}>
                      Use Hootie&apos;s model
                    </Button>
                  )}
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="surfaces-quiet">Quiet window (minutes)</Label>
                  <TextField id="surfaces-quiet" error={fieldErrors.surfaces_quiet_minutes} value={draft.surfaces_quiet_minutes == null ? "" : String(draft.surfaces_quiet_minutes)} placeholder="Default: 20" onChange={(v) => set({ surfaces_quiet_minutes: v })} />
                  <p className="text-xs text-muted-foreground">
                    A conversation is judged this long after its last message, so it is read as a whole. 5 to 240, for every channel on this server. 🧠 skips the wait.
                  </p>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="surfaces-max-judges">Judge runs at once</Label>
                  <TextField id="surfaces-max-judges" error={fieldErrors.surfaces_max_auto_judges} value={draft.surfaces_max_auto_judges == null ? "" : String(draft.surfaces_max_auto_judges)} placeholder="Default: 3" onChange={(v) => set({ surfaces_max_auto_judges: v })} />
                  <p className="text-xs text-muted-foreground">
                    Most automatic judge runs at the same time, across all servers. 1 to 20. More conversations wait for the next 1-minute round. 🧠 asks are never held back.
                  </p>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="surfaces-cap">Monthly spend cap per nest (USD)</Label>
                  <TextField id="surfaces-cap" error={fieldErrors.surfaces_default_cap_usd} value={draft.surfaces_default_cap_usd == null ? "" : String(draft.surfaces_default_cap_usd)} placeholder="Default: 50" onChange={(v) => set({ surfaces_default_cap_usd: v })} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="surfaces-org-name">Organization name (in Slack messages)</Label>
                  <TextField id="surfaces-org-name" error={fieldErrors.surfaces_org_name} value={draft.surfaces_org_name ?? ""} placeholder="Default: your organization" onChange={(v) => set({ surfaces_org_name: v })} />
                </div>
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Slack app</CardTitle>
                <CardDescription>
                  One Slack app for this server. Create it from the manifest,
                  then save its keys here. The same keys show in Control room →
                  Setup; a change in either place shows in both. The keys save
                  with their own Save keys button.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <SlackAppCard heading={false} />
                <div className="flex items-center justify-between gap-4 border-t pt-4">
                  <span className="text-sm">
                    Self-serve: anyone signed in can connect their own Slack
                    workspace to a nest they own ({draft.surfaces_slack_self_serve ? "on" : "off"})
                  </span>
                  <Switch checked={!!draft.surfaces_slack_self_serve} onCheckedChange={(v) => set({ surfaces_slack_self_serve: v })} aria-label="Self-serve Slack" />
                </div>
              </CardContent>
            </Card>
            {/* The saved switch, not the draft: the route answers 404 until Surfaces is saved on. */}
            {settings?.surfaces_enabled && <SlackLinksPanel />}
          </TabsContent>

          {/* Hootie */}
          <TabsContent value="hootie" className="space-y-4">
            {/* Model keys — own provider keys (byok), kept by PromptOwl's model
                gateway; write-only, staged as `provider_keys` on the global Save. */}
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Model keys</CardTitle>
                <CardDescription>
                  Your own keys for other model providers. A Hootie model from
                  one of these providers runs on that provider's key. Any other
                  model, and agent runs, use the connection the line below
                  names (a nest can set its own key for runs in its Tool
                  environment). Each key is checked with the provider when you
                  save, and PromptOwl stores it with this server's licence, not
                  on this server.
                </CardDescription>
              </CardHeader>
              <CardContent>
                {settings?.byok_available === false ? (
                  // Pricing spec §9.3: own key only with the byok licence feature.
                  <div className="text-sm text-muted-foreground space-y-2" data-testid="settings-models-by-promptowl">
                    <p data-testid="settings-model-source">
                      {modelSourceLine(settings?.model_source, settings?.model_key_reason, false)}
                    </p>
                    <p>Using your own model key or gateway is an Enterprise feature.</p>
                  </div>
                ) : (
                <div className="space-y-4">
                {/* PO-1633: what the server resolved, in the words Hootie's
                    panel and agent runs use — never a guess from own_providers. */}
                <p className="text-xs text-muted-foreground" data-testid="settings-model-source">
                  {Object.keys(settings?.own_providers ?? {}).length === 0 ? "No own keys set. " : ""}
                  {modelSourceLine(settings?.model_source, settings?.model_key_reason, true)}
                </p>
                <ProviderKeyFields
                  draft={draft.provider_keys ?? {}}
                  current={settings?.own_providers ?? {}}
                  fieldErrors={fieldErrors}
                  set={(provider_keys) => set({ provider_keys })}
                />
                </div>
                )}
              </CardContent>
            </Card>

            {/* Model gateway — the server's own LiteLLM / Bedrock / Azure /
                Ollama front. URL + key are a pair; the key is write-only
                (masked tail back), staged on the global Save. Every plan:
                the distill needs it; Hootie and agent runs use it with byok. */}
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Model gateway</CardTitle>
                <CardDescription>
                  Route every model call (Hootie and agent runs) through your
                  own gateway: LiteLLM in front of Bedrock, Azure, Ollama or
                  any provider, speaking Anthropic's /v1/messages. Calls and
                  nest content then stay on your network, under your budgets
                  and spend logs. When set, it takes over from the model keys
                  above and PromptOwl credits. The key is checked against the
                  gateway when you save, and it stays on this server.
                </CardDescription>
                <CardDescription data-testid="settings-gateway-distill">
                  {settings?.byok_available === false
                    ? "On your plan, only Distill uses this gateway. Hootie and agent runs use PromptOwl credits. Distill does not use PromptOwl credits: without this gateway, it gives a prompt for your own agent."
                    : "Distill uses only this gateway or a nest's own key, never PromptOwl credits."}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="space-y-1.5">
                  <Label htmlFor="anthropic-base-url">Gateway URL</Label>
                  <TextField
                    id="anthropic-base-url"
                    error={fieldErrors.anthropic_base_url}
                    value={draft.anthropic_base_url ?? ""}
                    placeholder="http://litellm:4000 (empty turns the gateway off)"
                    onChange={(v) => set({ anthropic_base_url: v })}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="anthropic-api-key">Gateway key</Label>
                  <div className="text-xs text-muted-foreground" data-testid="settings-gateway-status">
                    {draft.anthropic_api_key === null
                      ? "Will be cleared when you save."
                      : settings?.anthropic_api_key_masked
                        ? `Current: ${settings.anthropic_api_key_masked}${
                            settings.model_source === "own" ? " (in use)" : ""
                          }`
                        : settings?.anthropic_base_url
                          ? "No key yet: the gateway isn't used until it has one."
                          : "Not set."}
                  </div>
                  <TextField
                    id="anthropic-api-key"
                    error={fieldErrors.anthropic_api_key}
                    type="password"
                    value={typeof draft.anthropic_api_key === "string" ? draft.anthropic_api_key : ""}
                    placeholder="sk-… (the gateway's virtual key; paste to set or replace)"
                    onChange={(v) => set({ anthropic_api_key: v })}
                  />
                  {settings?.anthropic_api_key_masked && draft.anthropic_api_key !== null && (
                    <button
                      type="button"
                      className="mt-2 text-xs text-destructive hover:underline"
                      onClick={() => set({ anthropic_api_key: null })}
                    >
                      Clear key
                    </button>
                  )}
                  {draft.anthropic_api_key === null && (
                    <button
                      type="button"
                      className="mt-2 text-xs text-muted-foreground hover:underline"
                      onClick={() => set({ anthropic_api_key: undefined })}
                    >
                      Keep current key
                    </button>
                  )}
                </div>
                {/* po-1419: when an own key fails (out of credit, refused,
                    rate-limited, down) the call is retried once on
                    PromptOwl's gateway, on credits. Off for servers that
                    must keep content off PromptOwl. */}
                {settings?.byok_available !== false && (
                <div className="flex items-start justify-between gap-4 border-t pt-4">
                  <div className="space-y-1">
                    <Label htmlFor="model-fallback-promptowl">Fall back to PromptOwl's gateway</Label>
                    <p className="text-xs text-muted-foreground">
                      When this gateway or a nest's own key fails (out of credit, key refused,
                      rate-limited, or down), the call is retried once on PromptOwl's gateway and
                      metered in credits. Your key never goes to PromptOwl. Turn this off if nest
                      content must not leave your network.
                      {settings?.model_fallback_available === false &&
                        " This licence has no PromptOwl gateway, so there is nothing to fall back to."}
                    </p>
                  </div>
                  <Switch
                    id="model-fallback-promptowl"
                    checked={draft.model_fallback_promptowl !== false}
                    onCheckedChange={(v) => set({ model_fallback_promptowl: v })}
                    data-testid="settings-model-fallback"
                  />
                </div>
                )}
              </CardContent>
            </Card>

            {/* Hootie in the nest — the assistant on every page. Sits under
                the key it depends on: switching it on without a key gives
                everyone a panel that explains what's missing, not a broken
                one, so the two settings read together. */}
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Hootie</CardTitle>
                <CardDescription>
                  The assistant in a side panel on every page, opened from a
                  tab on the right edge. It answers from what the person asking
                  can read in the nest, cites the documents it used, and lets
                  them @tag a colleague — which posts the exchange as a comment
                  and notifies them. Off until you turn it on. Runs on your
                  model gateway, your own key for the model's provider, or
                  PromptOwl models with your plan's credits; without any of
                  them the panel says so.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex items-center justify-between">
                  <span className="text-sm">
                    Hootie in the nest — {draft.hootie_enabled ? "On" : "Off"}
                  </span>
                  <Switch
                    checked={draft.hootie_enabled}
                    onCheckedChange={(v) => set({ hootie_enabled: v })}
                    data-testid="settings-hootie-enabled"
                  />
                </div>
                {/* PO-1654: Hootie speaks first on Home. Each person can turn
                    it off for themselves from the briefing. */}
                <div className="flex items-start justify-between gap-4">
                  <div className="space-y-1">
                    <span className="text-sm">Briefs people on Home</span>
                    <p className="text-xs text-muted-foreground">
                      When someone opens Home, Hootie says what changed and what waits on them.
                    </p>
                  </div>
                  <Switch
                    checked={draft.hootie_proactive !== false}
                    onCheckedChange={(v) => set({ hootie_proactive: v })}
                    data-testid="settings-hootie-proactive"
                  />
                </div>
                <HootieBrandingFields
                  draft={draft}
                  fieldErrors={fieldErrors}
                  set={set}
                />
                <HootieModelField
                  value={draft.hootie_model ?? ""}
                  error={fieldErrors.hootie_model}
                  onChange={(v) => set({ hootie_model: v })}
                  reloadKey={JSON.stringify([
                    settings?.own_providers ?? {},
                    settings?.anthropic_base_url ?? "",
                    settings?.anthropic_api_key_masked ?? null,
                  ])}
                />
                <div className="border-t pt-4">
                  <HootieInstructions layer="organization" />
                </div>
              </CardContent>
            </Card>
          </TabsContent>

          {/* Notifications */}
          <TabsContent value="notifications" className="space-y-4">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Slack notifications</CardTitle>
                <CardDescription>
                  Post governance events (review requested, approved, rejected,
                  nest shared) to a Slack channel via an incoming-webhook URL.
                  Leave empty to turn the connector off. The URL contains a
                  secret — treat it like a password.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <TextField
                  error={fieldErrors.slack_webhook_url}
                  type="password"
                  value={draft.slack_webhook_url ?? ""}
                  placeholder="https://hooks.slack.com/services/…"
                  onChange={(v) => set({ slack_webhook_url: v })}
                />
                {testButton("slack", "slack_webhook_url")}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Microsoft Teams notifications</CardTitle>
                <CardDescription>
                  Post the same governance events to a Microsoft Teams channel
                  as Adaptive Cards via an incoming-webhook URL (create one in
                  Teams with the Workflows app: "Post to a channel when a
                  webhook request is received"). Leave empty to turn the
                  connector off. The URL contains a secret — treat it like a
                  password.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <TextField
                  error={fieldErrors.msteams_webhook_url}
                  type="password"
                  value={draft.msteams_webhook_url ?? ""}
                  placeholder="https://….logic.azure.com/workflows/…"
                  onChange={(v) => set({ msteams_webhook_url: v })}
                />
                {testButton("teams", "msteams_webhook_url")}
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Email notifications</CardTitle>
                <CardDescription>
                  Invites, shares and governance events by email. Send through
                  SMTP, or through AWS SES when this server can't use SMTP. Set
                  a From address and one or more team recipients
                  (comma-separated). Leave the SMTP URL or AWS region empty to
                  turn email off.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div role="radiogroup" className="flex gap-4 text-sm">
                  {(
                    [
                      ["smtp", "SMTP"],
                      ["ses", "AWS SES"],
                    ] as const
                  ).map(([value, label]) => (
                    <label key={value} className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="radio"
                        name="email_provider"
                        checked={(draft.email_provider ?? "smtp") === value}
                        onChange={() => set({ email_provider: value })}
                      />
                      {label}
                    </label>
                  ))}
                </div>
                {(draft.email_provider ?? "smtp") === "smtp" ? (
                  <TextField
                    error={fieldErrors.smtp_url}
                    type="password"
                    value={draft.smtp_url ?? ""}
                    placeholder="smtps://user:pass@smtp.example.com:465"
                    onChange={(v) => set({ smtp_url: v })}
                  />
                ) : (
                  <>
                    <TextField
                      error={fieldErrors.ses_region}
                      value={draft.ses_region ?? ""}
                      placeholder="AWS region — us-east-1"
                      onChange={(v) => set({ ses_region: v })}
                    />
                    <TextField
                      value={draft.ses_access_key_id ?? ""}
                      placeholder="Access key ID — leave empty to use the server's IAM role"
                      onChange={(v) => set({ ses_access_key_id: v })}
                    />
                    <TextField
                      error={fieldErrors.ses_secret_access_key}
                      type="password"
                      value={
                        typeof draft.ses_secret_access_key === "string"
                          ? draft.ses_secret_access_key
                          : ""
                      }
                      placeholder={
                        draft.ses_secret_access_key === null
                          ? "Secret access key — will be cleared when you save"
                          : settings?.ses_secret_access_key_set
                            ? "Secret access key is set — paste to replace"
                            : "Secret access key — leave empty to use the server's IAM role"
                      }
                      onChange={(v) => set({ ses_secret_access_key: v })}
                    />
                    {settings?.ses_secret_access_key_set &&
                      draft.ses_secret_access_key !== null && (
                        <button
                          type="button"
                          className="text-xs text-destructive hover:underline"
                          onClick={() =>
                            set({ ses_secret_access_key: null, ses_access_key_id: "" })
                          }
                        >
                          Clear keys
                        </button>
                      )}
                  </>
                )}
                <TextField
                  error={fieldErrors.notify_email_from}
                  value={draft.notify_email_from ?? ""}
                  placeholder="From — nest@yourcompany.com"
                  onChange={(v) => set({ notify_email_from: v })}
                />
                <TextField
                  error={fieldErrors.notify_email_to}
                  value={draft.notify_email_to ?? ""}
                  placeholder="To — team@yourcompany.com, ops@yourcompany.com"
                  onChange={(v) => set({ notify_email_to: v })}
                />
              </CardContent>
            </Card>
          </TabsContent>

          {/* Community sites */}
          <TabsContent value="community-sites" className="space-y-4">
            <Card>
              <CardHeader>
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <CardTitle className="flex items-center gap-2 text-base">
                      <Globe2 className="h-4 w-4 text-muted-foreground" />
                      Official community sites
                    </CardTitle>
                    <CardDescription>
                      Sites trusted for one-click SSO auto-login. A visitor
                      arriving with a ticket signed by one of these sites'
                      secrets is signed in automatically — the ticket's
                      audience is also checked against this server's own
                      base URL, so a ticket minted for a different deployment
                      can't be replayed here.
                    </CardDescription>
                  </div>
                  <Button size="sm" onClick={openAddSiteDialog}>
                    <Plus className="h-4 w-4 mr-1.5" />
                    Add site
                  </Button>
                </div>
              </CardHeader>
              <CardContent>
                {communitySitesError && (
                  <div
                    role="alert"
                    className="mb-4 rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm text-destructive"
                  >
                    {communitySitesError}
                  </div>
                )}
                {!communitySites ? (
                  <div className="flex items-center gap-2 text-sm text-muted-foreground py-6">
                    <Loader2 className="h-4 w-4 animate-spin" /> Loading community sites…
                  </div>
                ) : communitySites.length === 0 ? (
                  <p className="text-sm text-muted-foreground py-6">
                    No community sites configured yet. Add one to enable SSO
                    auto-login from it.
                  </p>
                ) : (
                  <div className="divide-y">
                    {communitySites.map((site) => (
                      <div
                        key={site.id}
                        className="flex items-center justify-between gap-3 py-3"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-sm truncate">{site.name}</span>
                            <Badge
                              variant="outline"
                              className={
                                site.is_active
                                  ? "border-emerald-200 bg-emerald-50 text-emerald-700"
                                  : "border-muted-foreground/20 text-muted-foreground"
                              }
                            >
                              {site.is_active ? "Enabled" : "Disabled"}
                            </Badge>
                          </div>
                          <div className="text-xs text-muted-foreground truncate">
                            {site.url} · secret {site.secret_set ? "set" : "not set"}
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <Switch
                            checked={site.is_active}
                            onCheckedChange={() => toggleSiteActive(site)}
                            aria-label={`Enable ${site.name}`}
                            title="Enabled sites can sign visitors in with an SSO ticket. This is the admin switch, not a reachability check."
                          />
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => openEditSiteDialog(site)}
                            title="Edit this community site"
                          >
                            <Pencil className="h-4 w-4" />
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            className="text-destructive hover:text-destructive hover:bg-destructive/10"
                            onClick={() => setDeleteSiteTarget(site)}
                            title="Remove this community site"
                          >
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="agents" className="space-y-4">
            <AgentConnectPanel
              publicBaseUrl={draft.public_base_url}
              openMode={authMode === "open"}
            />
          </TabsContent>

          <TabsContent value="network" className="space-y-4">
            {activeTab === "network" && <NetworkStatusPanel />}
          </TabsContent>

          <TabsContent value="license" className="space-y-4">
            {activeTab === "license" && <LicensePanel />}
          </TabsContent>
        </Tabs>
      )}

      <Dialog open={!!siteDialog} onOpenChange={(open) => !open && setSiteDialog(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {siteDialog?.mode === "edit" ? "Edit community site" : "Add community site"}
            </DialogTitle>
            <DialogDescription>
              The secret is write-only — leave it blank when editing to keep
              the current one.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label htmlFor="site-name">Name</Label>
              <Input
                id="site-name"
                value={siteForm.name}
                onChange={(e) => setSiteForm((f) => ({ ...f, name: e.target.value }))}
                placeholder="Main community site"
              />
            </div>
            <div>
              <Label htmlFor="site-url">Site URL</Label>
              <Input
                id="site-url"
                value={siteForm.url}
                onChange={(e) => setSiteForm((f) => ({ ...f, url: e.target.value }))}
                placeholder="https://community.example.com"
              />
            </div>
            <div>
              <Label htmlFor="site-secret">Secret key</Label>
              <Input
                id="site-secret"
                type="password"
                value={siteForm.secret}
                onChange={(e) => setSiteForm((f) => ({ ...f, secret: e.target.value }))}
                placeholder={
                  siteDialog?.mode === "edit" ? "Leave blank to keep the current secret" : "Shared secret (16+ characters)"
                }
                {...noAutofill("password")}
              />
            </div>
            <div className="flex items-center justify-between">
              <Label htmlFor="site-active">Auto-login enabled</Label>
              <Switch
                id="site-active"
                checked={siteForm.is_active}
                onCheckedChange={(v) => setSiteForm((f) => ({ ...f, is_active: v }))}
              />
            </div>
            {siteFormError && (
              <div role="alert" className="text-sm text-destructive">
                {siteFormError}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSiteDialog(null)}>
              Cancel
            </Button>
            <Button onClick={saveSiteDialog} disabled={siteSaving}>
              {siteSaving && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}
              {siteDialog?.mode === "edit" ? "Save changes" : "Add site"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!deleteSiteTarget} onOpenChange={(open) => !open && setDeleteSiteTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove {deleteSiteTarget?.name}?</DialogTitle>
            <DialogDescription>
              Visitors arriving from this site will no longer be auto-signed-in.
              This can't be undone from here — you'll need to re-add the site
              and its secret to restore it.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteSiteTarget(null)}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={confirmDeleteSite} disabled={deletingSite}>
              {deletingSite && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}
              Remove
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** The route: owns the server-settings load + save (moved out of App), and
 *  hands the form the same props it always took. */
export default function SettingsRoute() {
  const { isAdmin, refreshHealth } = useAuth();
  const qc = useQueryClient();
  // Server-wide settings for the admin Settings page. Loaded once for admins.
  const [serverSettings, setServerSettings] = useState<AdminSettings | null>(null);
  useEffect(() => {
    if (!isAdmin) return;
    getAdminSettings()
      .then(setServerSettings)
      .catch(() => {});
  }, [isAdmin]);
  const updateServerSettings = useCallback(async (
    patch: Partial<AdminSettings>,
  ) => {
    try {
      const res = await updateAdminSettings(patch);
      setServerSettings(res.settings);
      // Feature flags gate other views (workflow-plane nav, sub-agent picker,
      // PromptOwl teams …) off the /health-sourced AuthContext state, not
      // serverSettings. Always re-read health after a save so ANY flag exposed
      // there takes effect live — no page reload, and no per-key allowlist to
      // keep in sync as new flags are added.
      await refreshHealth();
      // Pages reading /health through the query cache (e.g. nest_creation).
      await qc.invalidateQueries({ queryKey: reads.health().queryKey });
      toast.success("Settings saved");
    } catch (e: any) {
      // A rejected save (validation / SMTP verify) persisted nothing server-side,
      // so DON'T re-sync — that would reset the draft and wipe what the admin
      // typed. Re-throw the original error (with its `body.fieldErrors`) so the
      // Settings page can focus the offending field's tab and show the message
      // inline — no toast here, or the same error shows twice.
      throw e;
    }
  }, [refreshHealth, qc]);
  return (
    <SettingsPage
      settings={serverSettings}
      onUpdate={updateServerSettings}
    />
  );
}

/**
 * The assistant's name, logo, accent colour and greeting — an Enterprise
 * feature. Without the entitlement the fields are shown locked (the server
 * refuses them anyway and every surface shows the default Hootie).
 */
function HootieBrandingFields({
  draft,
  fieldErrors,
  set,
}: {
  draft: AdminSettings;
  fieldErrors: Record<string, string>;
  set: (patch: Partial<AdminSettings>) => void;
}) {
  const available = !!draft.hootie_branding_available;
  const hex = /^#[0-9a-fA-F]{6}$/.test(draft.hootie_accent_color ?? "")
    ? draft.hootie_accent_color
    : null;
  return (
    <div className="space-y-3 rounded-md border p-3" data-testid="settings-hootie-branding">
      <div className="flex items-center gap-2">
        <span className="text-sm font-medium">Name and branding</span>
        <Badge variant="secondary" className="gap-1">
          {!available && <Lock className="h-3 w-3" />}
          Enterprise
        </Badge>
      </div>
      {!available && (
        <p className="text-xs text-muted-foreground" data-testid="settings-hootie-branding-locked">
          Rename the assistant and give it your logo, colour and greeting with
          an Enterprise licence. Until then everyone sees Hootie.
        </p>
      )}
      <fieldset disabled={!available} className="grid gap-3 disabled:opacity-60 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="hootie-name">Name</Label>
          <TextField
            id="hootie-name"
            error={fieldErrors.hootie_name}
            value={draft.hootie_name ?? ""}
            placeholder="Hootie"
            onChange={(v) => set({ hootie_name: v })}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="hootie-accent">Accent colour</Label>
          <div className="flex items-center gap-2">
            <span
              aria-hidden
              className="h-8 w-8 shrink-0 rounded-md border"
              style={hex ? { backgroundColor: hex } : undefined}
            />
            <TextField
              id="hootie-accent"
              error={fieldErrors.hootie_accent_color}
              value={draft.hootie_accent_color ?? ""}
              placeholder="#0a7cff — empty uses the theme colour"
              onChange={(v) => set({ hootie_accent_color: v })}
            />
          </div>
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="hootie-logo">Logo URL</Label>
          <TextField
            id="hootie-logo"
            error={fieldErrors.hootie_logo_url}
            value={draft.hootie_logo_url ?? ""}
            placeholder="https://cdn.example.com/assistant.png"
            onChange={(v) => set({ hootie_logo_url: v })}
          />
          <p className="text-xs text-muted-foreground">
            An https link to a .png, .jpg, .gif or .webp image. Shown on the
            edge tab, the panel header and next to each answer.
          </p>
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="hootie-greeting">Greeting</Label>
          <TextField
            id="hootie-greeting"
            error={fieldErrors.hootie_greeting}
            value={draft.hootie_greeting ?? ""}
            placeholder={`Hi, I'm ${draft.hootie_name?.trim() || "Hootie"}`}
            onChange={(v) => set({ hootie_greeting: v })}
          />
        </div>
      </fieldset>
    </div>
  );
}
