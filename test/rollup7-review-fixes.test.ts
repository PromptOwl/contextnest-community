/**
 * Rollup 7 review: a thread stop that would be refused for one run stops
 * none, and the MCP schedule tool obeys FEATURE_WORKFLOW_PLANE like the routes.
 */
import { describe, it, expect, vi } from "vitest";

vi.mock("../src/channels/channel-service.js", async (orig) => ({
  ...(await orig<object>()),
  isNestMember: async () => true,
  // The caller may not post in this channel (say it turned read-only for them).
  channelPostRefusal: async () => "You can't post here.",
}));
vi.mock("../src/chat/containers.js", async (orig) => ({ ...(await orig<object>()), containerReadVerdict: async () => true }));
vi.mock("../src/chat/events.js", async (orig) => ({ ...(await orig<object>()), emitChatEvent: () => {} }));

describe("stopThread checks every run before it stops any", () => {
  it("the caller's own run keeps running when another run in the thread refuses them", async () => {
    const { agentRuns } = await import("../src/agents/runs.js");
    const base = { nestId: "n1", container: "nodes/channels/general", threadId: "t1", agent: "a", agentName: "A" };
    const mine = agentRuns.start({ ...base, askedBy: { userId: "u1", email: "u1@x.test" } });
    const theirs = agentRuns.start({ ...base, askedBy: { userId: "u2", email: "u2@x.test" } });
    await expect(agentRuns.stopThread({ nestId: "n1", userId: "u1", userEmail: "u1@x.test" }, "t1", "U1")).rejects.toThrow("Not found");
    expect(mine.stopped()).toBe(false);
    expect(theirs.stopped()).toBe(false);
  });
});

describe("setAgentSchedule needs the workflow plane", () => {
  it("refuses with FEATURE_WORKFLOW_PLANE off, before anything is written", async () => {
    const was = process.env.FEATURE_WORKFLOW_PLANE;
    delete process.env.FEATURE_WORKFLOW_PLANE;
    try {
      const { setAgentSchedule } = await import("../src/workflow/schedule-routes.js");
      await expect(setAgentSchedule("n1", "nodes/agents/curator", { every_minutes: 60 }, "p@x.test")).rejects.toThrow("FEATURE_WORKFLOW_PLANE");
    } finally {
      if (was !== undefined) process.env.FEATURE_WORKFLOW_PLANE = was;
    }
  });
});
