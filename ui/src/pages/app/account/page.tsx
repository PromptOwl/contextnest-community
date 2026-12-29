/**
 * AccountPage — Your Account: who you are on this server. Name is
 * editable in place (PATCH /auth/profile); password opens the change dialog.
 */
import { useState, type ReactNode } from "react";
import { toast } from "sonner";
import { Shield, UserRound } from "lucide-react";
import { useAuth } from "../../../auth/AuthContext";
import { updateProfile } from "../../../lib/api";
import { ChangePasswordDialog } from "../../../components/ChangePasswordDialog";
import { BrowserAlertsSetting } from "../../../components/BrowserAlertsSetting";
import { SlackConnectionSetting } from "../../../components/SlackConnectionSetting";
import { HootieInstructions } from "../../../components/HootieInstructions";
import { EmailSetting } from "../../../components/EmailSetting";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { PageTitle } from "@/components/ui/page-title";
import { Segmented } from "@/components/ui/segmented";
import { THEME_CHOICES, chooseTheme, useThemeChoice } from "@/lib/theme";

export default function AccountPage() {
  const { adminStatus, isAdmin, refresh, hootieEnabled, emailConfigured, authMode } = useAuth();
  const me = adminStatus?.me ?? null;
  const theme = useThemeChoice();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [showPassword, setShowPassword] = useState(false);

  if (!me) {
    return <div className="py-12 text-center text-muted-foreground">Sign in to see your account.</div>;
  }
  const displayName = me.name?.trim() || me.email;

  const startEdit = () => {
    setName(me.name ?? "");
    setEditing(true);
  };
  const save = async () => {
    setSaving(true);
    try {
      await updateProfile(name);
      await refresh();
      toast.success("Name updated.");
      setEditing(false);
    } catch (e: any) {
      toast.error(e?.message || "Could not update name.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div data-testid="account-page">
      <PageTitle icon={UserRound} title="Your Account" description="Who you are on this server." />

      <Row label="Profile photo">
        <Avatar className="h-20 w-20">
          <AvatarFallback className="text-3xl">{displayName.charAt(0).toUpperCase()}</AvatarFallback>
        </Avatar>
      </Row>

      <Row
        label="Name"
        action={
          editing ? null : (
            <Button variant="outline" size="sm" onClick={startEdit} data-testid="account-edit-name">
              Edit
            </Button>
          )
        }
      >
        {editing ? (
          <div className="flex items-center gap-2">
            <Input
              value={name}
              aria-label="Name"
              maxLength={80}
              placeholder="Your name"
              autoFocus
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !saving) void save();
                if (e.key === "Escape") setEditing(false);
              }}
              className="max-w-xs"
              data-testid="account-name-input"
            />
            <Button size="sm" onClick={save} disabled={saving || name.trim() === (me.name ?? "").trim()}>
              {saving ? "Saving..." : "Save"}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)} disabled={saving}>
              Cancel
            </Button>
          </div>
        ) : (
          <span className="text-muted-foreground">{me.name?.trim() || <em>Not set — your email is shown instead</em>}</span>
        )}
      </Row>

      <Row label="Email address">
        <span className="flex items-center gap-2 text-muted-foreground">
          {me.email}
          {isAdmin && (
            <Badge variant="outline" className="gap-1 border-blue-200 bg-blue-50 text-blue-700 text-[10px] px-1.5 py-0">
              <Shield className="h-2.5 w-2.5" />
              Admin
            </Badge>
          )}
        </span>
      </Row>

      <Row
        label="Password"
        action={
          <Button variant="outline" size="sm" onClick={() => setShowPassword(true)} data-testid="account-change-password">
            Change password
          </Button>
        }
      >
        <span className="tracking-widest text-muted-foreground" aria-hidden>••••••••••••</span>
      </Row>

      {emailConfigured && authMode !== "open" && <EmailSetting />}

      <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border py-5" data-testid="theme-setting">
        <div className="min-w-0 space-y-2">
          <div className="text-sm font-medium">Appearance</div>
          <p className="text-sm text-muted-foreground">How ContextNest looks on this device.</p>
        </div>
        <Segmented label="Appearance" value={theme} options={THEME_CHOICES} onChange={chooseTheme} />
      </div>

      <BrowserAlertsSetting />

      <SlackConnectionSetting />

      {hootieEnabled && (
        <div className="border-b border-border py-5">
          <HootieInstructions layer="me" />
        </div>
      )}

      <ChangePasswordDialog open={showPassword} onClose={() => setShowPassword(false)} />
    </div>
  );
}

function Row({
  label,
  action,
  children,
}: {
  label: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex items-start justify-between gap-4 border-b border-border py-5">
      <div className="min-w-0 space-y-2">
        <div className="text-sm font-medium">{label}</div>
        <div className="text-sm">{children}</div>
      </div>
      {action}
    </div>
  );
}
