import { describe, it, expect } from "vitest";
import { currentStage, stageFill, stageLabel, stageNamespace, stageOptions, withStage } from "./task-details";

describe("task details helpers", () => {
  it("finds the stage group from the rules, falling back to stage", () => {
    expect(stageNamespace({ default_stage_tag: "status:todo", exclusive_namespaces: ["x"] })).toBe("status");
    expect(stageNamespace({ default_stage_tag: null, exclusive_namespaces: ["phase"] })).toBe("phase");
    expect(stageNamespace(undefined)).toBe("stage");
  });

  it("reads the current stage whatever the tag's case or hash", () => {
    expect(currentStage(["projects", "#Stage:In-Review"], "stage")).toBe("in-review");
    expect(currentStage(["projects"], "stage")).toBeUndefined();
  });

  it("offers the nest's order first, then values in use, then the task's own", () => {
    const nest = [["stage:done"], ["stage:icebox", "x"], ["stage:backlog"]];
    expect(stageOptions({ stage_order: ["backlog", "done"] }, nest, "stage", "weird")).toEqual([
      "backlog",
      "done",
      "icebox",
      "weird",
    ]);
    expect(stageOptions(undefined, nest, "stage")).toEqual(["backlog", "done", "icebox"]);
  });

  it("a stage change replaces the group and keeps everything else, ticket included", () => {
    expect(withStage(["projects", "stage:in-review", "ticket:po-3"], "stage", "done")).toEqual([
      "projects",
      "ticket:po-3",
      "stage:done",
    ]);
    expect(withStage(["a", "stage:x", "stage:y"], "stage", null)).toEqual(["a"]);
  });

  describe("stageFill (PO-1608)", () => {
    const order = ["backlog", "in-progress", "in-review", "qa-staging", "ready-for-deployment", "qa-production", "done", "cancelled"];
    const doneTags = ["done", "cancelled"];

    it("E1: a middle stage is partly filled", () => {
      const f = stageFill("in-review", order, false, doneTags);
      expect(typeof f).toBe("number");
      expect(f).toBeGreaterThan(0);
      expect(f).toBeLessThan(1);
    });
    it("E2: backlog is the empty start", () => {
      expect(stageFill("backlog", order, false, doneTags)).toBe(0);
    });
    it("E3: done is done", () => {
      expect(stageFill("done", order, true, doneTags)).toBe("done");
    });
    it("E4: cancelled is cancelled, even when the nest counts it as done", () => {
      expect(stageFill("cancelled", order, true, doneTags)).toBe("cancelled");
    });
    it("E5: a later stage is fuller", () => {
      expect(stageFill("qa-staging", order, false, doneTags) as number).toBeGreaterThan(
        stageFill("in-progress", order, false, doneTags) as number,
      );
    });
    it("a node with no stage has no fill", () => {
      expect(stageFill(null, order, false, doneTags)).toBeNull();
    });
    it("a nest with no saved order falls back to the standard order", () => {
      expect(stageFill("backlog", [], false)).toBe(0);
      expect(stageFill("in-review", [], false)).toBe(stageFill("in-review", order, false, doneTags));
    });
    it("a stage outside every order is still drawn as open, half full", () => {
      expect(stageFill("weird", order, false, doneTags)).toBe(0.5);
    });
  });

  it("labels a stage for people", () => {
    expect(stageLabel("in-review")).toBe("In review");
    expect(stageLabel("qa_staging")).toBe("Qa staging");
  });
});
