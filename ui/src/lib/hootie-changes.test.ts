/** The app frame beside Hootie reloads after a write (rollup 7, PROPOSED EX-5). */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { hootieChanged, onHootieChanged } from "./hootie-changes";

describe("a Confirm that changed something is heard", () => {
  it("EX-5: every listener hears it, until it stops listening", () => {
    const heard: string[] = [];
    const stopA = onHootieChanged(() => heard.push("a"));
    const stopB = onHootieChanged(() => heard.push("b"));
    hootieChanged();
    stopA();
    hootieChanged();
    stopB();
    hootieChanged();
    expect(heard).toEqual(["a", "b", "b"]);
  });

  it("EX-5: the Confirm card says so only when a change went through (a Cancel or a refused one says nothing)", () => {
    const card = readFileSync(join(__dirname, "../components/HootieCard.tsx"), "utf8");
    expect(card).toMatch(/if \(r\.results\.some\(\(x\) => x\.ok\)\) onChanged\?\.\(\)/);
    expect(card.match(/hootieChanged\(\)/g)?.length ?? 0).toBeGreaterThanOrEqual(1);
    const channel = readFileSync(join(__dirname, "../components/chat/ChannelConfirm.tsx"), "utf8");
    expect(channel).toMatch(/hootieChanged\(\)/);
  });

  it("EX-1/EX-5: the full-screen app with Hootie listens and reloads its frame; Hootie there asks about the view", () => {
    const page = readFileSync(join(__dirname, "../components/ViewNodePage.tsx"), "utf8");
    expect(page).toMatch(/onHootieChanged\(/);
    expect(page).toMatch(/<HootiePanel[^>]*inline[^>]*home[^>]*subject=\{/s);
    expect(page).toMatch(/data-testid="view-app-with-hootie"/);
  });

  it("EX-2: the With Hootie button shows only when Hootie is on and can answer", () => {
    const page = readFileSync(join(__dirname, "../components/ViewNodePage.tsx"), "utf8");
    expect(page).toMatch(/hootieEnabled && runnerKeyConfigured/);
    expect(page).toMatch(/data-testid="view-open-with-hootie"/);
  });
});
