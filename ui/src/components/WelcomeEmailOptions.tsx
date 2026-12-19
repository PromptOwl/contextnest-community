/**
 * WelcomeEmailOptions — the share dialog's "Send a welcome email" checkbox and
 * its optional note (Email a nest, PRD §7.6). One block for both tabs: People
 * (CollaboratorManager) and Teams (TeamShareManager), with the tab's helper.
 *
 * The server decides who gets which email (only people new to ContextNest get
 * the welcome email; everyone else sees it in the app and in their next email digest), so the box is
 * a request, not a promise: after an add the dialog says what happened
 * (shareEmailNotice). Hidden when the server has no mail transport.
 */
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "../auth/AuthContext";

export const NOTE_MAX = 500;
export const NOTE_TOO_LONG = "The note can be at most 500 characters.";

export const PEOPLE_WELCOME_HELPER =
  "Only for people new to ContextNest: they get an invitation with a summary of this nest and how to connect their agent. People who already use ContextNest see it in the app and in their next email digest.";
export const TEAM_WELCOME_HELPER = "Only members new to ContextNest get the welcome email. Everyone else sees it in the app and in their next email digest.";

export interface WelcomeEmailChoice {
  welcome: boolean;
  note: string;
}

export const DEFAULT_WELCOME_CHOICE: WelcomeEmailChoice = { welcome: true, note: "" };

/** Can the share go ahead? The note is at most NOTE_MAX characters. */
export function welcomeChoiceValid(c: WelcomeEmailChoice): boolean {
  return !c.welcome || c.note.length <= NOTE_MAX;
}

/** The request body fields for an add or a team share. */
export function welcomeEmailFields(c: WelcomeEmailChoice): { welcome_email: boolean; note?: string } {
  const note = c.note.trim();
  return { welcome_email: c.welcome, ...(c.welcome && note ? { note } : {}) };
}

/** The People tab's line about someone new (the add creates their account and emails the invite). */
export const NEW_PERSON_LINE =
  "Someone new to ContextNest gets an account right away and a sign-in email with a temporary password.";

/**
 * What the dialog says after an add (as a toast), from the server's `email` outcome: the
 * welcome that went out, and the two cases a person would not expect; every other
 * outcome is silent.
 */
export function shareEmailNotice(email: unknown, limit = 20, who?: string): string | null {
  if (email === "welcome") return `Added ${who || "them"} and sent them a welcome email.`;
  if (email === "not_requested") return "Added. No welcome email was sent; they'll see the nest when they sign in.";
  if (email === "not_sent_daily_limit") return `Added. We didn't send a welcome email: you've sent today's limit of ${limit}.`;
  return null;
}

/** A team share answers `{ email: { <userId>: outcome } }`: the first notice that applies. */
export function teamShareEmailNotice(email: unknown, limit = 20): string | null {
  if (!email || typeof email !== "object") return null;
  const outcomes = Object.values(email as Record<string, unknown>);
  const notice = shareEmailNotice(outcomes.find((o) => o === "not_sent_daily_limit") ?? outcomes.find((o) => o === "not_requested"), limit);
  if (notice) return notice;
  return outcomes.includes("welcome") ? "Team shared. Members new to ContextNest got a welcome email." : null;
}

interface WelcomeEmailOptionsProps {
  value: WelcomeEmailChoice;
  onChange: (next: WelcomeEmailChoice) => void;
  helper: string;
  disabled?: boolean;
  /** Distinguishes the two tabs' controls. */
  idPrefix: string;
}

export function WelcomeEmailOptions({ value, onChange, helper, disabled, idPrefix }: WelcomeEmailOptionsProps) {
  const { emailConfigured } = useAuth();
  if (!emailConfigured) {
    return <p className="text-xs text-muted-foreground">Email isn't set up on this server, so no email will be sent.</p>;
  }
  const over = value.note.length > NOTE_MAX;
  return (
    <div className="space-y-2">
      <label className="flex items-start gap-2 text-sm">
        <Checkbox
          id={`${idPrefix}-welcome`}
          checked={value.welcome}
          onCheckedChange={(v) => onChange({ ...value, welcome: v === true })}
          disabled={disabled}
          className="mt-0.5"
          data-testid={`${idPrefix}-welcome`}
        />
        <span>
          Send a welcome email
          <span className="block text-xs text-muted-foreground">{helper}</span>
        </span>
      </label>
      {value.welcome && (
        <div className="space-y-1">
          <Label htmlFor={`${idPrefix}-note`} className="text-xs font-medium">
            Note in the welcome email (optional)
          </Label>
          <Textarea
            id={`${idPrefix}-note`}
            value={value.note}
            onChange={(e) => onChange({ ...value, note: e.target.value })}
            disabled={disabled}
            rows={2}
            aria-invalid={over}
            data-testid={`${idPrefix}-note`}
          />
          <div className="flex justify-between text-xs">
            <span className="text-destructive" role={over ? "alert" : undefined}>
              {over ? NOTE_TOO_LONG : ""}
            </span>
            <span className={over ? "text-destructive" : "text-muted-foreground"}>
              {value.note.length}/{NOTE_MAX}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
