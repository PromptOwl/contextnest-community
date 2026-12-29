import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { displayNameFor, requesterName } from "./person-name";

const people = [
  { email: "alan11345@swagpapa.com", name: "Alan11345" },
  { email: "nobody@acme.com", name: null },
];

describe("displayNameFor", () => {
  it("shows the display name instead of the email", () => {
    expect(displayNameFor("alan11345@swagpapa.com", people)).toBe("Alan11345");
  });
  it("matches the email case-insensitively", () => {
    expect(displayNameFor("Alan11345@SwagPapa.com", people)).toBe("Alan11345");
  });
  it("po-1882: falls back to the part before the at sign with no name, no match, or no roster", () => {
    expect(displayNameFor("nobody@acme.com", people)).toBe("nobody");
    expect(displayNameFor("ghost@acme.com", people)).toBe("ghost");
    expect(displayNameFor("ghost@acme.com")).toBe("ghost");
  });
});

describe("displayNameFor: agents", () => {
  it("never shows an agent's internal address", () => {
    expect(displayNameFor("persona-73ecb465@agents.invalid")).toBe("Agent");
    expect(displayNameFor("persona-1@agents.invalid", [{ email: "persona-1@agents.invalid", name: "General ears" }])).toBe("General ears");
  });
});

describe("PO-1640 requesterName", () => {
  it("EX-N4 the server's display name wins", () => {
    expect(requesterName({ requested_by: "dana@fernhill.test", requested_by_name: "Dana Ortiz" })).toBe("Dana Ortiz");
  });
  it("EX-N2 no display name: the roster's, else the part before the at sign (po-1882)", () => {
    expect(requesterName({ requested_by: "quinn@fernhill.test", requested_by_name: null })).toBe("quinn");
    expect(requesterName({ requested_by: "dana@fernhill.test" }, [{ email: "Dana@fernhill.test", name: "Dana Ortiz" }])).toBe("Dana Ortiz");
  });
});

// Red team 2026-12-07: three places still printed the raw address.
describe("PO-1640 fix: the deny and delete dialogs and the nest's deletion requests name the person", () => {
  const src = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");
  it("My Work's deny dialog and deletion dialog use requesterName", () => {
    const page = src("pages/app/my-work/page.tsx");
    expect(page).toContain("title={`Decline ${requesterName(denyAccessTarget)}'s request?`}");
    expect(page).toContain("description={`${requesterName(deletionTarget)} asked for this:");
    expect(page).not.toMatch(/\$\{(denyAccessTarget|deletionTarget)\.requested_by\}/);
  });
  // The nest's Review tab became the Stream (PO-1629): its deletion and
  // access requests name the person by display name there.
  it("the nest's deletion request rows use the person's display name", () => {
    const stream = src("components/nest/NestStream.tsx");
    expect(stream).toContain("const by = who(item.by_name, item.by);");
  });
});
