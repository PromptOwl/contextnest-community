/**
 * Migration 110: the columns that the distill page adds to `distill_jobs`.
 *
 *   source_kind  the adapter that read the source. A row from before this
 *                migration has 'url'.
 *   error_code   the machine-readable reason of a failed run, when there is
 *                one (for example `github_repo_not_found`). The page uses it
 *                to offer the correct next step.
 */
export const DISTILL_JOB_COLUMNS: Array<[name: string, type: string]> = [
  ["source_kind", "TEXT NOT NULL DEFAULT 'url'"],
  ["error_code", "TEXT"],
];

/**
 * Migration 112: saved distills with a schedule. The same DDL for SQLite and
 * Postgres. One row is a source, a nest and a time, for one person.
 *
 *   every_minutes  an interval, or NULL when at_time (and time_zone) is set
 *   seen_json      hashes of the source sections that a run already sent to
 *                  the model, so a later run reads only new content
 *   last_drafts    the drafts of the last good run (0: nothing new)
 *   failures       failed runs in a row; the third one pauses the row
 */
export const DISTILL_SCHEDULES_DDL = `
  CREATE TABLE IF NOT EXISTS distill_schedules (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    nest_id TEXT NOT NULL,
    name TEXT NOT NULL,
    source_json TEXT NOT NULL,
    every_minutes INTEGER,
    at_time TEXT,
    weekday INTEGER,
    time_zone TEXT,
    enabled INTEGER NOT NULL DEFAULT 1,
    last_run_at TEXT,
    last_success_at TEXT,
    last_job_id TEXT,
    last_drafts INTEGER,
    last_error TEXT,
    failures INTEGER NOT NULL DEFAULT 0,
    seen_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_distill_schedules_user ON distill_schedules(user_id);
`;

/**
 * Migration 113: a deleted schedule is kept (`deleted_at` set, paused) until
 * its owner restores it or deletes it for good.
 */
export const DISTILL_SCHEDULE_COLUMNS: Array<[name: string, type: string]> = [["deleted_at", "TEXT"]];

/** Migration 114: the schedule that started a job (NULL for a run by hand), for its run history. */
export const DISTILL_JOB_SCHEDULE_COLUMNS: Array<[name: string, type: string]> = [["schedule_id", "TEXT"]];
export const DISTILL_JOB_SCHEDULE_INDEX = "CREATE INDEX IF NOT EXISTS idx_distill_jobs_schedule ON distill_jobs(schedule_id, created_at)";
