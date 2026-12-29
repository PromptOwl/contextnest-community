/**
 * Time-of-day schedules (PO-1558 EX-1, EX-9): "Mondays 8:00 in my time zone".
 * The next run is the next wall-clock match in the schedule's IANA zone, so a
 * daylight-saving change keeps it at 8:00 local. Intl only, no dependency.
 */

export interface TimeOfDay {
  /** "HH:MM", 24-hour. */
  at_time: string;
  /** 0 = Sunday … 6 = Saturday; null = every day. */
  weekday: number | null;
  time_zone: string;
}

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isTimeOfDay(v: string): boolean {
  return TIME_RE.test(v);
}

export function isTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Wall-clock parts of an instant in a zone (shared with the email gate's local days and slots). */
export function partsIn(ms: number, tz: string) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    })
      .formatToParts(new Date(ms))
      .map((x) => [x.type, Number(x.value)]),
  ) as Record<string, number>;
  return p;
}

/** The zone's offset from UTC at an instant, in ms. */
function offsetAt(ms: number, tz: string): number {
  const p = partsIn(ms, tz);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}

/** The instant a local wall-clock time happens in a zone (a time in a DST gap lands just after it). */
export function instantOf(y: number, m: number, d: number, hh: number, mm: number, tz: string): number {
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const first = guess - offsetAt(guess, tz);
  const at = guess - offsetAt(first, tz);
  // No such wall-clock time (spring forward): `first` is the shifted time just after the gap.
  const p = partsIn(at, tz);
  return p.hour === hh && p.minute === mm ? at : first;
}

export interface DueFields {
  every_minutes: number;
  last_run_at: string | null;
  updated_at: string;
  at_time: string | null;
  weekday: number | null;
  time_zone: string | null;
}

/**
 * When the schedule next fires. Interval: every N minutes from the last run,
 * at once if it never ran. Time of day: the next match after the row last
 * changed (each firing and each edit stamps updated_at). A new, edited or resumed
 * "Mondays 8:00" waits for the next Monday; after downtime, a missed run fires once, late.
 */
export function nextDueMs(s: DueFields, now: number): number {
  if (s.at_time && s.time_zone) {
    const base = Date.parse(s.updated_at);
    return nextAt({ at_time: s.at_time, weekday: s.weekday ?? null, time_zone: s.time_zone }, Number.isNaN(base) ? now : base);
  }
  const last = s.last_run_at ? Date.parse(s.last_run_at) : NaN;
  return Number.isNaN(last) ? now : last + s.every_minutes * 60_000;
}

/** The first matching wall-clock time strictly after `afterMs`. */
export function nextAt(t: TimeOfDay, afterMs: number): number {
  const [, hh, mm] = TIME_RE.exec(t.at_time)!.map(Number);
  const p = partsIn(afterMs, t.time_zone);
  for (let i = 0; i <= 8; i++) {
    // Calendar arithmetic in UTC: only the y/m/d and weekday of the local date matter.
    const day = new Date(Date.UTC(p.year, p.month - 1, p.day + i));
    if (t.weekday !== null && day.getUTCDay() !== t.weekday) continue;
    const at = instantOf(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), hh, mm, t.time_zone);
    if (at > afterMs) return at;
  }
  throw new Error("unreachable: a weekday matches within 8 days");
}
