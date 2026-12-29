/** po-1691: the board name field selects its name on focus, so typing replaces "Untitled board". */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("po-1691: new board and Rename select the name", () => {
  it("the rename input selects its text when it takes focus", () => {
    const src = readFileSync(new URL("./MaturityBoard.tsx", import.meta.url), "utf8");
    const input = src.slice(src.indexOf("if (renaming?.id === b.id)"), src.indexOf("className=\"h-8 w-44 mb-1\""));
    expect(input).toContain("autoFocus");
    expect(input).toContain("onFocus={(e) => e.currentTarget.select()}");
  });
});
