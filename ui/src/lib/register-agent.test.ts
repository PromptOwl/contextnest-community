/** PO-1557: registering an outside agent is reachable where people meet
 *  agents. Who is offered it follows the server rule: owner or admin. */
import { describe, expect, it } from "vitest";
import { pickerState, registeredLine, registrableNests } from "./register-agent";

const rows = [
  { id: "n1", name: "Fernhill", is_owner: true, permission: "owner" },
  { id: "n2", name: "Partners", is_owner: false, permission: "admin", roles: ["admin"] },
  { id: "n3", name: "Sales", is_owner: false, permission: "write", roles: ["editor"] },
  { id: "n4", name: "Board", is_owner: false, permission: "read", roles: ["viewer"] },
  { id: "n5", name: "Review desk", is_owner: false, permission: "read", roles: ["reviewer"] },
];

describe("po-1557 registrableNests", () => {
  it("EX-1: the owner's and admin's nests are offered, by name", () => {
    expect(registrableNests(rows, true)).toEqual([
      { id: "n1", name: "Fernhill" },
      { id: "n2", name: "Partners" },
    ]);
  });

  it("EX-3 (denied): a viewer, an editor or a reviewer is offered nothing", () => {
    expect(registrableNests(rows.slice(2), true)).toEqual([]);
  });

  it("nothing is offered while the server has the workflow plane off (the route would 404)", () => {
    expect(registrableNests(rows, false)).toEqual([]);
  });

  it("archived nests are not offered", () => {
    expect(registrableNests([{ ...rows[0], archived_at: "2026-11-01T00:00:00Z" }], true)).toEqual([]);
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
    expect(registrableNests([{ id: "n6", name: "Ops", is_owner: false, permission: "admin", roles: ["editor"] }], true)).toEqual([{ id: "n6", name: "Ops" }]);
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
