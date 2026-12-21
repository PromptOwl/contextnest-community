/**
 * "Keep this nest current" (PO-1558): one screen that sets up a
 * metacognition agent from plain answers — what to keep current, what to
 * read, how often. It reuses three backends in order: an agent document
 * (its approved text is the instructions, submitted for review as the
 * nest's rules require), the metacognition settings, and a schedule.
 * The logic lives here, apart from the component, so it can be tested.
 */
import type { MetacognitionAgentConfig, ScheduleTiming } from "./api";
import { EMPTY_NOTIFY, PRESETS, toNotifyConfig, type Effort } from "./metacognition-form";

export type Cadence = "off" | "hourly" | "daily" | "weekly";

/** The schedule backend repeats every N minutes from the first run. */
export const CADENCE_MINUTES: Record<Exclude<Cadence, "off">, number> = { hourly: 60, daily: 1440, weekly: 10080 };

export const CADENCE_LABEL: Record<Cadence, string> = {
  off: "Only when I run it",
  hourly: "Every hour",
  daily: "Every day",
  weekly: "Every week",
};

export function cadenceOf(everyMinutes: number | null | undefined): Cadence | "custom" {
  if (everyMinutes == null) return "off";
  const hit = (Object.keys(CADENCE_MINUTES) as Array<Exclude<Cadence, "off">>).find((c) => CADENCE_MINUTES[c] === everyMinutes);
  return hit ?? "custom";
}

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export interface KeepCurrentInput {
  name: string;
  /** Plain words; they become the agent document's text. */
  instructions: string;
  readAll: boolean;
  read: string[];
  /** Propose edits where it reads; off = comments only. */
  suggestEdits: boolean;
  cadence: Cadence;
  /** "HH:MM" for daily and weekly runs, in the viewer's time zone. */
  time: string;
  /** 0 = Sunday … 6 = Saturday, for weekly runs. */
  weekday: number;
  effort: Effort;
  /** Dollars a month, as typed; "" = no limit (EX-8). */
  costLimit: string;
}

/** A typed monthly limit: a number of dollars, null for none, or "invalid". */
export function parseCostLimit(s: string): number | null | "invalid" {
  const t = s.trim().replace(/^\$/, "");
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) && n > 0 && n <= 10_000 ? Math.round(n * 100) / 100 : "invalid";
}

/**
 * Daily and weekly runs happen at a time of day in the viewer's zone, so
 * "Mondays 8:00" stays 8:00 across a daylight-saving change. Hourly repeats.
 */
export function scheduleTiming(cadence: Exclude<Cadence, "off">, time: string, weekday: number, timeZone?: string): ScheduleTiming {
  if (cadence === "hourly") return { every_minutes: CADENCE_MINUTES.hourly, at_time: null, weekday: null, time_zone: null };
  return {
    every_minutes: CADENCE_MINUTES[cadence],
    at_time: time,
    weekday: cadence === "weekly" ? weekday : null,
    time_zone: timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
}

export interface KeepCurrentOps {
  createAgentDoc: (title: string, content: string) => Promise<{ id: string; status: string }>;
  updateAgentDoc: (id: string, content: string) => Promise<{ status: string }>;
  submitForReview: (id: string) => Promise<void>;
  saveConfig: (id: string, config: MetacognitionAgentConfig & { enabled: boolean }) => Promise<void>;
  createSchedule: (id: string, timing: ScheduleTiming) => Promise<void>;
}

/** draft = not sent for review (submitting failed); rejected = a reviewer said no. */
export type InstructionsState = "approved" | "in_review" | "draft" | "rejected";

/** A new version that is not live yet: the server leaves it a draft when review is on. */
const needsReview = (status: string) => status === "draft" || status === "rejected";

/** The document status, as the screen tells it. */
export function instructionsStateOf(status: string | undefined): InstructionsState {
  if (status === "approved" || status === "published") return "approved";
  if (status === "draft" || status === "rejected") return status;
  return "in_review";
}

export function keepCurrentConfig(input: KeepCurrentInput): MetacognitionAgentConfig & { enabled: boolean } {
  return {
    enabled: true,
    persona: { name: input.name.trim().slice(0, 60), avatar: null },
    scope: { read: input.readAll ? [] : [...input.read], propose: input.suggestEdits ? ["*"] : [] },
    caps: { ...PRESETS[input.effort] },
    feeds: [],
    mcp_servers: [],
    model: null,
    notify: toNotifyConfig(EMPTY_NOTIFY),
    cost_limit_usd: (() => {
      const c = parseCostLimit(input.costLimit);
      return c === "invalid" ? null : c;
    })(),
  };
}

/**
 * Once the document exists, a later failure does not throw: it comes back as
 * `problem` with the node id, so the screen moves to the agent and a retry
 * never makes a second document.
 */
export async function setUpKeepCurrent(
  ops: KeepCurrentOps,
  input: KeepCurrentInput,
): Promise<{ nodeId: string; instructions: InstructionsState; problem: string | null }> {
  const name = input.name.trim();
  const text = input.instructions.trim();
  if (!name) throw new Error("Give the agent a name.");
  if (!text) throw new Error("Say what it should keep current: the instructions are empty.");
  if (parseCostLimit(input.costLimit) === "invalid") throw new Error("The monthly limit must be a number of dollars from 0.01 to 10000, or empty for no limit.");
  const doc = await ops.createAgentDoc(name, text);
  let instructions = instructionsStateOf(doc.status);
  try {
    if (needsReview(doc.status)) {
      await ops.submitForReview(doc.id);
      instructions = "in_review";
    }
    await ops.saveConfig(doc.id, keepCurrentConfig({ ...input, name }));
    if (input.cadence !== "off") await ops.createSchedule(doc.id, scheduleTiming(input.cadence, input.time, input.weekday));
  } catch (e) {
    const why = e instanceof Error ? e.message : "unknown error";
    return { nodeId: doc.id, instructions, problem: `The agent was created, but the set-up did not finish (${why}). Open More settings to finish it.` };
  }
  return { nodeId: doc.id, instructions, problem: null };
}

/** New instructions: saved, then submitted. The approved text runs until they are approved. */
export async function changeInstructions(ops: KeepCurrentOps, nodeId: string, content: string): Promise<InstructionsState> {
  const text = content.trim();
  if (!text) throw new Error("The instructions are empty.");
  const r = await ops.updateAgentDoc(nodeId, text);
  if (needsReview(r.status)) {
    await ops.submitForReview(nodeId);
    return "in_review";
  }
  return r.status === "pending_review" ? "in_review" : "approved";
}

export interface StatusInput {
  instructions: InstructionsState;
  /** An earlier version was approved, so that one runs meanwhile. */
  hasApproved: boolean;
  reviewers: string[];
  schedule: { every_minutes: number; enabled: boolean; next_due_at: string | null } | null;
  lastRun: { status: string; skipped?: string | null } | null;
  /** The monthly cost limit in dollars; null = none. */
  costLimit?: number | null;
  /** The viewer's IANA time zone; the browser's when left out. */
  timeZone?: string;
  locale?: string;
}

export function nextRunText(iso: string, timeZone?: string, locale = "en-US"): string {
  const tz = timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const when = new Intl.DateTimeFormat(locale, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: tz }).format(new Date(iso));
  return `${when} (your time, ${tz})`;
}

/** What the screen says about the agent, one sentence a line. */
export function statusLines(s: StatusInput): string[] {
  const out: string[] = [];
  const by = s.reviewers.length ? s.reviewers.join(", ") : "the nest owner";
  const meanwhile = s.hasApproved ? "The published instructions run until then." : "Scheduled runs are skipped until then.";
  if (s.instructions === "in_review") {
    out.push(
      s.hasApproved
        ? `The new instructions wait for ${by} to publish them. ${meanwhile}`
        : `Waiting for ${by} to publish the instructions. ${meanwhile}`,
    );
  } else if (s.instructions === "draft") {
    out.push(`The instructions are not sent for review yet. Select Send for review. ${meanwhile}`);
  } else if (s.instructions === "rejected") {
    out.push(`A reviewer rejected the latest instructions. Change them and save to send them again. ${meanwhile}`);
  }
  if (!s.schedule) out.push("Not scheduled. It runs only when you select Run now.");
  else if (!s.schedule.enabled) out.push("Paused. It does not run and costs nothing until you resume it.");
  else if (s.schedule.next_due_at) out.push(`Next run: ${nextRunText(s.schedule.next_due_at, s.timeZone, s.locale)}`);
  if (s.lastRun?.skipped) out.push(`Last run skipped: ${s.lastRun.skipped}`);
  if (s.costLimit) out.push(`It stops when it has cost $${s.costLimit.toFixed(2)} in a calendar month (UTC), and tells you once.`);
  return out;
}
