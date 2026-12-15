import { describe, expect, it } from "vitest";
import { addPeopleFor } from "./MembersPanel";

// Walk of PR #783, W-9: a reader in #general was offered "Add people" (and,
// in it, an outsider row that ends in "You cannot share").
const people = [
  { email: "priya@juniper.test", name: "Priya" },
  { email: "vic@juniper.test", name: "Vic" },
];
const everyone = new Set(people.map((p) => `person:${p.email}`));

describe("W-9: Add people only for what the role can add", () => {
  it("W-9: a reader with everyone already in the channel gets no Add people and no outsider row", () => {
    expect(addPeopleFor("read", people, everyone, "vic@juniper.test")).toEqual({ show: false, outsiders: false });
  });

  it("W-9: a reader may still add a nest person who is not in the channel yet (the server allows a member to)", () => {
    expect(addPeopleFor("read", people, new Set(["person:vic@juniper.test"]), "vic@juniper.test")).toEqual({ show: true, outsiders: false });
  });

  it("W-9: an editor or more always gets Add people, with the outsider row (EX-9)", () => {
    for (const role of ["write", "admin", "owner"]) expect(addPeopleFor(role, people, everyone, "priya@juniper.test")).toEqual({ show: true, outsiders: true });
    // Unknown role (still loading): nothing is shown and then taken away.
    expect(addPeopleFor(null, people, everyone, "priya@juniper.test").outsiders).toBe(false);
  });
});
