import { describe, it, expect } from "vitest";
import { isSkippedDir, stripSharedRoot } from "./zip-root";

const paths = (ps: string[]) => stripSharedRoot(ps.map((path) => ({ path }))).map((f) => f.path);

describe("stripSharedRoot", () => {
  it("drops the folder a compressed-folder zip wraps everything in", () => {
    expect(paths(["my-nest/CONTEXT.md", "my-nest/notes/a.md"])).toEqual(["CONTEXT.md", "notes/a.md"]);
  });

  it("leaves an exported bundle's layout alone", () => {
    expect(paths(["CONTEXT.md", "nodes/a.md"])).toEqual(["CONTEXT.md", "nodes/a.md"]);
    expect(paths(["nodes/a.md", "nodes/b/c.md"])).toEqual(["nodes/a.md", "nodes/b/c.md"]);
  });

  it("leaves a zip with several top-level folders alone", () => {
    expect(paths(["a/x.md", "b/y.md"])).toEqual(["a/x.md", "b/y.md"]);
  });

  it("drops the wrapper of a macOS zip once its __MACOSX entries are skipped", () => {
    const entries = ["my-nest/context.md", "my-nest/a.md", "__MACOSX/my-nest/._context.md", "__MACOSX/my-nest/._a.md"];
    const kept = entries.filter((p) => !p.split("/").some(isSkippedDir));
    expect(paths(kept)).toEqual(["context.md", "a.md"]);
  });
});

describe("isSkippedDir", () => {
  it("skips macOS, hidden and derived folders but keeps history and config", () => {
    for (const d of ["__MACOSX", ".git", "node_modules", "_suggestions"]) expect(isSkippedDir(d)).toBe(true);
    for (const d of [".versions", ".context", "nodes", "notes"]) expect(isSkippedDir(d)).toBe(false);
  });
});
