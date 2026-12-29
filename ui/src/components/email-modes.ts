/**
 * The four email modes and their words (Email a nest, prd-s4 §7.4): one list
 * for Your Account's Email row and the Connect modal's "Emails about this
 * nest" select. The times are the policy file's defaults
 * (src/notify/email-policy.default.json).
 */
import type { EmailMode } from "../lib/api";

export const EMAIL_MODES: Array<{ mode: EmailMode; label: string; short: string; detail: string }> = [
  {
    mode: "digest",
    label: "Morning digest (recommended).",
    short: "Morning digest",
    detail: "One email each weekday at 8:00, plus a short email when something needs you and you're not in the app.",
  },
  { mode: "digest_twice", label: "Morning and afternoon.", short: "Morning and afternoon", detail: "Digests at 8:00 and 14:00." },
  {
    mode: "now",
    label: "As things need me.",
    short: "As things need me",
    detail: "Grouped every 15 minutes during the day. The rest comes in the morning.",
  },
  { mode: "off", label: "Off.", short: "Off", detail: "Only the in-app inbox. You'll still get answers to questions you email." },
];

export const EMAIL_LIMITS_LINE = "Never more than 3 emails a day, none 7 pm–7 am or at weekends.";
export const SAVE_FAILED = "Couldn't save. Try again.";

export const modeShort = (mode: EmailMode) => EMAIL_MODES.find((m) => m.mode === mode)?.short ?? "Morning digest";
