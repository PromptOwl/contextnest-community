/** The rename offered after a restore whose title was taken (po-1813). */
import { describe, expect, it } from "vitest";
import { titleClashProblem } from "./TitleClashDialog";

describe("po-1813: titleClashProblem", () => {
  it("refuses a blank title and the shared one, case and spaces ignored", () => {
    expect(titleClashProblem("  ", "Gamma")).toBe("Enter a title.");
    expect(titleClashProblem(" gamma ", "Gamma")).toMatch(/already uses this title/);
  });
  it("accepts any other title", () => {
    expect(titleClashProblem("Gamma (restored)", "Gamma")).toBeNull();
  });
});
