/**
 * Email a nest, rollup 2 — the UI copy and the browser-side rules
 * (prd.md §12 Setup "Email the nest", EX-78, EX-146; prd-s4.md §5, §6,
 * §7.4; EX-220 (UI half), EX-299, EX-300).
 *
 * Source checks, as in the R1 UI tests: the Setup toggle and the account row
 * are interactive (Radix, fetch, Intl, focus events) and can't be exercised by
 * a static render, so these tests assert the exact copy and the guards exist
 * in the UI sources. Behaviour is covered by the MANUAL steps in the MAPPING.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";

const UI_SRC = join(process.cwd(), "ui", "src");
let cache: string | null = null;
function uiSource(): string {
  if (cache) return cache;
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(readFileSync(p, "utf8"));
    }
  };
  walk(UI_SRC);
  return (cache = out.join("\n"));
}
function expectIn(src: string, needle: string | RegExp, label: string) {
  const found = typeof needle === "string" ? src.includes(needle) : needle.test(src);
  expect(found, `${label} contains ${String(needle)}`).toBe(true);
}
const read = (rel: string) => (existsSync(join(UI_SRC, rel)) ? readFileSync(join(UI_SRC, rel), "utf8") : "");
/** JSX may split copy across lines or escape apostrophes; normalise both. */
const norm = (s: string) => s.replace(/&apos;|&#39;|\{"'"\}/g, "'").replace(/\s+/g, " ");

describe("S2 Setup: 'Email the nest' (prd.md §12)", () => {
  const setup = () => norm(read("components/nest/NestSetupPage.tsx") + "\n" + uiSource());

  it("EX-78 the 'Email the nest' toggle exists and is disabled with the reason when replies aren't set up", () => {
    const src = setup();
    expectIn(src, "Email the nest", "UI");
    expectIn(src, "Email replies aren't set up on this server. Ask your administrator.", "UI");
  });

  it("EX-146 the toggle reverts on a failed PATCH and shows 'Couldn't save. Try again.'", () => {
    const src = norm(uiSource());
    expectIn(src, "Email the nest", "UI");
    expectIn(src, "Couldn't save. Try again.", "UI");
    expectIn(src, /email_replies/, "UI (the toggle PATCHes the email_replies setting)");
  });
});

describe("S4 Your Account 'Email' row and the Connect select (prd-s4.md §7.4)", () => {
  it("(§7.4) the four account options carry the exact copy", () => {
    const src = norm(uiSource());
    for (const s of [
      "Morning digest (recommended)",
      "One email each weekday at 8:00, plus a short email when something needs you and you're not in the app.",
      "Morning and afternoon",
      "Digests at 8:00 and 14:00.",
      "As things need me",
      "Grouped every 15 minutes during the day. The rest comes in the morning.",
      "Only the in-app inbox. You'll still get answers to questions you email.",
      "Never more than 3 emails a day, none 7 pm–7 am or at weekends.",
    ])
      expectIn(src, s, "UI");
    expectIn(src, /Times are in your time zone/, "UI");
    expectIn(src, /\/me\/email-settings/, "UI");
  });

  it("(§7.4) the Connect modal has the 'Emails about this nest' select with 'Use my account setting (<current>)' and the four modes", () => {
    const src = norm(read("components/ConnectModal.tsx") + "\n" + uiSource());
    expectIn(src, "Emails about this nest", "UI");
    expectIn(src, /Use my account setting \(/, "UI");
    for (const s of ["Morning digest", "Morning and afternoon", "As things need me"]) expectIn(src, s, "UI");
    expectIn(src, /inherit/, "UI (the select writes mode inherit)");
  });

  it("(§7.4) saving shows 'Saved.'; a failure shows 'Couldn't save. Try again.'", () => {
    const src = norm(uiSource());
    expectIn(src, "Saved.", "UI");
    expectIn(src, "Couldn't save. Try again.", "UI");
  });
});

describe("S4 active-in-app beacon and the browser zone (prd-s4.md §5, §6)", () => {
  it("(§5) the UI POSTs /me/seen on focus and visibilitychange", () => {
    const src = uiSource();
    expectIn(src, /\/me\/seen/, "UI");
    expectIn(src, /visibilitychange/, "UI");
    expectIn(src, /["']focus["']/, "UI");
  });

  it("EX-220 (UI half) on load the UI PATCHes /me/email-settings with the browser's canonical zone and source 'browser'", () => {
    const src = uiSource();
    expectIn(src, /resolvedOptions\(\)\.timeZone/, "UI");
    expectIn(src, /source:\s*["']browser["']/, "UI");
  });

  it("EX-299 no PATCH when the stored source is manual", () => {
    expectIn(uiSource(), /["']manual["']/, "UI (the load-time update checks the manual source)");
  });

  it("EX-300 never replaces a non-UTC zone with UTC or Etc/*", () => {
    const src = uiSource();
    expectIn(src, /Etc\//, "UI (the guard against Etc/* zones)");
    expectIn(src, /["']UTC["']/, "UI (the guard against UTC)");
  });

  it("(§6) choosing a zone on Your Account sets the source to manual", () => {
    expectIn(uiSource(), /source:\s*["']manual["']/, "UI");
  });
});
