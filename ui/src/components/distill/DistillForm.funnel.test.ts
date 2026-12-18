import { describe, it, expect } from "vitest";
import { distillOutcomeEvent } from "./DistillForm";

// The Distill result step of the funnel: counted for runs this form started,
// once per run, never for a run opened from the recent list.

const job = (over: Partial<Parameters<typeof distillOutcomeEvent>[0] & object> = {}) => ({
  id: "j1",
  status: "done" as const,
  source_kind: "site",
  nodes: [{ id: "nodes/a", title: "A" }],
  error_code: null,
  ...over,
});

describe("distillOutcomeEvent", () => {
  it("reports a finished run this form started", () => {
    expect(distillOutcomeEvent(job(), new Set(["j1"]), null)).toEqual({
      name: "distill_completed",
      props: { source_kind: "site", documents: 1 },
    });
  });

  it("reports a failed run with its error code", () => {
    expect(distillOutcomeEvent(job({ status: "failed", nodes: [], error_code: "model_auth" }), new Set(["j1"]), null)).toEqual({
      name: "distill_failed",
      props: { source_kind: "site", documents: 0, error_code: "model_auth" },
    });
  });

  it("ignores a run opened from the recent list", () => {
    expect(distillOutcomeEvent(job(), new Set(), null)).toBeNull();
  });

  it("reports each run once", () => {
    expect(distillOutcomeEvent(job(), new Set(["j1"]), "j1")).toBeNull();
  });

  it("waits while the run is still going", () => {
    expect(distillOutcomeEvent(job({ status: "running" }), new Set(["j1"]), null)).toBeNull();
  });
});
