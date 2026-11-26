/**
 * Migration 102: the columns that the distill page adds to `distill_jobs`.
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
