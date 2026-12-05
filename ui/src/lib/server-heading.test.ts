import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { serverHeading, DEFAULT_SERVER_HEADING } from "./server-heading";

describe("PO-1642: the All nests heading", () => {
  it("EX-1: the configured community name wins", () => {
    expect(serverHeading("Fernhill", "Fernhill Labs")).toBe("Fernhill");
  });

  it("EX-2: falls back to the licence organization", () => {
    expect(serverHeading(null, "Fernhill Labs")).toBe("Fernhill Labs");
    expect(serverHeading(undefined, "Fernhill Labs")).toBe("Fernhill Labs");
  });

  it("EX-3: falls back to today's text when neither is set", () => {
    expect(DEFAULT_SERVER_HEADING).toBe("Your Community Server");
    expect(serverHeading(null, null)).toBe("Your Community Server");
    expect(serverHeading(undefined, undefined)).toBe("Your Community Server");
  });

  it("EX-4: a blank name counts as unset, and a name is trimmed", () => {
    expect(serverHeading("   ", "  ")).toBe("Your Community Server");
    expect(serverHeading("  ", " Fernhill Labs ")).toBe("Fernhill Labs");
    expect(serverHeading(" Fernhill ", null)).toBe("Fernhill");
  });

  it("the All nests page uses it instead of the hard-coded title", () => {
    const page = readFileSync(
      fileURLToPath(new URL("../pages/app/nests/page.tsx", import.meta.url)),
      "utf8",
    );
    expect(page).toContain("serverHeading(");
    expect(page).not.toMatch(/>\s*Your Community Server\s*</);
  });
});
