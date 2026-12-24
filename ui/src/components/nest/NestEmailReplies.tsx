/**
 * "Email the nest" on Setup → Who can read it (Email a nest, prd.md §12):
 * people added to the nest may reply to its emails, and the assistant answers
 * from what each of them can read. On by default. The owner or an admin turns
 * it off (PATCH /nests/:id/settings { email_replies }); everyone else sees it
 * read-only. When the server isn't set up for email replies the switch is off
 * and disabled, with the reason. A failed save puts the switch back.
 * MCP twin: context_nest_email { email_replies }.
 */
import { useEffect, useState } from "react";
import { Switch } from "@/components/ui/switch";
import * as api from "../../lib/api";
import { useAuth } from "../../auth/AuthContext";
import { SAVE_FAILED } from "../email-modes";

export function NestEmailReplies({ nestId, canChange }: { nestId: string; canChange: boolean }) {
  const { hootieBrand } = useAuth();
  const name = hootieBrand?.name || "Hootie";
  const [s, setS] = useState<api.NestSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api
      .getNestSettings(nestId)
      .then((r) => !cancelled && setS(r))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [nestId]);

  if (!s || s.email_replies === undefined) return null;
  const available = !!s.email_replies_available;
  const on = available && !!s.email_replies;

  const change = async (next: boolean) => {
    const before = s;
    setS({ ...s, email_replies: next });
    setSaving(true);
    setFailed(false);
    try {
      setS(await api.updateNestSettings(nestId, { email_replies: next }));
    } catch {
      setS(before);
      setFailed(true);
    } finally {
      setSaving(false);
    }
  };

  const limits = s.email_limits;
  return (
    <div className="space-y-3 border-t pt-4" data-testid="nest-email-replies">
      <div className="text-xs font-semibold text-muted-foreground">Email</div>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <label htmlFor={`email-the-nest-${nestId}`} className="text-sm">
            Email the nest
          </label>
          {available ? (
            <p className="text-xs leading-relaxed text-muted-foreground">
              People you add can reply to this nest's emails and {name} answers them, from what each person can read. Nothing is changed by email.
            </p>
          ) : (
            <p className="text-xs text-muted-foreground" data-testid="nest-email-replies-not-set-up">
              Email replies aren't set up on this server. Ask your administrator.
            </p>
          )}
          {failed && <p className="text-xs text-destructive">{SAVE_FAILED}</p>}
        </div>
        <Switch
          id={`email-the-nest-${nestId}`}
          checked={on}
          onCheckedChange={(v) => void change(v)}
          disabled={!available || !canChange || saving}
          aria-label="Email the nest"
        />
      </div>
      {available && on && limits && (
        <>
          <div className="divide-y rounded-md border text-xs text-muted-foreground">
            <div className="flex justify-between px-3 py-2">
              <span>Email answers per person, per day</span>
              <span>{limits.per_person_day}</span>
            </div>
            <div className="flex justify-between px-3 py-2">
              <span>Email answers for this nest, per day</span>
              <span>{limits.per_nest_day}</span>
            </div>
            <div className="flex justify-between px-3 py-2">
              <span>{name} questions per person, per day (all surfaces)</span>
              <span>{limits.asks_per_person_day}</span>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">Limits are set by the server and reset at 00:00 UTC.</p>
        </>
      )}
    </div>
  );
}
