/** PO-1557: adding an agent is reachable where people meet agents. Who is
 *  offered it follows the hire rule: writers may hire an agent they run. */
import { describe, expect, it } from "vitest";
import { addableNests, agentHandle, agentSetup, contactState, NO_CONTACT_MS, pickerState, registeredLine } from "./register-agent";

const rows = [
  { id: "n1", name: "Fernhill", is_owner: true, permission: "owner" },
  { id: "n2", name: "Partners", is_owner: false, permission: "admin", roles: ["admin"] },
  { id: "n3", name: "Sales", is_owner: false, permission: "write", roles: ["editor"] },
  { id: "n4", name: "Board", is_owner: false, permission: "read", roles: ["viewer"] },
  { id: "n5", name: "Review desk", is_owner: false, permission: "read", roles: ["reviewer"] },
];

describe("po-1557 addableNests", () => {
  it("EX-1: the owner's, admin's and writer's nests are offered, by name", () => {
    expect(addableNests(rows, true)).toEqual([
      { id: "n1", name: "Fernhill" },
      { id: "n2", name: "Partners" },
      { id: "n3", name: "Sales" },
    ]);
  });

  it("EX-3 (denied): a viewer or a reviewer is offered nothing", () => {
    expect(addableNests(rows.slice(3), true)).toEqual([]);
  });

  it("nothing is offered while hiring is off on the server (the route would 404)", () => {
    expect(addableNests(rows, false)).toEqual([]);
  });

  it("archived nests are not offered", () => {
    expect(addableNests([{ ...rows[0], archived_at: "2026-11-01T00:00:00Z" }], true)).toEqual([]);
  });
});

describe("po-1557 pickerState", () => {
  it("shows matches when there are any", () => {
    expect(pickerState("Mu", 2, true)).toBe("list");
  });
  it("the @-picker's empty state offers Register an agent when the person may", () => {
    expect(pickerState("Muse", 0, true)).toBe("register");
  });
  it("EX-3: with no right to register, an empty search shows nothing, as before", () => {
    expect(pickerState("Muse", 0, false)).toBe("none");
  });
  it("no @ typed: nothing", () => {
    expect(pickerState(null, 0, true)).toBe("none");
  });
});

describe("po-1557 review fixes", () => {
  it("EX-1: an admin by permission is offered, even when the role list says less", () => {
    expect(addableNests([{ id: "n6", name: "Ops", is_owner: false, permission: "admin", roles: ["viewer"] }], true)).toEqual([{ id: "n6", name: "Ops" }]);
  });

  it("a bare @ with nothing typed offers nothing", () => {
    expect(pickerState("", 0, true)).toBe("none");
    expect(pickerState("  ", 0, true)).toBe("none");
  });

  it("EX-1: after Register, the id and the next step", () => {
    expect(registeredLine({ node_id: "nodes/agents/grok", created: true }, "Fernhill")).toBe(
      "Registered as nodes/agents/grok. Next, create a key for Fernhill with write access and use it in the agent's setup.",
    );
  });

  it("EX-4: the name is taken: told who has it, and that no second agent was made", () => {
    const line = registeredLine({ node_id: "nodes/agents/grok", created: false, owner: "misha@fernhill.test" }, "Fernhill");
    expect(line).toContain("That name is already registered as nodes/agents/grok by misha@fernhill.test.");
    expect(line).toContain("No second agent was made.");
  });

  it("EX-4: an older agent with no recorded owner still reads cleanly", () => {
    expect(registeredLine({ node_id: "nodes/agents/grok", created: false, owner: null }, "Fernhill")).toContain(
      "already registered as nodes/agents/grok. No second agent was made.",
    );
  });
});

describe("po-1557 add an agent", () => {
  const hiredAt = "2026-12-08 10:00:00";
  const t0 = Date.parse("2026-12-08T10:00:00Z");

  it("EX-1: the handle follows the server rule", () => {
    expect(agentHandle("Grok")).toBe("grok");
    expect(agentHandle("@Claude Code (Priya)")).toBe("claude-code-priya");
    expect(agentHandle("  ")).toBe("");
  });

  it("EX-1: the setup for the agent's own tool carries its key", () => {
    const cmd = agentSetup("claude-code", "grok", "https://cn.test/nests/n1/mcp", "cnst_abc");
    expect(cmd).toBe('claude mcp add --transport http grok https://cn.test/nests/n1/mcp --header "Authorization: Bearer cnst_abc"');
    expect(JSON.parse(agentSetup("other", "grok", "https://cn.test/nests/n1/mcp", "cnst_abc"))).toEqual({
      mcpServers: { grok: { url: "https://cn.test/nests/n1/mcp", headers: { Authorization: "Bearer cnst_abc" } } },
    });
  });

  it("EX-1: waiting for first contact, with no claim before it", () => {
    expect(contactState(null, hiredAt, t0 + 60_000)).toEqual({ kind: "waiting" });
  });

  it("EX-2: connected, with the time of the first call", () => {
    expect(contactState("2026-12-08 10:03:00", hiredAt, t0 + 60_000)).toEqual({ kind: "connected", at: new Date("2026-12-08T10:03:00Z") });
  });

  it("EX-10: no contact in 10 minutes says what to check instead of spinning", () => {
    expect(contactState(null, hiredAt, t0 + NO_CONTACT_MS - 1).kind).toBe("waiting");
    expect(contactState(null, hiredAt, t0 + NO_CONTACT_MS).kind).toBe("stuck");
  });
});
