import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mayCreateDocuments } from "./new-document";

describe("PO-1791: New document is offered only to someone who may write", () => {
  it("EX-3: an editor gets it", () => expect(mayCreateDocuments(true)).toBe(true));
  it("EX-1/EX-4: a reader gets no control", () => expect(mayCreateDocuments(false)).toBe(false));
  it("not known yet: no control until the nest answers", () => expect(mayCreateDocuments(null)).toBe(false));

  const app = readFileSync(join(__dirname, "..", "App.tsx"), "utf8");
  it("the sidebar's New document is gated on it", () => {
    expect(app).toMatch(/onNewDocument=\{\s*!\("nestId" in cur\) \|\| !mayCreateDocuments\(nestCanEdit\)/);
  });
  it("EX-2: a reader who opens the new-document URL gets a refusal, not the editor", () => {
    expect(app).toContain("You can't create documents here");
  });
});
