/**
 * Suggested next steps (PO-1654, EX-21.12): chips built from the turn, never
 * by a model, offered only where the person may change things.
 */
import { describe, it, expect } from "vitest";
import { nextSteps, MAX_NEXT_STEPS } from "../src/hootie/next-steps.js";

// The person's nests with their permission, as the principal holds them.
const scope = {
  nests: new Map([
    ["fern", { id: "fern", name: "Fernhill", permission: "owner" as any, pinned: true, document_count: 3 }],
    ["jun", { id: "jun", name: "Juniper", permission: "read" as any, pinned: false, document_count: 2 }],
  ]),
};
const dana = { email: "dana@fernhill.test", name: "Dana Ortiz", nests: [{ id: "fern", name: "Fernhill" }] };
const tools = new Set(["context_update", "context_create", "send_message", "call_tool"]);

describe("EX-21.12: chips from the turn", () => {
  it("a cited task and a named colleague: Assign to Dana, then Draft the reply", () => {
    const out = nextSteps({ cited: [{ id: "nodes/t", title: "Quote", type: "task", nest_id: "fern" }], named: [dana], scope, tools, proposed: false });
    expect(out.map((s) => s.label)).toEqual(["Assign to Dana", "Draft the reply"]);
    expect(out[0]).toMatchObject({ ask: "Assign “Quote” to Dana Ortiz.", tool: "context_update" });
  });

  it("(denied) nothing that changes a nest the person only reads", () => {
    const out = nextSteps({ cited: [{ id: "nodes/t", title: "Quote", type: "task", nest_id: "jun" }, { id: "nodes/v", title: "Board", type: "view", nest_id: "jun" }], named: [], scope, tools, proposed: false });
    expect(out).toEqual([]);
  });

  it("a view: Pin for the team; a document: Make it a task; never more than three", () => {
    const out = nextSteps({
      cited: [{ id: "nodes/v", title: "Launch board", type: "view", nest_id: "fern" }, { id: "nodes/d", title: "Notes", type: "document", nest_id: "fern" }, { id: "nodes/t", title: "Quote", type: "task", nest_id: "fern" }],
      named: [dana],
      scope,
      tools,
      proposed: false,
    });
    expect(out.length).toBeLessThanOrEqual(MAX_NEXT_STEPS);
    expect(out.map((s) => s.label)).toEqual(["Assign to Dana", "Draft the reply", "Pin for the team"]);
  });

  it("a turn that already proposed a change offers none: the card is the next step", () => {
    expect(nextSteps({ cited: [{ id: "nodes/t", title: "Quote", type: "task", nest_id: "fern" }], named: [dana], scope, tools, proposed: true })).toEqual([]);
  });

  it("only steps whose tool the turn had", () => {
    expect(nextSteps({ cited: [{ id: "nodes/t", title: "Quote", type: "task", nest_id: "fern" }], named: [dana], scope, tools: new Set(), proposed: false })).toEqual([]);
  });
});
