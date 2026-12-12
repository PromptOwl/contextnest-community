/**
 * PO-1649: every place Hootie opens a cited source asks for the read view.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const src = (p: string) => readFileSync(resolve(__dirname, "..", p), "utf8");

describe("Hootie's sources open in the read view (PO-1649)", () => {
  it("EX-1: Home's Hootie (the chat page) opens a source with { read: true }", () => {
    const page = src("pages/app/chat/page.tsx");
    const hootie = page.slice(page.indexOf("<HootiePanel"), page.indexOf("/>", page.indexOf("<HootiePanel")));
    expect(hootie).toMatch(/onOpenNode=\{\(nestId, nodeId\) => openReview\(.*nodeId, \{ read: true \}\)\}/);
  });
  it("EX-2: the nest's Hootie panel opens a source in the read view", () => {
    const app = src("App.tsx");
    const fn = app.slice(app.indexOf("const openNodeFromHootie"), app.indexOf("const hootieScope"));
    expect(fn.match(/read: true/g)?.length).toBe(2);
  });
  it("the document page hands the choice to the editor, and openReview carries it", () => {
    const app = src("App.tsx");
    expect(app).toMatch(/startInRead=\{doc\.read\}/);
    expect(app).toMatch(/read: opts\?\.read/);
  });
});
