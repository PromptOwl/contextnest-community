/**
 * Light, Dark, As my computer: the rules (ui/src/lib/theme.ts) and the dark
 * colors (the `.dark` tokens in ui/src/index.css), as plain values. What a
 * person sees of them is the e2e suite's (tests/features/dark-theme/).
 *
 * The contract:
 *   THEME_KEY                          where this browser keeps the choice
 *   THEME_CHOICES                      [{ value, label }], in the order shown
 *   parseThemeChoice(stored)           → "light" | "dark" | "system"
 *   themeFromAddress(search)           → "light" | "dark", or null
 *   lookFor({ choice, computerIsDark, search }) → "light" | "dark"
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { brandingToCssVars, contrastRatio } from "./branding";

type Choice = "light" | "dark" | "system";
type Look = "light" | "dark";
interface ThemeRules {
  THEME_KEY: string;
  THEME_CHOICES: { value: Choice; label: string }[];
  parseThemeChoice(stored: string | null | undefined): Choice;
  themeFromAddress(search: string): Look | null;
  lookFor(o: { choice: Choice; computerIsDark: boolean; search: string }): Look;
}

// Read this way, a missing module fails each rule by name and not the whole file.
const found = import.meta.glob("./theme.ts");
async function rules(): Promise<ThemeRules> {
  const load = found["./theme.ts"];
  if (!load) throw new Error("ui/src/lib/theme.ts does not exist yet: nothing holds the choice of Light, Dark or As my computer");
  return (await load()) as ThemeRules;
}

describe("the choice", () => {
  it("EX-1 EX-3 there are three, Light first, in these words", async () => {
    const { THEME_CHOICES } = await rules();
    expect(THEME_CHOICES.map(({ value, label }) => [value, label])).toEqual([
      ["light", "Light"],
      ["dark", "Dark"],
      ["system", "As my computer"],
    ]);
  });

  it("EX-1 a person who never chose has Light, and so has one whose stored value means nothing", async () => {
    const { parseThemeChoice } = await rules();
    for (const stored of [null, undefined, "", "DARK", "auto", "1", "{}", "dark "]) expect(parseThemeChoice(stored), String(stored)).toBe("light");
  });

  it("each choice is read back as it was stored, from one fixed place", async () => {
    const { parseThemeChoice, THEME_CHOICES, THEME_KEY } = await rules();
    for (const { value } of THEME_CHOICES) expect(parseThemeChoice(value)).toBe(value);
    expect(THEME_KEY).toBe("cn.theme");
  });
});

describe("the look", () => {
  it("EX-1 EX-2 Light and Dark hold whatever the computer says", async () => {
    const { lookFor } = await rules();
    for (const computerIsDark of [true, false]) {
      expect(lookFor({ choice: "light", computerIsDark, search: "" })).toBe("light");
      expect(lookFor({ choice: "dark", computerIsDark, search: "" })).toBe("dark");
    }
  });

  it("EX-3 As my computer is what the computer says", async () => {
    const { lookFor } = await rules();
    expect(lookFor({ choice: "system", computerIsDark: true, search: "" })).toBe("dark");
    expect(lookFor({ choice: "system", computerIsDark: false, search: "" })).toBe("light");
  });

  it("EX-7 the address comes before the choice and the computer, among other parameters too", async () => {
    const { lookFor } = await rules();
    for (const choice of ["light", "dark", "system"] as const)
      for (const computerIsDark of [true, false]) {
        expect(lookFor({ choice, computerIsDark, search: "?theme=dark" })).toBe("dark");
        expect(lookFor({ choice, computerIsDark, search: "?frame=none&theme=light&channel=general" })).toBe("light");
      }
  });

  it("EX-7 an address that names no look leaves the choice alone", async () => {
    const { lookFor, themeFromAddress } = await rules();
    for (const search of ["", "?", "?theme=", "?theme=system", "?theme=DARK", "?theme=dark%20", "?theme=blue", "?subtheme=dark", "?q=theme%3Ddark"]) {
      expect(themeFromAddress(search), search).toBeNull();
      expect(lookFor({ choice: "dark", computerIsDark: false, search }), search).toBe("dark");
      expect(lookFor({ choice: "light", computerIsDark: true, search }), search).toBe("light");
    }
  });
});

// ── The dark colors ───────────────────────────────────────────────────────

const css = readFileSync(new URL("../index.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");

/** The tokens a selector sets, all its blocks together. */
function tokens(selector: ":root" | ".dark"): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [, selectors, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!selectors.split(",").some((s) => s.trim() === selector)) continue;
    for (const [, name, value] of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[name] = value.trim();
  }
  return out;
}
/** "240 10% 4%" → "#09090b". */
function hex(triplet: string): string {
  const [h, s, l] = triplet.split(/\s+/).map(parseFloat);
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  return "#" + [0, 8, 4].map((n) => {
    const k = (n + h / 30) % 12;
    return Math.round((l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255).toString(16).padStart(2, "0");
  }).join("");
}
function darkColor(name: string): string {
  const value = tokens(".dark")[name];
  if (!value) throw new Error(`ui/src/index.css sets no ${name} under .dark: in Dark it stays the light one`);
  return hex(value);
}
const SURFACES = ["--background", "--card", "--popover"];

describe("EX-4 the dark tokens", () => {
  it("every color token of Light has a dark one", () => {
    const dark = tokens(".dark");
    const missing = Object.keys(tokens(":root")).filter((t) => t !== "--radius" && !dark[t]);
    expect(missing).toEqual([]);
  });

  for (const [text, on] of [
    ["--foreground", [...SURFACES, "--muted"]],
    ["--muted-foreground", [...SURFACES, "--muted"]],
    ["--primary", SURFACES],
    ["--destructive", SURFACES],
    ["--card-foreground", ["--card"]],
    ["--popover-foreground", ["--popover"]],
    ["--secondary-foreground", ["--secondary"]],
    ["--accent-foreground", ["--accent"]],
    ["--primary-foreground", ["--primary"]],
    ["--destructive-foreground", ["--destructive"]],
  ] as const) {
    it(`${text} can be read (4.5) on ${on.join(", ")}`, () => {
      for (const surface of on) expect(contrastRatio(darkColor(text), darkColor(surface)), `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5);
    });
  }

  it("the edge of a field (--input) and the focus ring (--ring) can be made out (3)", () => {
    for (const edge of ["--input", "--ring"]) for (const surface of SURFACES) expect(contrastRatio(darkColor(edge), darkColor(surface)), `${edge} on ${surface}`).toBeGreaterThanOrEqual(3);
  });

  it("the surfaces are dark", () => {
    for (const surface of [...SURFACES, "--muted", "--secondary", "--accent"]) expect(contrastRatio(darkColor(surface), "#000000"), surface).toBeLessThan(2);
  });
});

describe("EX-5 a nest's own color in Dark", () => {
  // A pale one, a dark one, a loud one, black, white, and one near the page's own.
  for (const accent of ["#fde68a", "#11226a", "#ff0044", "#000000", "#ffffff", "#18181b"]) {
    it(`${accent} as text can be read on the dark page and on its cards`, () => {
      const text = brandingToCssVars({ accent_color: accent }, "dark")["--reader-accent-text"];
      for (const surface of ["--background", "--card"]) expect(contrastRatio(text, darkColor(surface)), `${text} on ${surface}`).toBeGreaterThanOrEqual(4.5);
    });
  }
});
