import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { listPlace, nestViewAt } from "./doc-back";

describe("PO-1696: Back from a document returns to where the list stood", () => {
  it("AC-1: a folder is kept, and reopens the Documents list on it", () => {
    expect(nestViewAt(listPlace("nodes/pricing", "", [])!)).toEqual({ tab: "documents", initialFolder: "nodes/pricing" });
  });

  it("AC-2: search and tags are kept with the folder", () => {
    const place = listPlace("nodes/gtm", "plan", ["#q4", "#draft"])!;
    expect(nestViewAt(place)).toEqual({ tab: "documents", initialFolder: "nodes/gtm", initialSearch: "plan", initialTags: ["#q4", "#draft"] });
  });

  it("AC-5: no folder, search or tags: no place, so Back keeps landing on the Documents tab", () => {
    expect(listPlace(null, "  ", [])).toBeUndefined();
  });

  it("the tags are a copy, so a later filter change can't move Back's target", () => {
    const tags = ["#a"];
    const place = listPlace(null, "", tags)!;
    tags.push("#b");
    expect(place.tags).toEqual(["#a"]);
  });

  const read = (...p: string[]) => readFileSync(join(__dirname, "..", ...p), "utf8");
  it("the Documents list sends its place on every open, and App keeps it as returnTo", () => {
    expect(read("components", "nest", "DocumentsTab.tsx")).toContain("list: listPlace(folderFilter, filter.search, filter.tags)");
    expect(read("App.tsx")).toMatch(/opts\?\.list\s*\?\s*\{ returnTo: \{ page: "nest" as const[\s\S]*nestViewAt\(opts\.list\)/);
  });

  it("AC-3/AC-4: Back still pops the wiki-link breadcrumb first, then returnTo", () => {
    const app = read("App.tsx");
    const back = app.slice(app.indexOf("// Pop last ancestor when chain non-empty"));
    expect(back.indexOf("stack.length > 0")).toBeLessThan(back.indexOf("if (doc.returnTo)"));
  });
});
