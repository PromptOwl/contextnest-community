import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const page = readFileSync(fileURLToPath(new URL("./page.tsx", import.meta.url)), "utf8");
const tabsList = page.match(/<TabsList[^>]*>/)?.[0] ?? "";

describe("Server settings layout", () => {
  it("po-1433: the tab row wraps instead of running past the page", () => {
    expect(tabsList).toContain("flex-wrap");
    expect(tabsList).toContain("h-auto");
  });
  it("po-1453: the heading with Save and Unsaved changes sticks under the app header", () => {
    const heading = page.slice(page.indexOf("<PageTitle"), page.indexOf("Save changes"));
    expect(heading).toContain("sticky top-16");
    expect(heading).toContain("Unsaved changes");
  });
  it("po-1586: the Navigation color heading sits in the field's first column, level with the preview", () => {
    const card = page.slice(page.indexOf("<NavColorField"), page.indexOf("value={draft.nav_color"));
    expect(card).toContain("heading={");
    expect(card).toContain("Navigation color");
    const field = readFileSync(fileURLToPath(new URL("./NavColorField.tsx", import.meta.url)), "utf8");
    expect(field).toMatch(/sm:grid-cols-\[1fr_16rem\]" data-testid="settings-nav-color">\s*<div className="space-y-4">\s*\{heading\}/);
  });
});
