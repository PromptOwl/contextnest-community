import { describe, it, expect } from "vitest";
import { mentionInviteFrom } from "./mention-invite";

// PO-1788: the write's report is needs_access + node_id + nest_level
// (it replaced PO-1625's not_in_nest / invite_action).
const dana = {
  name: "dana@fernhill.test",
  email: "dana@fernhill.test",
  display_name: "Dana Viewer",
  in_nest: true,
  can_add: ["document", "nest"],
};
const sal = { name: "sal@fernhill.test", email: "sal@fernhill.test", display_name: "Sal Outsider", in_nest: false, can_add: ["nest"] };
const DOC = "nodes/service-line";

describe("PO-1788: the add-person offer a write carries", () => {
  it("EX-1: a document save that names a reader offers the document and the nest", () => {
    const o = mentionInviteFrom(`/nests/n1/nodes/${encodeURIComponent(DOC)}`, "PATCH", {
      node: { id: DOC },
      needs_access: [dana],
      node_id: DOC,
      nest_level: "write",
    });
    expect(o).toEqual({ nestId: "n1", nodeId: DOC, nestLevel: "write", people: [dana] });
  });

  it("EX-7: several people come back as one offer, each with its own in_nest and can_add", () => {
    const o = mentionInviteFrom("/nests/n1/nodes", "POST", { needs_access: [dana, sal], node_id: DOC, nest_level: "write" });
    expect(o?.people).toEqual([dana, sal]);
    expect(o?.people.map((p) => p.in_nest)).toEqual([true, false]);
    expect(o?.people.map((p) => p.can_add)).toEqual([["document", "nest"], ["nest"]]);
  });

  it("EX-5 / EX-6: an empty can_add is kept (the popup offers Ask an owner)", () => {
    const ask = { ...dana, can_add: [] };
    const o = mentionInviteFrom(`/nests/n1/nodes/x/annotations`, "POST", { needs_access: [ask], node_id: "x", nest_level: "write" });
    expect(o?.people[0].can_add).toEqual([]);
    expect(o?.nodeId).toBe("x");
  });

  it("EX-16: a channel post carries nest_level read", () => {
    const o = mentionInviteFrom("/nests/n1/nodes/nodes%2Fchannels%2Fbuilds/annotations", "POST", {
      needs_access: [sal],
      node_id: "nodes/channels/builds",
      nest_level: "read",
    });
    expect(o).toEqual({ nestId: "n1", nodeId: "nodes/channels/builds", nestLevel: "read", people: [sal] });
  });

  it("an encoded nest id is decoded", () => {
    expect(mentionInviteFrom("/nests/n%201/nodes", "POST", { needs_access: [sal], node_id: DOC, nest_level: "write" })?.nestId).toBe("n 1");
  });

  it("no offer: a read, an empty or absent list (EX-9, EX-11, EX-12), the old PO-1625 keys, or a path outside a nest", () => {
    expect(mentionInviteFrom("/nests/n1/x", "GET", { needs_access: [sal], node_id: DOC, nest_level: "write" })).toBeNull();
    expect(mentionInviteFrom("/nests/n1/x", "POST", { needs_access: [], node_id: DOC, nest_level: "write" })).toBeNull();
    expect(mentionInviteFrom("/nests/n1/x", "POST", { node: { id: DOC } })).toBeNull();
    expect(mentionInviteFrom("/nests/n1/x", "POST", { not_in_nest: [sal], invite_action: "share" })).toBeNull();
    expect(mentionInviteFrom("/me/x", "POST", { needs_access: [sal], node_id: DOC, nest_level: "write" })).toBeNull();
    expect(mentionInviteFrom("/nests/n1/x", "POST", null)).toBeNull();
  });

  it("entries without an email are dropped; none left means no offer", () => {
    const o = mentionInviteFrom("/nests/n1/x", "POST", { needs_access: [{ name: "x" }, sal], node_id: DOC, nest_level: "write" });
    expect(o?.people).toEqual([sal]);
    expect(mentionInviteFrom("/nests/n1/x", "POST", { needs_access: [{ name: "x" }], node_id: DOC, nest_level: "write" })).toBeNull();
  });
});
