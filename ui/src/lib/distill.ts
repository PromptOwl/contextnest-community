/**
 * The pure logic of the Distill page. React-free, so it has unit tests in the
 * node-only vitest setup of this repository.
 *
 * The page reads its state from the URL once, then removes it: a link from the
 * welcome screen carries the nest, and the return from GitHub carries the form
 * values too. The nest is `into`, not `nest`: the app reads `?nest=` on any
 * path as a link that opens the nest (lib/nest-url.ts).
 */

export interface DistillReturn {
  into: string | null;
  /**
   * The page tab to open: "schedules", or null for the Distill tab. In the
   * address it is `section`: the app removes a `view` parameter from every address.
   */
  section: string | null;
  source: string | null;
  repo: string;
  ref: string;
  /** The provider that the person connected a moment ago. */
  connected: string | null;
  connectError: string | null;
  /** The query without the parameters above. */
  clean: string;
}

const PARAMS = ["into", "section", "source", "repo", "ref", "connected", "connect_error"] as const;

export function readDistillReturn(search: string): DistillReturn {
  const p = new URLSearchParams(search);
  const out = {
    into: p.get("into"),
    section: p.get("section"),
    source: p.get("source"),
    repo: p.get("repo") ?? "",
    ref: p.get("ref") ?? "",
    connected: p.get("connected"),
    connectError: p.get("connect_error"),
  };
  for (const name of PARAMS) p.delete(name);
  const rest = p.toString();
  return { ...out, clean: rest ? `?${rest}` : "" };
}

/** The page address that brings the form values back after a connect. */
export function distillPath(values: { into?: string | null; section?: string; source?: string; repo?: string; ref?: string }): string {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(values)) if (v) p.set(k, v);
  const q = p.toString();
  return q ? `/distill?${q}` : "/distill";
}

/** `owner/repo` of the forms that the server accepts (src/distill/sources/github.ts). Other text comes back as it is, for the search. */
export function repoName(input: string): string {
  const text = input.trim();
  const m = /^(?:https?:\/\/(?:www\.)?github\.com\/|(?:www\.)?github\.com\/|git@github\.com:)([^/\s?#]+)\/([^/\s?#]+)/i.exec(text);
  return m ? `${m[1]}/${m[2]!.replace(/\.git$/, "")}` : text;
}

/** The name of each provider of src/connections/providers.ts, for messages. */
export const PROVIDER_NAMES: Record<string, string> = { github: "GitHub", google: "Google Drive" };

/** The provider of a source tab: the connect link of that tab names the tab as `source`. */
export const providerOfSource = (source: string | null) => (source === "gdrive" ? "google" : "github");

/** The text for each `connect_error` code of the server (src/connections/routes.ts). */
const CONNECT_ERRORS: Record<string, (name: string) => string> = {
  session: (n) => `Your session ended before ${n} returned. Sign in and connect again.`,
  state: () => "That connect link expired or started in a different browser. Connect again from this page.",
  denied: (n) => `You cancelled on ${n}. Nothing was connected.`,
  oauth: (n) => `${n} did not complete the sign-in, or did not give read access. Connect again.`,
  no_installation: () => "GitHub shows no installation of the app for your account. If your organization must approve the app, connect again after the approval.",
  not_configured: (n) => `${n} is not set up on this server. Ask a server admin.`,
  base_url: (n) => `The public base URL of this server is not the address that you opened, or ${n} cannot return to it. Ask a server admin to correct it in Server settings.`,
  rate_limited: () => "Too many connect attempts. Try again in an hour.",
};

export function connectErrorText(code: string, provider = "github"): string {
  return CONNECT_ERRORS[code]?.(PROVIDER_NAMES[provider] ?? "the provider") ?? "The connection was not completed. Connect again.";
}

export interface WritableNest {
  id: string;
  name: string;
}

/** The nests that the person may distill into. */
export function writableNests(nests: Array<{ id: string; name: string; permission?: string; is_owner?: boolean; archived_at?: string | null }> | undefined): WritableNest[] {
  return (nests ?? [])
    .filter((n) => !n.archived_at && (n.is_owner || ["write", "admin", "owner"].includes(n.permission ?? "")))
    .map((n) => ({ id: n.id, name: n.name }));
}

/** The nest picker value for "Create a new nest". A nest id is a UUID, so it never equals this. */
export const NEW_NEST = "new";

/**
 * The chosen nest, when the person may still write to it. Else a new nest,
 * when the person may create one. Else the only nest there is.
 */
export function pickNest(chosen: string | null, nests: WritableNest[], canCreate = false): string | null {
  if (chosen && nests.some((n) => n.id === chosen)) return chosen;
  if (canCreate) return NEW_NEST;
  return nests.length === 1 ? nests[0]!.id : null;
}

/** Nest names are unique for each owner, compared as slugs (src/nests/service.ts). */
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/** The last part of a URL path ("acme/widgets.git" → "widgets"), else the host. */
function lastUrlPart(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname.split("/").filter(Boolean).pop()?.replace(/\.git$/, "") || u.hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/**
 * The name of the nest that a distill creates: the repository, the site or
 * the MCP text (the last part of a URL in it), cut at a whole word, with
 * " 2", " 3"… when a nest in `taken` has that name.
 */
export function newNestName(source: { kind: string } & Record<string, unknown>, taken: string[]): string {
  const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  let raw = "";
  if (source.kind === "github") raw = repoName(text(source.repo)).split("/").filter(Boolean).pop() ?? "";
  else if (source.kind === "gdrive") raw = text(source.name);
  else if (source.kind === "site") {
    try {
      raw = new URL(text(source.url)).hostname.replace(/^www\./, "");
    } catch {
      raw = text(source.url);
    }
  } else {
    const what = text(source.what);
    const url = /https?:\/\/[^\s"'<>)]+/.exec(what)?.[0];
    raw = url ? lastUrlPart(url) : what;
  }
  const flat = raw.replace(/\s+/g, " ").trim();
  // At most 60 characters, cut after a whole word when there is one.
  const head = flat.slice(0, 61);
  const base = (flat.length <= 60 ? flat : /\s/.test(head) ? head.replace(/\s+\S*$/, "") : flat.slice(0, 60)).trim() || "Distill";
  const used = new Set(taken.map(slug));
  for (let i = 1; ; i++) {
    const name = i === 1 ? base : `${base} ${i}`;
    if (!used.has(slug(name))) return name;
  }
}

// ─── schedules ───────────────────────────────────────────────────────────────

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

/** The Repeat fields of the distill form. */
export interface RepeatForm {
  /** Every few hours, each day at a time, or one day each week at a time. */
  kind: "hours" | "day" | "week";
  hours: number;
  /** "HH:MM", 24-hour. */
  time: string;
  /** 0 = Sunday. */
  weekday: number;
}

export type ScheduleTiming = { every_minutes: number } | { at_time: string; time_zone: string; weekday: number | null };

/** The timing of POST /distill/schedules (src/distill/schedules.ts). */
export function repeatTiming(f: RepeatForm, timeZone: string): ScheduleTiming {
  if (f.kind === "hours") return { every_minutes: Math.round(f.hours * 60) };
  return { at_time: f.time, time_zone: timeZone, weekday: f.kind === "week" ? f.weekday : null };
}

/** "Every 6 hours", "Every day at 09:00 (Europe/London)", "Every Monday at 09:00 (…)". */
export function describeTiming(s: { every_minutes: number | null; at_time: string | null; weekday: number | null; time_zone: string | null }): string {
  if (s.at_time) return `${s.weekday === null ? "Every day" : `Every ${WEEKDAYS[s.weekday] ?? "week"}`} at ${s.at_time} (${s.time_zone})`;
  const m = s.every_minutes ?? 0;
  if (m % 60) return `Every ${m} minutes`;
  return m === 60 ? "Every hour" : `Every ${m / 60} hours`;
}

/** The last run of a schedule, in a few words. */
export function lastRunText(s: { last_error: string | null; last_success_at: string | null; last_drafts: number | null; enabled: boolean; failures: number }): string {
  if (s.last_error) return !s.enabled && s.failures >= 3 ? `Paused after ${s.failures} failed runs: ${s.last_error}` : `Last run failed: ${s.last_error}`;
  if (!s.last_success_at) return "Not run yet.";
  const n = s.last_drafts ?? 0;
  return n ? `Last run: ${n} draft${n === 1 ? "" : "s"}.` : "Last run: nothing new.";
}

/** The filter of the Schedules tab. */
export type ScheduleFilter = "active" | "inactive" | "deleted" | "all";

export const SCHEDULE_FILTERS: Array<{ value: ScheduleFilter; label: string }> = [
  { value: "active", label: "Active" },
  { value: "inactive", label: "Inactive" },
  { value: "deleted", label: "Deleted" },
  { value: "all", label: "All" },
];

/** The schedules that a filter shows. "All" leaves out none. */
export function filterSchedules<T extends { status: "active" | "inactive" | "deleted" }>(list: T[], filter: ScheduleFilter): T[] {
  return filter === "all" ? list : list.filter((s) => s.status === filter);
}

/** How many schedules each filter shows. */
export function scheduleCounts(list: Array<{ status: "active" | "inactive" | "deleted" }>): Record<ScheduleFilter, number> {
  const out: Record<ScheduleFilter, number> = { active: 0, inactive: 0, deleted: 0, all: list.length };
  for (const s of list) out[s.status]++;
  return out;
}

/** The Repeat fields that show a saved schedule, for its Edit dialog. */
export function repeatFormOf(s: { every_minutes: number | null; at_time: string | null; weekday: number | null }): RepeatForm {
  if (!s.at_time) return { kind: "hours", hours: Math.max(1, Math.round((s.every_minutes ?? 1440) / 60)), time: "09:00", weekday: 1 };
  return { kind: s.weekday === null ? "day" : "week", hours: 24, time: s.at_time, weekday: s.weekday ?? 1 };
}

/** One run of a schedule, in a few words. */
export function runResultText(j: { status: string; nodes: unknown[]; error: string | null }): string {
  if (j.status === "running") return "Running";
  if (j.status === "failed") return j.error ?? "Failed";
  const n = j.nodes.length;
  return n ? `${n} draft${n === 1 ? "" : "s"}` : "Nothing new";
}
