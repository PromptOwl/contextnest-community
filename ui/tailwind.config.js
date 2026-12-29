import { resolve, dirname } from "path";
import { fileURLToPath } from "url";
import tailwindcssAnimate from "tailwindcss-animate";
import tailwindcssTypography from "@tailwindcss/typography";
import palette from "tailwindcss/colors";

const __dirname = dirname(fileURLToPath(import.meta.url));

const TOP_BAR_STEPS = { sm: "48rem", md: "64rem", lg: "74rem", xl: "86rem", "2xl": "98rem" };

// Tailwind's own hues in Dark. `bg-amber-50 text-amber-800` is written for a white
// page: under .dark the pale fills become a tint of the page, the strong inks a
// light one. In Light each class is Tailwind's own value.
const HUES = ["slate", "gray", "zinc", "red", "orange", "amber", "yellow", "green", "emerald", "teal", "cyan", "sky", "blue", "indigo", "violet", "purple", "fuchsia", "pink", "rose"];
const PAGE = "#1e1b4b";
const channels = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const tint = (hue, part) => channels(hue).map((c, i) => Math.round(c * part + channels(PAGE)[i] * (1 - part)));
const INK = { red: "#ff8585", green: "#4ade9a", emerald: "#4ade9a", blue: "#a5b0ff" };
const ink = (hue) => channels(INK[hue] ?? palette[hue][300]);
const fill = (part) => (hue) => tint(palette[hue][500], part);
const DARK = {
  bg: { 50: fill(0.14), 100: fill(0.22), 200: fill(0.32), 600: (hue) => channels(palette[hue][700]) },
  text: Object.fromEntries([500, 600, 700, 800, 900].map((shade) => [shade, ink])),
  border: { 200: fill(0.45), 300: fill(0.55), 400: fill(0.7) },
};
/** The dark values, as variables on .dark. */
const darkHues = Object.fromEntries(
  Object.entries(DARK).flatMap(([use, shades]) => Object.entries(shades).flatMap(([shade, value]) => HUES.map((hue) => [`--${use}-${hue}-${shade}`, value(hue).join(" ")]))),
);
/** The same shades as Tailwind colors: the variable in Dark, Tailwind's value without it. */
const hues = (use) =>
  Object.fromEntries(HUES.map((hue) => [hue, Object.fromEntries(Object.keys(DARK[use]).map((shade) => [shade, `rgb(var(--${use}-${hue}-${shade}, ${channels(palette[hue][shade]).join(" ")}) / <alpha-value>)`]))]));

/** @type {import('tailwindcss').Config} */
export default {
  darkMode: ["class"],
  content: [
    resolve(__dirname, "index.html"),
    resolve(__dirname, "src/**/*.{js,ts,jsx,tsx}"),
  ],
  theme: {
    extend: {
      colors: {
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        card: {
          DEFAULT: "hsl(var(--card))",
          foreground: "hsl(var(--card-foreground))",
        },
        popover: {
          DEFAULT: "hsl(var(--popover))",
          foreground: "hsl(var(--popover-foreground))",
        },
        primary: {
          DEFAULT: "hsl(var(--primary))",
          foreground: "hsl(var(--primary-foreground))",
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary))",
          foreground: "hsl(var(--secondary-foreground))",
        },
        muted: {
          DEFAULT: "hsl(var(--muted))",
          foreground: "hsl(var(--muted-foreground))",
        },
        accent: {
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))",
        },
        destructive: {
          DEFAULT: "hsl(var(--destructive))",
          foreground: "hsl(var(--destructive-foreground))",
        },
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
      },
      backgroundColor: hues("bg"),
      gradientColorStops: hues("bg"),
      textColor: hues("text"),
      borderColor: hues("border"),
      borderRadius: {
        lg: "var(--radius)",
        md: "calc(var(--radius) - 2px)",
        sm: "calc(var(--radius) - 4px)",
      },
      keyframes: {
        "accordion-down": {
          from: { height: "0" },
          to: { height: "var(--radix-accordion-content-height)" },
        },
        "accordion-up": {
          from: { height: "var(--radix-accordion-content-height)" },
          to: { height: "0" },
        },
      },
      animation: {
        "accordion-down": "accordion-down 0.2s ease-out",
        "accordion-up": "accordion-up 0.2s ease-out",
      },
      // Distinguish links in prose (editor + read view). Default prose links
      // inherit body color, leaving them underline-only. Match wiki-link blue.
      typography: {
        DEFAULT: {
          css: {
            a: {
              color: "rgb(37, 99, 235)",
              fontWeight: "500",
              textUnderlineOffset: "2px",
              "&:hover": { color: "rgb(29, 78, 216)" },
            },
          },
        },
        invert: {
          css: {
            a: {
              color: "#a5b0ff",
              "&:hover": { color: "#c7ceff" },
            },
            "--tw-prose-invert-body": "hsl(var(--foreground))",
            "--tw-prose-invert-bullets": "hsl(var(--muted-foreground))",
            "--tw-prose-invert-counters": "hsl(var(--muted-foreground))",
            "--tw-prose-invert-hr": "hsl(var(--border))",
            "--tw-prose-invert-quote-borders": "hsl(var(--input))",
            "--tw-prose-invert-th-borders": "hsl(var(--input))",
            "--tw-prose-invert-td-borders": "hsl(var(--border))",
          },
        },
      },
    },
  },
  plugins: [
    ({ addBase }) => addBase({
      ".dark": darkHues,
      // A pale rail stays pale in Dark, so what is drawn on it keeps the hues of Light.
      ".dark [data-nav-pale]": Object.fromEntries(Object.keys(darkHues).map((name) => [name, "initial"])),
    }),
    tailwindcssAnimate,
    tailwindcssTypography,
    // The app's top bar (po-1454): what fits depends on the bar's own width,
    // not the window's, since the sidebar takes part of the window.
    ({ addVariant }) => {
      for (const [name, width] of Object.entries(TOP_BAR_STEPS)) {
        addVariant(`bar-${name}`, `@container topbar (min-width: ${width})`);
        addVariant(`bar-max-${name}`, `@container topbar (max-width: calc(${width} - 0.02px))`);
      }
    },
  ],
};
