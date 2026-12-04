import { describe, expect, it } from "vitest";
import { NEW_NEST, distillPath, newNestName, pickNest, readDistillReturn, repoName, writableNests } from "./distill";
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
  it("defaults to a new nest when the person may create one, and keeps a valid choice", () => {
    expect(pickNest(null, nests, true)).toBe(NEW_NEST);
    expect(pickNest(null, nests.slice(0, 1), true)).toBe(NEW_NEST);
    expect(pickNest(NEW_NEST, nests, true)).toBe(NEW_NEST);
    expect(pickNest("read", nests, true)).toBe(NEW_NEST);
    expect(pickNest("edit", nests, true)).toBe("edit");
    expect(pickNest(NEW_NEST, nests.slice(0, 1), false)).toBe("own");
  });
  it("names a new nest after the source, and does not reuse a name", () => {
    expect(newNestName({ kind: "github", repo: "https://github.com/acme/widgets.git" }, [])).toBe("widgets");
    expect(newNestName({ kind: "github", repo: "acme/widgets" }, ["Widgets", "widgets 2"])).toBe("widgets 3");
    expect(newNestName({ kind: "site", url: "https://www.example.com/docs" }, [])).toBe("example.com");
    expect(newNestName({ kind: "mcp", what: 'the Notion page "Roadmap"' }, [])).toBe('the Notion page "Roadmap"');
    expect(newNestName({ kind: "mcp", what: "x".repeat(80) }, [])).toHaveLength(60);
    expect(newNestName({ kind: "mcp", what: "the private GitHub repository https://github.com/lelouch-make/test" }, [])).toBe("test");
    expect(newNestName({ kind: "mcp", what: "the page https://www.notion.so/" }, [])).toBe("notion.so");
    expect(newNestName({ kind: "mcp", what: "all the notes of the support team about the refund process for annual plans" }, [])).toBe(
      "all the notes of the support team about the refund process",
    );
    expect(newNestName({ kind: "site", url: "" }, [])).toBe("Distill");
  });
});
