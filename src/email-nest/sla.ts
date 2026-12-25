/**
 * Service desk response targets (ticket "Service desk back end", settled
 * decisions): one target for every priority, counted in business hours,
 * Monday to Friday 9:00–18:00 US Eastern. First reply 4 business hours, next
 * reply 1 business day (9 business hours). Waiting on customer pauses the
 * clock (the service keeps the minutes that were left).
 *
 * Pure: no database, no clock of its own. Times are epoch milliseconds.
 */

export const SLA_TIME_ZONE = "America/New_York";
export const SLA_DAY_START = 9 * 60;
export const SLA_DAY_END = 18 * 60;
/** A business day, in business minutes. */
export const SLA_DAY_MINUTES = SLA_DAY_END - SLA_DAY_START;
export const DEFAULT_FIRST_REPLY_MINUTES = 4 * 60;
export const DEFAULT_NEXT_REPLY_MINUTES = SLA_DAY_MINUTES;
/** "At risk": less than this many business minutes left. */
export const SLA_AT_RISK_MINUTES = 60;

const MIN = 60_000;
const fmt = new Intl.DateTimeFormat("en-US", {
  timeZone: SLA_TIME_ZONE,
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** Weekday (0 = Sunday) and minute of the day, on the SLA clock. */
function local(ms: number): { dow: number; minute: number } {
  const parts = fmt.formatToParts(new Date(ms));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const dow = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday"));
  return { dow, minute: Number(get("hour")) * 60 + Number(get("minute")) };
}

const businessDay = (dow: number) => dow >= 1 && dow <= 5;

/** The next moment business hours are open, at or after `ms` (whole minutes). */
function nextOpen(ms: number): number {
  let t = Math.ceil(ms / MIN) * MIN;
  for (let i = 0; i < 14; i++) {
    const { dow, minute } = local(t);
    if (businessDay(dow) && minute >= SLA_DAY_START && minute < SLA_DAY_END) return t;
    // Jump to the next 9:00; a DST change lands an hour off, so correct once.
    const ahead = minute < SLA_DAY_START ? SLA_DAY_START - minute : 1440 - minute + SLA_DAY_START;
    t += ahead * MIN;
    const after = local(t).minute;
    if (after !== SLA_DAY_START) t += (SLA_DAY_START - after) * MIN;
  }
  return t;
}

/** `start` plus `minutes` business minutes. */
export function addBusinessMinutes(start: number, minutes: number): number {
  let t = nextOpen(start);
  let left = Math.max(0, Math.round(minutes));
  for (let guard = 0; guard < 4000; guard++) {
    const room = SLA_DAY_END - local(t).minute;
    if (left <= room) return t + left * MIN;
    left -= room;
    t = nextOpen(t + room * MIN);
  }
  return t;
}

/** Business minutes from `a` to `b` (0 when b is not after a). */
export function businessMinutesBetween(a: number, b: number): number {
  if (b <= a) return 0;
  let t = nextOpen(a);
  let total = 0;
  for (let guard = 0; guard < 4000 && t < b; guard++) {
    const room = SLA_DAY_END - local(t).minute;
    const end = t + room * MIN;
    if (b <= end) return total + Math.round((b - t) / MIN);
    total += room;
    t = nextOpen(end);
  }
  return total;
}

export type SlaState = "over" | "at_risk" | "on_time" | "paused" | "none";

/** Where a request stands against its target at `now`. */
export function slaState(dueAt: string | null, paused: boolean, now: number): SlaState {
  if (paused) return "paused";
  if (!dueAt) return "none";
  const due = Date.parse(dueAt);
  if (!Number.isFinite(due)) return "none";
  if (now >= due) return "over";
  return businessMinutesBetween(now, due) < SLA_AT_RISK_MINUTES ? "at_risk" : "on_time";
}
