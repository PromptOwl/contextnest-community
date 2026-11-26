import { describe, expect, it } from "vitest";
import { distillPath, pickNest, readDistillReturn, repoName, writableNests } from "./distill";
import { nestIdFromLocation } from "./nest-url";

describe("the Distill page address", () => {
  it("brings the form values back, and removes them from the query", () => {
    const path = distillPath({ into: "n1", source: "github", repo: "acme/widgets", ref: "feature/x" });
    const got = readDistillReturn(`${path.slice("/distill".length)}&connected=github&keep=1`);
    expect(got).toEqual({ into: "n1", source: "github", repo: "acme/widgets", ref: "feature/x", connected: "github", connectError: null, clean: "?keep=1" });
    expect(distillPath({})).toBe("/distill");
  });
  it("does not read as a link to a nest, which would open the nest and not the page", () => {
    const url = new URL(distillPath({ into: "n1" }), "http://app.test");
    expect(nestIdFromLocation(url)).toBeNull();
  });
});

describe("the repository field", () => {
  it.each(["acme/widgets", " acme/widgets ", "https://github.com/acme/widgets", "http://www.github.com/acme/widgets.git", "github.com/acme/widgets/tree/feature/x", "git@github.com:acme/widgets.git", "https://github.com/acme/widgets?tab=readme"])(
    "reads %j as acme/widgets, so a pasted private repository shows the notice",
    (input) => expect(repoName(input)).toBe("acme/widgets"),
  );
  it("keeps a search as it is", () => {
    expect(repoName("widg")).toBe("widg");
    expect(repoName("https://gitlab.com/acme/widgets")).toBe("https://gitlab.com/acme/widgets");
  });
});

describe("the nest picker", () => {
  const nests = writableNests([
    { id: "own", name: "Own", is_owner: true },
    { id: "edit", name: "Edit", permission: "write" },
    { id: "read", name: "Read", permission: "read" },
    { id: "old", name: "Old", permission: "owner", archived_at: "2026-01-01" },
  ]);
  it("lists the nests with edit access that are not archived", () => {
    expect(nests.map((n) => n.id)).toEqual(["own", "edit"]);
  });
  it("keeps a valid choice, drops one the person cannot write to, and picks the only nest", () => {
    expect(pickNest("edit", nests)).toBe("edit");
    expect(pickNest("read", nests)).toBeNull();
    expect(pickNest(null, nests)).toBeNull();
    expect(pickNest(null, nests.slice(0, 1))).toBe("own");
  });
});
