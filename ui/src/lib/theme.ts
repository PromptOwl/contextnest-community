/**
 * Light, Dark, As my computer: a person's choice, kept in this browser and
 * never sent to the server. Dark is the class `dark` on <html>: the color
 * tokens in index.css and Tailwind's `dark:` styles follow it. `theme=dark` or
 * `theme=light` in the address sets the look of that page and is not stored.
 *
 * A small script in the head of ui/index.html applies the same rules before
 * anything is drawn. Change them in both places.
 */
import { useSyncExternalStore } from "react";

export type ThemeChoice = "light" | "dark" | "system";
export type Look = "light" | "dark";

export const THEME_KEY = "cn.theme";

export const THEME_CHOICES: { value: ThemeChoice; label: string }[] = [
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
  { value: "system", label: "As my computer" },
];

export function parseThemeChoice(stored: string | null | undefined): ThemeChoice {
  return stored === "dark" || stored === "system" ? stored : "light";
}

export function themeFromAddress(search: string): Look | null {
  const asked = new URLSearchParams(search).get("theme");
  return asked === "dark" || asked === "light" ? asked : null;
}

export function lookFor({ choice, computerIsDark, search }: { choice: ThemeChoice; computerIsDark: boolean; search: string }): Look {
  return themeFromAddress(search) ?? (choice === "system" ? (computerIsDark ? "dark" : "light") : choice);
}

// ── This page ─────────────────────────────────────────────────────────────

/** Held here too: a browser that stores nothing keeps the choice while the page is open. */
let choice: ThemeChoice = "light";
const listeners = new Set<() => void>();
const computer = () => window.matchMedia("(prefers-color-scheme: dark)");

function show(look: Look) {
  document.documentElement.classList.toggle("dark", look === "dark");
  listeners.forEach((changed) => changed());
}
const apply = () => show(lookFor({ choice, computerIsDark: computer().matches, search: window.location.search }));

/** Once, before the first render. */
export function startTheme() {
  try {
    choice = parseThemeChoice(localStorage.getItem(THEME_KEY));
  } catch {
    /* no storage: Light */
  }
  apply();
  computer().addEventListener("change", apply);
  // Paper is always light.
  window.addEventListener("beforeprint", () => show("light"));
  window.addEventListener("afterprint", apply);
}

export function chooseTheme(next: ThemeChoice) {
  choice = next;
  try {
    localStorage.setItem(THEME_KEY, next);
  } catch {
    /* no storage: it holds until the page closes */
  }
  apply();
}

const subscribe = (changed: () => void) => {
  listeners.add(changed);
  return () => void listeners.delete(changed);
};

export const useThemeChoice = (): ThemeChoice => useSyncExternalStore(subscribe, () => choice, () => "light");

/** The look on screen now. */
export const useLook = (): Look =>
  useSyncExternalStore(subscribe, () => (document.documentElement.classList.contains("dark") ? "dark" : "light"), () => "light");
