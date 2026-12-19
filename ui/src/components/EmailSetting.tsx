/**
 * EmailSetting — Your Account's "Email" row (Email a nest, prd-s4 §7.4): how
 * often ContextNest emails you. Choosing a mode saves at once and the row
 * says "Saved."; a failure puts the choice back and says "Couldn't save. Try
 * again." Picking a time zone here is a manual choice (source manual), which
 * the browser's own zone never replaces (useEmailPresence).
 * GET/PATCH /me/email-settings; MCP twin: context_email_settings.
 */
import { useEffect, useMemo, useState } from "react";
import { Check } from "lucide-react";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import * as api from "../lib/api";
import { EMAIL_LIMITS_LINE, EMAIL_MODES, SAVE_FAILED } from "./email-modes";
import { currentZoneNames } from "../../../src/shared/time-zones";

/**
 * Every IANA zone the browser knows (Intl.supportedValuesOf, typed here for
 * older lib targets), under its current name: the browser lists
 * "Asia/Calcutta", the server stores "Asia/Kolkata" (EX-301).
 */
export function allZones(current: string): string[] {
  const supported = (Intl as unknown as { supportedValuesOf?: (key: "timeZone") => string[] }).supportedValuesOf;
  const list = currentZoneNames(typeof supported === "function" ? supported("timeZone") : []);
  return list.includes(current) ? list : [current, ...list];
}

export function EmailSetting() {
  const [s, setS] = useState<api.EmailSettings | null>(null);
  const [status, setStatus] = useState<"idle" | "saved" | "failed">("idle");
  const [choosingZone, setChoosingZone] = useState(false);

  useEffect(() => {
    let cancelled = false;
    api
      .getEmailSettings()
      .then((r) => !cancelled && setS(r))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const zones = useMemo(() => (choosingZone && s ? allZones(s.effective_zone) : []), [choosingZone, s]);

  const save = async (patch: { mode?: api.EmailMode; time_zone?: string; source?: "manual" }) => {
    if (!s) return;
    const before = s;
    setS({ ...s, ...(patch.mode ? { mode: patch.mode } : {}), ...(patch.time_zone ? { time_zone: patch.time_zone, effective_zone: patch.time_zone, time_zone_source: "manual" } : {}) });
    setStatus("idle");
    try {
      setS(await api.updateEmailSettings(patch));
      setStatus("saved");
    } catch {
      setS(before);
      setStatus("failed");
    }
  };

  if (!s) return null;
  return (
    <div className="border-b border-border py-5" data-testid="email-setting">
      <div className="flex items-center gap-2 text-sm font-medium">
        Email
        {status === "saved" && (
          <span className="flex items-center gap-1 text-xs font-normal text-muted-foreground" data-testid="email-setting-saved">
            <Check className="h-3 w-3" aria-hidden />
            Saved.
          </span>
        )}
      </div>
      <div role="radiogroup" aria-label="Email" className="mt-3 space-y-3 pl-3">
        {EMAIL_MODES.map((m) => (
          <label key={m.mode} className="flex cursor-pointer items-start gap-3">
            <input
              type="radio"
              name="email-mode"
              value={m.mode}
              checked={s.mode === m.mode}
              onChange={() => void save({ mode: m.mode })}
              className="mt-1 h-4 w-4 accent-primary"
              data-testid={`email-mode-${m.mode}`}
            />
            <span className="space-y-0.5">
              <span className="block text-sm">{m.label}</span>
              <span className="block text-xs text-muted-foreground">{m.detail}</span>
            </span>
          </label>
        ))}
      </div>
      {status === "failed" && <p className="mt-3 pl-3 text-xs text-destructive">{SAVE_FAILED}</p>}
      <div className="mt-4 space-y-1.5 pl-3 text-xs text-muted-foreground">
        {choosingZone ? (
          <div className="flex items-center gap-2">
            <span>Time zone</span>
            <Select
              value={s.effective_zone}
              onValueChange={(zone) => {
                setChoosingZone(false);
                void save({ time_zone: zone, source: "manual" });
              }}
            >
              <SelectTrigger className="h-8 w-64" aria-label="Time zone">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {zones.map((z) => (
                  <SelectItem key={z} value={z}>
                    {z}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : s.time_zone ? (
          <p>
            Times are in your time zone: <span className="text-foreground">{s.time_zone}</span> (
            <button type="button" className="underline text-primary" onClick={() => setChoosingZone(true)}>
              Change
            </button>
            ).
          </p>
        ) : (
          <p>
            Times are in <span className="text-foreground">{s.effective_zone}</span> until we know your time zone (
            <button type="button" className="underline text-primary" onClick={() => setChoosingZone(true)}>
              Change
            </button>
            ).
          </p>
        )}
        <p>{EMAIL_LIMITS_LINE}</p>
      </div>
    </div>
  );
}
