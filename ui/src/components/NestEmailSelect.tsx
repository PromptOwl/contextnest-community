/**
 * NestEmailSelect — "Emails about this nest" in the Connect modal (Email a
 * nest, prd-s4 §7.4): use the account setting, or one of the four modes for
 * this nest only. Every member can change it here, including after following
 * an email's unsubscribe link. Reads and writes GET/PUT /nests/:id/email/me
 * (MCP twin: context_nest_email); the account mode comes from
 * GET /me/email-settings. Rendered only for a signed-in person on a server
 * that can send email.
 */
import { useEffect, useState } from "react";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import * as api from "../lib/api";
import { EMAIL_MODES, SAVE_FAILED, modeShort } from "./email-modes";

export function NestEmailSelect({ nestId }: { nestId: string }) {
  const [mode, setMode] = useState<api.NestEmailMode | null>(null);
  const [account, setAccount] = useState<api.EmailMode>("digest");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .getNestEmailMe(nestId)
      .then((r) => !cancelled && setMode(r.mode))
      .catch(() => !cancelled && setMode(null));
    api
      .getEmailSettings()
      .then((s) => !cancelled && setAccount(s.mode))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [nestId]);

  const change = async (next: api.NestEmailMode) => {
    const before = mode;
    setMode(next);
    setSaving(true);
    setError(null);
    try {
      setMode((await api.setNestEmailMe(nestId, next)).mode);
    } catch {
      setMode(before);
      setError(SAVE_FAILED);
    } finally {
      setSaving(false);
    }
  };

  if (mode === null) return null;
  return (
    <div className="space-y-1 border-t pt-3" data-testid="nest-email-select">
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor={`nest-email-${nestId}`} className="text-sm font-semibold">
          Emails about this nest
        </Label>
        <Select value={mode} onValueChange={(v) => void change(v as api.NestEmailMode)} disabled={saving}>
          <SelectTrigger id={`nest-email-${nestId}`} className="h-9 w-auto min-w-72 max-w-[24rem] gap-2 whitespace-nowrap">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="inherit">Use my account setting ({modeShort(account)})</SelectItem>
            {EMAIL_MODES.map((m) => (
              <SelectItem key={m.mode} value={m.mode}>
                {m.short}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}
