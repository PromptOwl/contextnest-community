/**
 * NestEmailSwitch — "Emails about this nest" in the Connect modal (Email a
 * nest, PRD D17): every member turns the nest's emails off and back on here,
 * including after following an email's unsubscribe link. Reads and writes
 * GET/PUT /nests/:id/email/me (MCP twin: context_nest_email). Rendered only
 * for a signed-in person on a server that can send email.
 */
import { useEffect, useState } from "react";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import * as api from "../lib/api";

export function NestEmailSwitch({ nestId }: { nestId: string }) {
  const [subscribed, setSubscribed] = useState<boolean | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .getNestEmailMe(nestId)
      .then((r) => !cancelled && setSubscribed(r.subscribed))
      .catch(() => !cancelled && setSubscribed(null));
    return () => {
      cancelled = true;
    };
  }, [nestId]);

  const change = async (next: boolean) => {
    const before = subscribed;
    setSubscribed(next);
    setSaving(true);
    setError(null);
    try {
      setSubscribed((await api.setNestEmailMe(nestId, next)).subscribed);
    } catch (err: any) {
      setSubscribed(before);
      setError(err?.message || "Couldn't save. Try again.");
    } finally {
      setSaving(false);
    }
  };

  if (subscribed === null) return null;
  return (
    <div className="space-y-1 rounded-lg border px-3 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={`nest-email-${nestId}`} className="text-sm font-medium">
          Emails about this nest
        </Label>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          {subscribed ? "On" : "Off"}
          <Switch id={`nest-email-${nestId}`} checked={subscribed} onCheckedChange={change} disabled={saving} />
        </div>
      </div>
      <p className="text-xs text-muted-foreground">When you're added to it, and what is for you there.</p>
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}
