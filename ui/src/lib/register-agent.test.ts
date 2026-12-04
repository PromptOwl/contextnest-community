/** PO-1557: registering an outside agent is reachable where people meet
 *  agents. Who is offered it follows the server rule: owner or admin. */
import { describe, expect, it } from "vitest";
import { pickerState, registrableNests } from "./register-agent";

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
    expect(pickerState(true, 2, true)).toBe("list");
  });
  it("the @-picker's empty state offers Register an agent when the person may", () => {
    expect(pickerState(true, 0, true)).toBe("register");
  });
  it("EX-3: with no right to register, an empty search shows nothing, as before", () => {
    expect(pickerState(true, 0, false)).toBe("none");
  });
  it("no @ typed: nothing", () => {
    expect(pickerState(false, 0, true)).toBe("none");
  });
});
