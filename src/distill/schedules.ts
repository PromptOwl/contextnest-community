/**
 * Saved distills with a schedule: a source, a nest, a name and a time, for
 * one person. A row runs every N minutes, or at a time of day in a time zone
 * (../workflow/schedule-time.ts, the same rules as the agent schedules).
 *
 * The check in this process looks for due rows every 60 seconds and starts
 * each one with startDistill(), as its owner, in server mode only. A run:
 *   - writes its drafts into distilled/<name>/<date-time>, its own folder;
 *   - reads only the sections that no earlier run sent to the model (seen_json);
 *   - with nothing new, ends as a good run with 0 drafts and no model call.
 *
 * A busy refusal (a distill of the owner still runs, the hourly limit, the
 * server cap) gives the row back, and the next check tries again. Any other
 * failure waits for the next time; the third failure in a row pauses the row.
 * An owner who can no longer edit the nest (or whose account is gone) pauses
 * the row at once: each run checks that again, not only the save.
 * Two server processes cannot start the same row: a conditional UPDATE claims it.
 *
 * Status: active (on), inactive (paused, by its owner or after 3 failures),
 * or deleted. A delete keeps the row, paused, with `deleted_at`: its owner can
 * restore it (it comes back inactive) or delete it again, for good.
 */
import { teamCredential } from "../shared/team-credential.js";
import { randomUUID } from "crypto";
import { getDb } from "../db/client.js";
import { config } from "../config.js";
import { writesAllowed } from "../auth/free-tier.js";
import { contentPermission, resolveNestAccess, type NestPermission } from "../shared/access.js";
import { distillCredential } from "../shared/model-credential.js";
import { storedEnvValues } from "../workflow/env-routes.js";
import { isTimeOfDay, isTimeZone, nextDueMs } from "../workflow/schedule-time.js";
import { WEEKDAYS } from "../shared/weekdays.js";
import { AppError, CodedError, NotFoundError, ValidationError } from "../shared/errors.js";
import { parseSource } from "./sources/index.js";
import { assertMayDistillInto, folderSlug, listDistillJobs, startDistill, TooManyRequestsError, type DistillJob, type RunOutcome, type StartDistillResult } from "./service.js";

export const MAX_SCHEDULES = 20;
/** Every row of a person, the deleted ones too: a create and delete loop stops here. */
export const MAX_SCHEDULE_ROWS = 40;
/** One hour to seven days. A person can run 3 distills an hour. */
export const MIN_EVERY = 60;
export const MAX_EVERY = 7 * 24 * 60;
export const MAX_NAME = 80;
/** Failed runs in a row before the row pauses. */
export const MAX_FAILURES = 3;
/** Section hashes kept for each row: the newest ones (about 40 KB). */
export const MAX_SEEN = 2000;

interface Row {
  id: string;
  user_id: string;
  nest_id: string;
  name: string;
  source_json: string;
  every_minutes: number | null;
  at_time: string | null;
  weekday: number | null;
  time_zone: string | null;
  enabled: number;
  last_run_at: string | null;
  last_success_at: string | null;
  last_job_id: string | null;
  last_drafts: number | null;
  last_error: string | null;
  failures: number;
  seen_json: string;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
}

export type ScheduleStatus = "active" | "inactive" | "deleted";

const statusOf = (r: Pick<Row, "enabled" | "deleted_at">): ScheduleStatus => (r.deleted_at ? "deleted" : r.enabled ? "active" : "inactive");

export interface Timing {
  every_minutes: number | null;
  at_time: string | null;
  weekday: number | null;
  time_zone: string | null;
}

const iso = (ms = Date.now()) => new Date(ms).toISOString();

const dueFields = (r: Row) => ({ ...r, every_minutes: r.every_minutes ?? MAX_EVERY });

/** `{ every_minutes }`, or `{ at_time "HH:MM", time_zone, weekday? }` (0 = Sunday, null = each day). */
export function parseTiming(b: Record<string, unknown>): Timing {
  if (b.at_time !== undefined && b.at_time !== null) {
    if (typeof b.at_time !== "string" || !isTimeOfDay(b.at_time)) throw new ValidationError('at_time must be "HH:MM" (24-hour).');
    if (typeof b.time_zone !== "string" || !isTimeZone(b.time_zone)) throw new ValidationError("time_zone must be an IANA time zone, such as Europe/London.");
    const weekday = b.weekday ?? null;
    if (weekday !== null && !(Number.isInteger(weekday) && (weekday as number) >= 0 && (weekday as number) <= 6)) {
      throw new ValidationError("weekday must be 0 (Sunday) to 6 (Saturday), or null for each day.");
    }
    return { every_minutes: null, at_time: b.at_time, weekday: weekday as number | null, time_zone: b.time_zone };
  }
  const n = Number(b.every_minutes);
  if (!Number.isInteger(n) || n < MIN_EVERY || n > MAX_EVERY) {
    throw new ValidationError(`Give every_minutes from ${MIN_EVERY} to ${MAX_EVERY}, or at_time and time_zone.`);
  }
  return { every_minutes: n, at_time: null, weekday: null, time_zone: null };
}

export function parseName(v: unknown): string {
  const name = typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]+/g, " ").trim() : "";
  if (!name) throw new ValidationError("name is required. It also names the folder of the drafts.");
  if (name.length > MAX_NAME) throw new ValidationError(`name is at most ${MAX_NAME} characters.`);
  return name;
}

/** "every 60 minutes", "every day at 09:00 (UTC)", "every Monday at 09:00 (Europe/London)". */
export const timingText = (t: Timing): string =>
  t.at_time ? `every ${t.weekday === null ? "day" : WEEKDAYS[t.weekday]} at ${t.at_time} (${t.time_zone})` : `every ${t.every_minutes} minutes`;

/** The parts of a wall-clock time in a zone (UTC when there is none). */
function wallClock(ms: number, tz: string | null): Record<string, string> {
  const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz ?? "UTC", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  return Object.fromEntries(fmt.formatToParts(new Date(ms)).map((p) => [p.type, p.value]));
}

/** distilled/<name>/<YYYY-MM-DD-HHMM>: one folder for each run, so no title of an earlier run clashes. */
export function runFolder(name: string, ms: number, tz: string | null): string {
  const p = wallClock(ms, tz);
  return `distilled/${folderSlug(name) || "schedule"}/${p.year}-${p.month}-${p.day}-${p.hour}${p.minute}`;
}

/** The checks that a schedule needs before it is saved or switched on. */
async function assertSchedulable(userId: string, nestId: string, source: unknown): Promise<void> {
  await assertMayDistillInto(nestId, userId);
  const parsed = parseSource(source);
  if (parsed.source.agentOnly) {
    throw new CodedError(400, "Only your own agent can read this source, so a schedule cannot run it. Choose a source that the server reads.", "needs_server_read");
  }
  if (!config.DISTILL_ENABLED || (!distillCredential(await storedEnvValues(nestId)) && !(await teamCredential({ userId })))) {
    throw new CodedError(409, "This server has no model key for the distill, so a schedule cannot run. Ask a server admin to set the model gateway in Server settings.", "needs_server_model");
  }
  await parsed.source.preflight?.(parsed.ref, userId);
  const problem = await parsed.source.scheduleProblem?.(parsed.ref, userId);
  if (problem) throw new CodedError(400, problem, "private_not_schedulable");
}

export interface ScheduleView extends Timing {
  id: string;
  name: string;
  nest_id: string;
  source: unknown;
  /** The text of the source, as on a job row. */
  locator: string;
  enabled: boolean;
  status: ScheduleStatus;
  /** When it was deleted, or null. */
  deleted_at: string | null;
  next_due_at: string | null;
  last_run_at: string | null;
  last_success_at: string | null;
  last_job_id: string | null;
  last_drafts: number | null;
  last_error: string | null;
  failures: number;
  created_at: string;
}

function view(r: Row, now = Date.now()): ScheduleView {
  const source = JSON.parse(r.source_json) as unknown;
  let locator = "";
  try {
    const p = parseSource(source);
    locator = p.source.locator(p.ref);
  } catch {
    /* a source that a newer rule refuses: the run says why */
  }
  return {
    id: r.id,
    name: r.name,
    nest_id: r.nest_id,
    source,
    locator,
    every_minutes: r.every_minutes,
    at_time: r.at_time,
    weekday: r.weekday,
    time_zone: r.time_zone,
    enabled: !!r.enabled,
    status: statusOf(r),
    deleted_at: r.deleted_at,
    next_due_at: statusOf(r) === "active" ? iso(Math.max(now, nextDueMs(dueFields(r), now))) : null,
    last_run_at: r.last_run_at,
    last_success_at: r.last_success_at,
    last_job_id: r.last_job_id,
    last_drafts: r.last_drafts,
    last_error: r.last_error,
    failures: r.failures,
    created_at: r.created_at,
  };
}

async function ownRowOrNull(id: string, userId: string): Promise<Row | null> {
  return ((await getDb().get("SELECT * FROM distill_schedules WHERE id = ? AND user_id = ?", [id, userId])) as Row | undefined) ?? null;
}

/**
 * Someone in the schedule's nest who is not its creator: they may see it (and
 * owners may pause it in Memory) but only the creator runs or edits it — 403,
 * not 404, since the row is visible to them.
 */
async function refuseNonCreator(id: string, userId: string): Promise<void> {
  const r = (await getDb().get("SELECT user_id, nest_id FROM distill_schedules WHERE id = ?", [id])) as { user_id: string; nest_id: string } | undefined;
  if (!r || r.user_id === userId) return;
  const perm = await resolveNestAccess(r.nest_id, userId).then(contentPermission).catch(() => null);
  if (perm && perm !== "none") throw new AppError(403, "Only the person who created this distill runs or edits it.");
}

/** Pause or resume a schedule for someone other than its creator (Memory: an owner pauses a Learn distill). */
export async function setScheduleEnabled(id: string, enabled: boolean): Promise<void> {
  await getDb().run("UPDATE distill_schedules SET enabled = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL", [enabled ? 1 : 0, iso(), id]);
}

async function ownRow(id: string, userId: string): Promise<Row> {
  const r = await ownRowOrNull(id, userId);
  if (!r) throw new NotFoundError("Schedule not found.");
  return r;
}

/** One of this person's schedules, or null when they have no such schedule. */
export async function findSchedule(id: string, userId: string): Promise<ScheduleView | null> {
  const r = await ownRowOrNull(id, userId);
  return r && view(r);
}

/** For a caller who works in one nest: a schedule into another nest is not there. */
export async function assertScheduleInNest(id: string, userId: string, nestId: string): Promise<void> {
  if ((await ownRow(id, userId)).nest_id !== nestId) throw new NotFoundError("Schedule not found.");
}

/** A schedule that writes into a nest, as the people of that nest see it. */
export interface NestScheduleView extends Timing {
  id: string;
  name: string;
  status: ScheduleStatus;
  next_due_at: string | null;
  source_kind: string;
  /** The schedule is the caller's own. */
  mine: boolean;
  /** The owner's name, for a schedule of someone else. */
  owner_name: string | null;
  /** The source, for the caller's own schedule only: another person's source can be their private repository or Drive. */
  locator: string | null;
  last_success_at: string | null;
  last_drafts: number | null;
}

/**
 * The schedules that are not deleted and write into this nest, for a person
 * who can edit it as a member (they review the drafts; `permission` is their
 * contentPermission). Others get an empty list.
 */
export async function nestSchedules(nestId: string, userId: string, permission: NestPermission): Promise<NestScheduleView[]> {
  if (permission === "none" || permission === "read") return [];
  const rows = (await getDb().all(
    `SELECT s.*, u.name AS owner_name FROM distill_schedules s LEFT JOIN users u ON u.id = s.user_id
      WHERE s.nest_id = ? AND s.deleted_at IS NULL ORDER BY s.created_at, s.id`,
    [nestId],
  )) as Array<Row & { owner_name: string | null }>;
  return rows.map((r) => {
    const v = view(r);
    const mine = r.user_id === userId;
    return {
      id: v.id,
      name: v.name,
      status: v.status,
      every_minutes: v.every_minutes,
      at_time: v.at_time,
      weekday: v.weekday,
      time_zone: v.time_zone,
      next_due_at: v.next_due_at,
      source_kind: (v.source as { kind?: string } | null)?.kind ?? "",
      mine,
      owner_name: mine ? null : r.owner_name || "Another member",
      locator: mine ? v.locator : null,
      last_success_at: v.last_success_at,
      last_drafts: v.last_drafts,
    };
  });
}

/** A deleted row can only be restored or deleted for good. */
function assertNotDeleted(r: Row): void {
  if (r.deleted_at) throw new CodedError(409, "This schedule is deleted. Restore it first.", "schedule_deleted");
}

/** Room for one more schedule that is not deleted and, for a new row, for one more row in all. */
async function assertRoom(userId: string, newRow: boolean): Promise<void> {
  const n = (await getDb().get("SELECT COUNT(*) AS n, COUNT(deleted_at) AS deleted FROM distill_schedules WHERE user_id = ?", [userId])) as { n: number; deleted: number };
  if (Number(n.n) - Number(n.deleted) >= MAX_SCHEDULES) throw new CodedError(409, `You can have ${MAX_SCHEDULES} schedules. Delete one first.`, "schedule_limit");
  if (newRow && Number(n.n) >= MAX_SCHEDULE_ROWS) {
    throw new CodedError(409, `You have ${MAX_SCHEDULE_ROWS} schedules, counting deleted ones. Delete some of the deleted ones for good first.`, "schedule_rows_limit");
  }
}

/** Every schedule of the person, deleted ones included (each has a `status`). */
export async function listSchedules(userId: string): Promise<ScheduleView[]> {
  const rows = (await getDb().all("SELECT * FROM distill_schedules WHERE user_id = ? ORDER BY created_at, id", [userId])) as Row[];
  return rows.map((r) => view(r));
}

export async function createSchedule(userId: string, b: Record<string, unknown>): Promise<ScheduleView> {
  const name = parseName(b.name);
  const timing = parseTiming(b);
  if (typeof b.nest_id !== "string" || !b.nest_id) throw new ValidationError("nest_id is required.");
  // Room first: at the cap, no read of the source goes out.
  await assertRoom(userId, true);
  await assertSchedulable(userId, b.nest_id, b.source);
  const db = getDb();
  const id = `dsch_${randomUUID()}`;
  const now = iso();
  await db.run(
    `INSERT INTO distill_schedules (id, user_id, nest_id, name, source_json, every_minutes, at_time, weekday, time_zone, enabled, failures, seen_json, created_at, updated_at, source_nest_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '[]', ?, ?, ?)`,
    // source_nest_id: the nest the source belongs to, when there is one (Memory shows it, or that it is hidden).
    [id, userId, b.nest_id, name, JSON.stringify(b.source), timing.every_minutes, timing.at_time, timing.weekday, timing.time_zone, b.enabled === false ? 0 : 1, now, now, typeof b.source_nest_id === "string" && b.source_nest_id ? b.source_nest_id : null],
  );
  return view(await ownRow(id, userId));
}

/** `{ name?, enabled?, every_minutes? | at_time?… }`. Switching a row on clears its failures. */
export async function updateSchedule(id: string, userId: string, b: Record<string, unknown>): Promise<ScheduleView> {
  const r = await ownRow(id, userId);
  assertNotDeleted(r);
  const name = b.name === undefined ? r.name : parseName(b.name);
  const timing = b.every_minutes === undefined && b.at_time === undefined ? r : parseTiming(b);
  const enabled = b.enabled === undefined ? !!r.enabled : !!b.enabled;
  const resumed = enabled && !r.enabled;
  if (resumed) await assertSchedulable(userId, r.nest_id, JSON.parse(r.source_json));
  await getDb().run(
    `UPDATE distill_schedules SET name = ?, every_minutes = ?, at_time = ?, weekday = ?, time_zone = ?, enabled = ?, failures = ?, last_error = ?, updated_at = ? WHERE id = ?`,
    [name, timing.every_minutes, timing.at_time, timing.weekday, timing.time_zone, enabled ? 1 : 0, resumed ? 0 : r.failures, resumed ? null : r.last_error, iso(), id],
  );
  return view(await ownRow(id, userId));
}

/**
 * The first delete keeps the row, paused, with `deleted_at`. A delete of a
 * deleted row removes it for good. Returns whether the row is gone.
 */
export async function deleteSchedule(id: string, userId: string): Promise<{ permanent: boolean }> {
  const r = await ownRow(id, userId);
  if (r.deleted_at) {
    await getDb().run("DELETE FROM distill_schedules WHERE id = ?", [id]);
    return { permanent: true };
  }
  const now = iso();
  await getDb().run("UPDATE distill_schedules SET deleted_at = ?, enabled = 0, updated_at = ? WHERE id = ?", [now, now, id]);
  return { permanent: false };
}

/** A deleted row comes back inactive: its owner resumes it, and the resume checks it again. */
export async function restoreSchedule(id: string, userId: string): Promise<ScheduleView> {
  const r = await ownRow(id, userId);
  if (r.deleted_at) {
    await assertRoom(userId, false);
    await getDb().run("UPDATE distill_schedules SET deleted_at = NULL, enabled = 0, updated_at = ? WHERE id = ?", [iso(), id]);
  }
  return view(await ownRow(id, userId));
}

/** Records how a run ended. It never throws: it runs at the end of a job. */
async function finishRun(id: string, outcome: RunOutcome): Promise<void> {
  try {
    const db = getDb();
    if (outcome.ok) {
      const r = (await db.get("SELECT seen_json FROM distill_schedules WHERE id = ?", [id])) as { seen_json: string } | undefined;
      if (!r) return;
      const seen = [...(JSON.parse(r.seen_json) as string[]), ...outcome.consumed].slice(-MAX_SEEN);
      await db.run("UPDATE distill_schedules SET last_success_at = ?, last_drafts = ?, last_error = NULL, failures = 0, seen_json = ? WHERE id = ?", [
        iso(),
        outcome.drafts,
        JSON.stringify(seen),
        id,
      ]);
    } else if (outcome.outOfCredits) {
      // Out of credits is not the schedule's fault (PO-1865: never latched).
      // It shows the reason and does not count toward the pause.
      await db.run("UPDATE distill_schedules SET last_error = ? WHERE id = ?", [outcome.error, id]);
    } else await recordFailure(id, outcome.error);
  } catch (err) {
    console.error(`[distill-schedule] ${id}: could not record the run`, err);
  }
}

/** A failed run. The third in a row pauses the row. */
async function recordFailure(id: string, error: string): Promise<void> {
  await getDb().run(
    `UPDATE distill_schedules SET last_error = ?, failures = failures + 1,
       enabled = CASE WHEN failures + 1 >= ? THEN 0 ELSE enabled END
     WHERE id = ?`,
    [error, MAX_FAILURES, id],
  );
}

/** The owner of a schedule can no longer run it: the row pauses at once, not after 3 failures. */
class AccessLostError extends AppError {}

/** Starts one run of a row as its owner. Throws as startDistill does. */
async function fire(r: Row, now: number): Promise<StartDistillResult> {
  const db = getDb();
  const user = (await db.get("SELECT email FROM users WHERE id = ?", [r.user_id])) as { email: string } | undefined;
  if (!user) throw new AccessLostError(404, "The owner of this schedule no longer exists.");
  // Checked on each run, not only on save: an owner who lost edit access must not keep writing drafts.
  const perm = contentPermission(await resolveNestAccess(r.nest_id, r.user_id));
  if (perm === "none" || perm === "read") throw new AccessLostError(403, "The owner of this schedule can no longer edit its nest.");
  const { seen_json } = (await db.get("SELECT seen_json FROM distill_schedules WHERE id = ?", [r.id])) as { seen_json: string };
  const out = await startDistill({
    nestId: r.nest_id,
    userId: r.user_id,
    userEmail: user.email,
    source: JSON.parse(r.source_json),
    run: { scheduleId: r.id, folder: runFolder(r.name, now, r.time_zone), seen: new Set(JSON.parse(seen_json) as string[]), onFinish: (o) => finishRun(r.id, o) },
  });
  if (out.mode === "server") await db.run("UPDATE distill_schedules SET last_job_id = ? WHERE id = ?", [out.job.id, r.id]);
  return out;
}

/** The last 20 runs of one schedule, newest first: deleted schedules too, for their owner. */
export async function listScheduleRuns(id: string, userId: string): Promise<DistillJob[]> {
  await ownRow(id, userId);
  return listDistillJobs(userId, 20, id);
}

/** "Run now": the owner starts a run at once, also of a paused row. The timing does not change. */
export async function runScheduleNow(id: string, userId: string): Promise<StartDistillResult> {
  await refuseNonCreator(id, userId);
  const r = await ownRow(id, userId);
  assertNotDeleted(r);
  return fire(r, Date.now());
}

/**
 * One pass: start every due row. Exported for tests (pass a fake `now`).
 * Returns the ids of the jobs it started. Each row fails on its own.
 */
export async function distillScheduleTick(now: number = Date.now()): Promise<string[]> {
  // Admin settings can switch the distill off, or make the server read-only, at runtime.
  if (!config.DISTILL_ENABLED || !(await writesAllowed())) return [];
  const db = getDb();
  // An archived nest keeps its rows, paused in effect, until it is restored.
  // No seen_json here: fire() reads it for a due row only.
  const rows = (await db.all(
    `SELECT s.id, s.user_id, s.nest_id, s.name, s.source_json, s.every_minutes, s.at_time, s.weekday, s.time_zone,
            s.enabled, s.last_run_at, s.updated_at
       FROM distill_schedules s JOIN nests n ON n.id = s.nest_id
      WHERE s.enabled = 1 AND s.deleted_at IS NULL AND n.archived_at IS NULL`,
  )) as Row[];
  const started: string[] = [];
  for (const r of rows.filter((x) => now >= nextDueMs(dueFields(x), now))) {
    const claimed = iso(now);
    const claim = await db.run("UPDATE distill_schedules SET last_run_at = ?, updated_at = ? WHERE id = ? AND updated_at = ?", [claimed, claimed, r.id, r.updated_at]);
    if (!claim.changes) continue; // another process has it, or the owner just changed it
    try {
      const out = await fire(r, now);
      if (out.mode === "server") started.push(out.job.id);
    } catch (err) {
      if (err instanceof TooManyRequestsError) {
        // Busy, not broken: give the row back for the next check.
        await db.run("UPDATE distill_schedules SET last_run_at = ?, updated_at = ? WHERE id = ? AND updated_at = ?", [r.last_run_at, r.updated_at, r.id, claimed]);
        continue;
      }
      if (err instanceof AccessLostError) {
        await db
          .run("UPDATE distill_schedules SET enabled = 0, last_error = ?, failures = failures + 1 WHERE id = ?", [err.message, r.id])
          .catch((e) => console.error(`[distill-schedule] ${r.id}: could not pause`, e));
        continue;
      }
      if (!(err instanceof AppError)) console.error(`[distill-schedule] ${r.id} failed to start`, err);
      await recordFailure(r.id, err instanceof AppError ? err.message : "The distill could not start.").catch((e) => console.error(`[distill-schedule] ${r.id}: could not record the failure`, e));
    }
  }
  return started;
}

let timer: ReturnType<typeof setInterval> | null = null;
/** A Memory check still running (a slow model call): the next 60-second tick skips Memory rather than overlap it. */
let memoryTicking = false;

/** One Memory check, never two at once in this process (runner.ts re-reads under each rule's lock for other replicas). */
export async function memoryUpkeepTick(): Promise<boolean> {
  if (memoryTicking) return false;
  memoryTicking = true;
  try {
    await (await import("../memory/scheduler.js")).tickMemoryScheduler();
    return true;
  } finally {
    memoryTicking = false;
  }
}

/**
 * The 60-second upkeep check: scheduled distills, then Memory's Learn and
 * Forget rules (memory/scheduler.ts), each with its own switches read on each
 * pass. It stays in place when the distill is off.
 */
export function startDistillScheduler(): void {
  if (timer) return;
  timer = setInterval(() => {
    void distillScheduleTick().catch((err) => console.error("[distill-schedule] check failed", err));
    void memoryUpkeepTick().catch((err) => console.error("[memory] scheduler check failed", err));
  }, 60_000);
  // Never hold the process open just for the schedules (tests, ctrl-c).
  timer.unref?.();
}

export function stopDistillScheduler(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
