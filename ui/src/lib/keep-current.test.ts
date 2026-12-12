/** PO-1558: one screen to set up an agent that keeps a nest current. The
 *  examples (EX-n) are the ticket's rows; Priya is the owner, Alex reviews. */
import { describe, expect, it } from "vitest";
import {
  CADENCE_MINUTES,
  cadenceOf,
  changeInstructions,
  instructionsStateOf,
  keepCurrentConfig,
  parseCostLimit,
  scheduleTiming,
  setUpKeepCurrent,
  statusLines,
  type KeepCurrentInput,
  type KeepCurrentOps,
} from "./keep-current";

const INPUT: KeepCurrentInput = {
  name: "Competitor watch",
  instructions: "Check our competitors' pricing pages and suggest edits.",
  readAll: false,
  read: ["competitors"],
  suggestEdits: true,
  cadence: "weekly",
  time: "08:00",
  weekday: 1,
  effort: "standard",
  costLimit: "",
};

function fakeOps(status = "draft") {
  const calls: string[] = [];
  const ops: KeepCurrentOps = {
    createAgentDoc: async (title, content) => {
      calls.push(`create ${title} :: ${content}`);
      return { id: "nodes/agents/competitor-watch", status };
    },
    updateAgentDoc: async (id, content) => {
      calls.push(`update ${id} :: ${content}`);
      return { status };
    },
    submitForReview: async (id) => {
      calls.push(`submit ${id}`);
    },
    saveConfig: async (id, config) => {
      calls.push(`config ${id} ${config.persona.name} read=${config.scope.read.join(",")} propose=${config.scope.propose.join(",")} enabled=${config.enabled}`);
    },
    createSchedule: async (id, t) => {
      calls.push(`schedule ${id} every ${t.every_minutes} at ${t.at_time} day ${t.weekday}`);
    },
  };
  return { ops, calls };
}

describe("po-1558 setUpKeepCurrent", () => {
  it("EX-1: makes the agent document, submits it for review, saves the agent and its schedule, in that order", async () => {
    const f = fakeOps("draft");
    const r = await setUpKeepCurrent(f.ops, INPUT);
    expect(f.calls).toEqual([
      "create Competitor watch :: Check our competitors' pricing pages and suggest edits.",
      "submit nodes/agents/competitor-watch",
      "config nodes/agents/competitor-watch Competitor watch read=competitors propose=* enabled=true",
      `schedule nodes/agents/competitor-watch every ${CADENCE_MINUTES.weekly} at 08:00 day 1`,
    ]);
    expect(r).toEqual({ nodeId: "nodes/agents/competitor-watch", instructions: "in_review", problem: null });
  });

  it("a failure after the document exists returns its id and the problem, so a retry makes no second document", async () => {
    const f = fakeOps("draft");
    f.ops.saveConfig = async () => {
      throw new Error("model key missing");
    };
    const r = await setUpKeepCurrent(f.ops, INPUT);
    expect(r.nodeId).toBe("nodes/agents/competitor-watch");
    expect(r.instructions).toBe("in_review");
    expect(r.problem).toMatch(/created, but the set-up did not finish \(model key missing\).*More settings/);
    expect(f.calls.filter((c) => c.startsWith("create"))).toHaveLength(1);
  });

  it("a failed submit leaves the document a draft, and says so", async () => {
    const f = fakeOps("draft");
    f.ops.submitForReview = async () => {
      throw new Error("offline");
    };
    const r = await setUpKeepCurrent(f.ops, INPUT);
    expect(r.instructions).toBe("draft");
    expect(r.problem).toMatch(/offline/);
  });

  it("a failure before the document exists still throws", async () => {
    const f = fakeOps();
    f.ops.createAgentDoc = async () => {
      throw new Error('An agent or document named "Competitor watch" already exists in agents/. Pick another name.');
    };
    await expect(setUpKeepCurrent(f.ops, INPUT)).rejects.toThrow(/already exists/);
  });

  it("EX-1: on a nest with no review, the document is approved at once and nothing is submitted", async () => {
    const f = fakeOps("approved");
    const r = await setUpKeepCurrent(f.ops, INPUT);
    expect(f.calls.some((c) => c.startsWith("submit"))).toBe(false);
    expect(r.instructions).toBe("approved");
  });

  it("no schedule when the cadence is Off", async () => {
    const f = fakeOps("approved");
    await setUpKeepCurrent(f.ops, { ...INPUT, cadence: "off" });
    expect(f.calls.some((c) => c.startsWith("schedule"))).toBe(false);
  });

  it("refuses empty instructions before anything is made", async () => {
    const f = fakeOps();
    await expect(setUpKeepCurrent(f.ops, { ...INPUT, instructions: "  " })).rejects.toThrow(/instructions/i);
    expect(f.calls).toEqual([]);
  });

  it("EX-11: comments-only when suggesting edits is off; it never gets a wider scope than it reads", () => {
    expect(keepCurrentConfig({ ...INPUT, suggestEdits: false }).scope).toEqual({ read: ["competitors"], propose: [] });
    expect(keepCurrentConfig(INPUT).scope).toEqual({ read: ["competitors"], propose: ["*"] });
    expect(keepCurrentConfig({ ...INPUT, readAll: true }).scope.read).toEqual([]);
  });
});

describe("po-1558 EX-8 monthly cost limit", () => {
  it("reads a typed limit: dollars, empty for none, anything else refused", () => {
    expect(["", " ", "5", "$12.345", "0", "-1", "abc", "10001"].map(parseCostLimit)).toEqual([null, null, 5, 12.35, "invalid", "invalid", "invalid", "invalid"]);
  });

  it("the limit goes into the agent's settings", () => {
    expect(keepCurrentConfig({ ...INPUT, costLimit: "20" }).cost_limit_usd).toBe(20);
    expect(keepCurrentConfig(INPUT).cost_limit_usd).toBeNull();
  });

  it("a bad limit is refused before anything is made", async () => {
    const f = fakeOps();
    await expect(setUpKeepCurrent(f.ops, { ...INPUT, costLimit: "lots" })).rejects.toThrow(/monthly limit/);
    expect(f.calls).toEqual([]);
  });

  it("the status says it stops at the limit and tells her once", () => {
    const l = statusLines({ instructions: "approved", hasApproved: true, reviewers: [], schedule: null, lastRun: null, costLimit: 20 }).join("\n");
    expect(l).toContain("It stops when it has cost $20.00 in a calendar month (UTC), and tells you once.");
  });
});

describe("po-1558 changeInstructions", () => {
  it("EX-6: new text is saved and submitted; it waits for approval", async () => {
    const f = fakeOps("draft");
    expect(await changeInstructions(f.ops, "nodes/agents/competitor-watch", "Also check the feature pages.")).toBe("in_review");
    expect(f.calls).toEqual(["update nodes/agents/competitor-watch :: Also check the feature pages.", "submit nodes/agents/competitor-watch"]);
  });
});

describe("po-1558 cadence", () => {
  it("maps plain words to the schedule's minutes and back", () => {
    expect(CADENCE_MINUTES).toEqual({ hourly: 60, daily: 1440, weekly: 10080 });
    expect(cadenceOf(null)).toBe("off");
    expect(cadenceOf(10080)).toBe("weekly");
    expect(cadenceOf(90)).toBe("custom");
  });

  it("EX-1 and EX-9: weekly and daily run at a time of day in her zone; hourly repeats", () => {
    expect(scheduleTiming("weekly", "08:00", 1, "America/New_York")).toEqual({ every_minutes: 10080, at_time: "08:00", weekday: 1, time_zone: "America/New_York" });
    expect(scheduleTiming("daily", "07:30", 1, "Asia/Kolkata")).toEqual({ every_minutes: 1440, at_time: "07:30", weekday: null, time_zone: "Asia/Kolkata" });
    expect(scheduleTiming("hourly", "08:00", 1, "Asia/Kolkata")).toEqual({ every_minutes: 60, at_time: null, weekday: null, time_zone: null });
  });
});

describe("po-1558 statusLines", () => {
  const base = {
    instructions: "approved" as const,
    hasApproved: true,
    reviewers: ["alex@fernhill.test"],
    schedule: { every_minutes: 10080, enabled: true, next_due_at: "2026-12-07T13:00:00.000Z" },
    lastRun: null,
    timeZone: "America/New_York",
  };

  it("EX-1: the next run is shown in her time zone", () => {
    const l = statusLines(base).join("\n");
    expect(l).toContain("Next run: Mon, Dec 7, 8:00 AM");
    expect(l).toContain("America/New_York");
  });

  it("EX-2: instructions not approved yet: runs are skipped, and it says who approves", () => {
    const l = statusLines({ ...base, instructions: "in_review", hasApproved: false }).join("\n");
    expect(l).toMatch(/Waiting for alex@fernhill\.test to publish the instructions/);
    expect(l).toMatch(/runs are skipped until then/i);
  });

  it("EX-6: new instructions in review: the approved text runs until then", () => {
    const l = statusLines({ ...base, instructions: "in_review", hasApproved: true }).join("\n");
    expect(l).toMatch(/new instructions wait for alex@fernhill\.test to publish them/i);
    expect(l).toMatch(/published instructions run until then/i);
  });

  it("EX-2: with no reviewer named, the nest owner approves", () => {
    expect(statusLines({ ...base, instructions: "in_review", hasApproved: false, reviewers: [] }).join("\n")).toMatch(/Waiting for the nest owner to publish/);
  });

  it("EX-5: the last run was skipped, with the reason", () => {
    const l = statusLines({ ...base, lastRun: { status: "cancelled", skipped: "Nothing changed in its folders since the last run." } }).join("\n");
    expect(l).toContain("Last run skipped: Nothing changed in its folders since the last run.");
  });

  it("EX-10: paused: no run and no cost", () => {
    const l = statusLines({ ...base, schedule: { ...base.schedule, enabled: false, next_due_at: null } }).join("\n");
    expect(l).toMatch(/Paused/);
    expect(l).not.toMatch(/Next run/);
  });

  it("not scheduled", () => {
    expect(statusLines({ ...base, schedule: null }).join("\n")).toMatch(/Not scheduled/);
  });

  it("a draft is not called waiting for approval: nothing was submitted", () => {
    const l = statusLines({ ...base, instructions: "draft", hasApproved: false }).join("\n");
    expect(l).not.toMatch(/to publish the instructions/);
    expect(l).toMatch(/not sent for review yet/);
    expect(l).toMatch(/runs are skipped until then/i);
  });

  it("rejected instructions say so; the approved text keeps running", () => {
    const l = statusLines({ ...base, instructions: "rejected", hasApproved: true }).join("\n");
    expect(l).toMatch(/A reviewer rejected the latest instructions/);
    expect(l).toMatch(/published instructions run until then/i);
  });

  it("maps each document status to what the screen says", () => {
    expect(["approved", "published", "pending_review", "draft", "rejected", undefined].map(instructionsStateOf)).toEqual([
      "approved",
      "approved",
      "in_review",
      "draft",
      "rejected",
      "in_review",
    ]);
  });
});
