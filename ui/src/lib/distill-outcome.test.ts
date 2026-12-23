import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// The Distill result step of the funnel: reported for runs started in this tab,
// once per run, from whichever read sees the run finish.

const track = vi.fn();
vi.mock("./analytics", async (orig) => ({ ...(await orig<typeof import("./analytics")>()), track: (...a: unknown[]) => track(...a) }));

import { distillOutcomeEvent, markDistillStarted, reportDistillOutcomes, resetDistillOutcomesForTests } from "./distill-outcome";
import { getDistillJob, listDistillJobs, runDistillSchedule, startDistill } from "./api";

const job = (over: Record<string, unknown> = {}) => ({
  id: "j1",
  status: "done",
  source_kind: "site",
  nodes: [{ id: "nodes/a", title: "A" }],
  error_code: null,
  ...over,
});

function storage() {
  const store = new Map<string, string>();
  vi.stubGlobal("sessionStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
}

const respond = (...bodies: unknown[]) => {
  const fetch = vi.fn();
  for (const b of bodies) fetch.mockImplementationOnce(async () => new Response(JSON.stringify(b), { status: 200 }));
  vi.stubGlobal("fetch", fetch);
};

/** The result events sent, without the start. */
const results = () => track.mock.calls.filter(([name]) => name !== "distill_started");

describe("distillOutcomeEvent", () => {
  it("names a finished or failed run, with where it was started", () => {
    expect(distillOutcomeEvent(job(), "distill_form")).toEqual({
      name: "distill_completed",
      props: { source_kind: "site", from: "distill_form", documents: 1 },
    });
    expect(distillOutcomeEvent(job({ status: "failed", nodes: [], error_code: "model_auth" }), "onboarding")).toEqual({
      name: "distill_failed",
      props: { source_kind: "site", from: "onboarding", documents: 0, error_code: "model_auth" },
    });
    expect(distillOutcomeEvent(job({ status: "running" }), "onboarding")).toBeNull();
  });
});

describe("reporting a run's result", () => {
  beforeEach(() => {
    track.mockClear();
    storage();
    resetDistillOutcomesForTests();
  });
  afterEach(() => vi.unstubAllGlobals());

  it("reports a run started here once, and never one opened from the recent list", () => {
    markDistillStarted("j1", "distill_form");
    reportDistillOutcomes([job({ status: "running" })]);
    expect(track).not.toHaveBeenCalled();
    reportDistillOutcomes([job(), job({ id: "old" })]);
    expect(track).toHaveBeenCalledTimes(1);
    expect(track).toHaveBeenCalledWith("distill_completed", expect.objectContaining({ from: "distill_form" }));
    reportDistillOutcomes([job()]);
    expect(track).toHaveBeenCalledTimes(1);
  });

  it("reports a nest Setup run that a progress poll sees finish", async () => {
    respond(
      { mode: "server", job: job({ status: "running", source_kind: "github" }) },
      { job: job({ status: "running", source_kind: "github" }) },
      { job: job({ source_kind: "github", nodes: [{}, {}] }) },
    );
    await startDistill("n1", "https://github.com/acme/repo");
    await getDistillJob("j1");
    expect(track).not.toHaveBeenCalledWith("distill_completed", expect.anything());
    await getDistillJob("j1");
    expect(track).toHaveBeenCalledWith("distill_completed", { source_kind: "github", from: "nest_setup", documents: 2 });
  });

  it("PO-1977 the welcome screen's website distill reports its result from onboarding", async () => {
    respond({ mode: "server", job: job({ status: "running" }) }, { job: job({ nodes: [{}] }) });
    await startDistill("n1", "https://acme.com", "onboarding");
    await getDistillJob("j1");
    expect(results()).toEqual([["distill_completed", { source_kind: "site", from: "onboarding", documents: 1 }]]);
  });

  it("PO-1898 EX-8 a nest Setup run that fails sends one result, from nest_setup", async () => {
    const failed = job({ status: "failed", nodes: [], error_code: "fetch_failed" });
    respond({ mode: "server", job: job({ status: "running" }) }, { job: failed }, { jobs: [failed] });
    await startDistill("n1", "https://example.com");
    await getDistillJob("j1");
    await listDistillJobs();
    expect(results()).toEqual([["distill_failed", { source_kind: "site", from: "nest_setup", documents: 0, error_code: "fetch_failed" }]]);
  });

  it("PO-1898 EX-9 a Run now on a schedule sends one result, from schedule", async () => {
    respond({ mode: "server", job: job({ status: "running" }) }, { job: job() }, { jobs: [job()] });
    await runDistillSchedule("dsch_1", "site");
    await getDistillJob("j1");
    await listDistillJobs();
    expect(results()).toEqual([["distill_completed", { source_kind: "site", from: "schedule", documents: 1 }]]);
  });

  it("reports a run that finished after its screen closed, when the recent list loads", async () => {
    markDistillStarted("j1", "distill_form");
    respond({ jobs: [job({ status: "failed", nodes: [], error_code: "fetch_failed" })] });
    await listDistillJobs();
    expect(track).toHaveBeenCalledWith("distill_failed", { source_kind: "site", from: "distill_form", documents: 0, error_code: "fetch_failed" });
  });
});
