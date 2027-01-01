/**
 * The app's side of the email gate (prd-s4 §5, §6), for a signed-in person:
 *
 * - "I'm here": while the app is visible and focused, POST /me/seen at once
 *   (on focus and visibilitychange) and every 60 s, so "needs you" emails wait
 *   while the person is in the app.
 * - The browser's time zone: on load, PATCH /me/email-settings with the
 *   canonical zone and source "browser", but only when the stored source isn't
 *   "manual", the zone differs, and it wouldn't replace a real zone with UTC
 *   or Etc/*, which privacy browsers report.
 */
import { useEffect } from "react";
import * as api from "../lib/api";
import { currentZoneName } from "../../../src/shared/time-zones";

const SEEN_EVERY_MS = 60_000;

/** The zone to report, or null when nothing should be sent. Chrome still says
 *  "Asia/Calcutta" where the server stores "Asia/Kolkata": the same zone. */
export function browserZoneUpdate(stored: api.EmailSettings, reported: string): string | null {
  const browserZone = currentZoneName(reported);
  if (!browserZone || stored.time_zone_source === "manual") return null;
  if (stored.time_zone === browserZone) return null;
  const vague = browserZone === "UTC" || browserZone.startsWith("Etc/");
  const real = !!stored.time_zone && stored.time_zone !== "UTC" && !stored.time_zone.startsWith("Etc/");
  if (vague && real) return null;
  return browserZone;
}

export function useEmailPresence(active: boolean) {
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    const browserZone = new Intl.DateTimeFormat(undefined, {}).resolvedOptions().timeZone;
    api
      .getEmailSettings()
      .then((stored) => {
        const zone = cancelled ? null : browserZoneUpdate(stored, browserZone);
        if (zone) return api.updateEmailSettings({ time_zone: zone, source: "browser" });
      })
      .catch(() => undefined);

    const here = () => document.visibilityState === "visible" && document.hasFocus();
    const seen = () => {
      if (here()) void api.postSeen().catch(() => undefined);
    };
    seen();
    const timer = window.setInterval(seen, SEEN_EVERY_MS);
    window.addEventListener("focus", seen);
    document.addEventListener("visibilitychange", seen);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", seen);
      document.removeEventListener("visibilitychange", seen);
    };
  }, [active]);
}
