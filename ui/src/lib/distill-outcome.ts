/**
 * The Distill result step of the funnel: `distill_completed` / `distill_failed`
 * for a run started in this browser tab, once per run.
 *
 * A start that the server runs is noted here (with where it was started:
 * `distill_form`, `onboarding`, `nest_setup` or `schedule`), and every read of a job (the progress poll,
 * the recent-runs list) reports a noted run once it has finished. So the event
 * does not depend on which screen started the run or whether that screen is
 * still open: the welcome screen, the Distill page and a return to the page
 * after leaving it all count. A run opened from the recent list that was not
 * started in this tab is never reported. The notes live in sessionStorage, so
 * they last through a reload and end with the tab.
 */
import { track } from "./analytics";

export interface OutcomeJob {
  id: string;
  status: string;
  source_kind: string;
  nodes?: Array<unknown> | null;
  error_code?: string | null;
}

const STORE = "cn_distill_started";
/** A tab starts a handful of runs at most; keep the note small either way. */
const MAX_NOTED = 20;
let memory: Record<string, string> = {};

function load(): Record<string, string> {
  try {
    const raw = sessionStorage.getItem(STORE);
    const v = raw ? (JSON.parse(raw) as unknown) : null;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const out: Record<string, string> = {};
      for (const [k, from] of Object.entries(v as Record<string, unknown>)) if (typeof from === "string") out[k] = from;
      return out;
    }
    return {};
  } catch {
    return memory;
  }
}

function save(noted: Record<string, string>) {
  memory = noted;
  try {
    sessionStorage.setItem(STORE, JSON.stringify(noted));
  } catch {
    // No storage: the in-memory note lasts for this page.
  }
}

/** Note a run the server accepted, so its result is reported once it ends. */
export function markDistillStarted(jobId: string, from: string) {
  const noted = load();
  noted[jobId] = from;
  const ids = Object.keys(noted);
  for (const id of ids.slice(0, Math.max(0, ids.length - MAX_NOTED))) delete noted[id];
  save(noted);
}

/** The funnel event for a finished run, or null while it runs. Pure. */
export function distillOutcomeEvent(
  job: OutcomeJob,
  from: string,
): { name: "distill_completed" | "distill_failed"; props: Record<string, unknown> } | null {
  if (job.status !== "done" && job.status !== "failed") return null;
  return {
    name: job.status === "done" ? "distill_completed" : "distill_failed",
    props: {
      source_kind: job.source_kind,
      from,
      documents: job.nodes?.length ?? 0,
      ...(job.status === "failed" && job.error_code ? { error_code: job.error_code } : {}),
    },
  };
}

/** Report each noted run among these jobs that has finished, then forget it. */
export function reportDistillOutcomes(jobs: ReadonlyArray<OutcomeJob | null | undefined>) {
  const noted = load();
  let changed = false;
  for (const job of jobs) {
    if (!job) continue;
    const from = noted[job.id];
    if (from === undefined) continue;
    const ev = distillOutcomeEvent(job, from);
    if (!ev) continue;
    delete noted[job.id];
    changed = true;
    track(ev.name, ev.props);
  }
  if (changed) save(noted);
}

/** Test seam. */
export function resetDistillOutcomesForTests() {
  memory = {};
  try {
    sessionStorage.removeItem(STORE);
  } catch {
    // No storage in this test environment.
  }
}
