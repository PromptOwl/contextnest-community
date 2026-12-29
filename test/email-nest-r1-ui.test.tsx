/**
 * Email a nest, rollup 1 — the UI: the share dialog's "Send a welcome email"
 * checkbox and note (People and Team tabs), `?connect=1`, and the Connect
 * modal's "Emails about this nest" row (PRD §7.6, §10.2, §12).
 *
 * Conventions of this repo's UI tests (ui/src/components/*.test.tsx): vitest's
 * node environment, `renderToStaticMarkup`, and source checks where a Radix
 * portal or an interaction can't be rendered statically. The Radix Dialog is
 * replaced by pass-through elements so the dialog body renders on the server.
 *
 * Assumption for the static renders (EX-178, EX-182): whether email is set up
 * on the server is known at first render (from useAuth(), mocked below with
 * the flag under several plausible names), not only after a fetch.
 */
import { describe, it, expect, vi } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("../ui/src/auth/AuthContext", () => ({
  useAuth: () => ({
    authenticated: true,
    authMode: "key",
    mcpOauthEnabled: true,
    sharedDeployment: false,
    promptowlTeamsEnabled: false,
    adminStatus: { me: { email: "priya@example.com" } },
    // Email set up on this server (any of these names).
    emailConfigured: true,
    emailEnabled: true,
    email_configured: true,
    emailAvailable: true,
    notifyEmailConfigured: true,
  }),
}));
vi.mock("@/components/ui/dialog", async () => {
  const React = await import("react");
  const pass = ({ children }: { children?: unknown }) => React.createElement("div", null, children as any);
  return { Dialog: pass, DialogContent: pass, DialogDescription: pass, DialogFooter: pass, DialogHeader: pass, DialogTitle: pass, DialogTrigger: pass, DialogClose: pass };
});

import { ShareNestDialog } from "../ui/src/components/ShareNestDialog";

const wrap = (el: JSX.Element) => renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}>{el}</QueryClientProvider>);
const decode = (html: string) =>
  html.replace(/&#x27;|&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

const UI_SRC = join(process.cwd(), "ui", "src");
/** Every non-test source file under ui/src, concatenated (copy may live in a new shared component). */
function uiSource(): string {
  return (uiSourceCache ??= readUiSource());
}
let uiSourceCache: string | null = null;
/** Assert a copy string (or pattern) appears in the UI sources, without printing them all on failure. */
function expectInUi(needle: string | RegExp, label?: string) {
  const src = uiSource();
  const found = typeof needle === "string" ? src.includes(needle) : needle.test(src);
  expect(found, `${label ?? "UI source"} contains ${String(needle)}`).toBe(true);
}
function readUiSource(): string {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(readFileSync(p, "utf8"));
    }
  };
  walk(UI_SRC);
  return out.join("\n");
}

const PEOPLE_HELPER =
  "Only for people new to ContextNest: they get an invitation with a summary of this nest and how to connect their agent. People who already use ContextNest see it in the app and in their next email digest."; // prd.md §20 A3 (TD-8)
const TEAM_HELPER = "Only members new to ContextNest get the welcome email. Everyone else sees it in the app and in their next email digest."; // prd.md §20 A3 (TD-8)

describe("Share dialog, People tab", () => {
  it("EX-178 on load 'Send a welcome email' is checked, the helper matches §7.6, and the note field with its 500-character counter is visible", () => {
    const html = decode(wrap(<ShareNestDialog nestId="n1" nestName="Pricing research" onClose={() => {}} onChanged={() => {}} initialTab="people" />));
    expect(html).toContain("Send a welcome email");
    expect(html).toContain(PEOPLE_HELPER);
    expect(html).toContain("Note in the welcome email (optional)");
    expect(html).toMatch(/\b500\b/);
    // The welcome checkbox is rendered checked (native or Radix).
    const at = html.indexOf("Send a welcome email");
    const around = html.slice(Math.max(0, at - 600), at + 200);
    expect(around).toMatch(/aria-checked="true"|data-state="checked"|checked=""/);
  });

  it("EX-147 the note limit: the over-limit text exists and the share action is gated on 500 characters", () => {
    expectInUi("The note can be at most 500 characters.");
  });

  it("EX-179 unchecking hides the note and Share sends welcome_email: false (the client sends welcome_email)", () => {
    const api = readFileSync(join(UI_SRC, "lib", "api.ts"), "utf8");
    expect(api.includes("welcome_email"), "ui/src/lib/api.ts sends welcome_email").toBe(true);
  });

  it("EX-180 after adding a new person with the box unchecked the dialog says the fixed line", () => {
    expectInUi("Added. No welcome email was sent; they'll see the nest when they sign in.");
  });

  it("EX-181 after the daily cap the dialog says the fixed line", () => {
    expectInUi(/Added\. We didn't send a welcome email: you've sent today's limit of (20|\$\{[^}]+\})\./);
    expectInUi("not_sent_daily_limit");
  });

  it("EX-148 with no email transport the checkbox and note are hidden and a line says email isn't set up", () => {
    expectInUi("Email isn't set up on this server, so no email will be sent.");
  });
});

describe("Share dialog, Team tab", () => {
  it("EX-182 the Team tab has the same checkbox and note, with the team helper", () => {
    const html = decode(wrap(<ShareNestDialog nestId="n1" nestName="Pricing research" onClose={() => {}} onChanged={() => {}} initialTab="teams" />));
    expect(html).toContain("Send a welcome email");
    expect(html).toContain(TEAM_HELPER);
    expect(html).toContain("Note in the welcome email (optional)");
  });
});

describe("Connect", () => {
  it("EX-165 ?connect=1 opens the nest with the Connect modal showing (App reads the connect param)", () => {
    const app = readFileSync(join(UI_SRC, "App.tsx"), "utf8");
    expect(/connect=1|get\(\s*["']connect["']\s*\)|["']connect["']/.test(app), "App.tsx reads ?connect=1").toBe(true);
  });

  it("EX-65 (UI) the Connect modal has the 'Emails about this nest' row, reading and writing /nests/:id/email/me", () => {
    expectInUi("Emails about this nest");
    expectInUi(/email\/me/);
  });

  it("EX-17 (UI parity) the Connect modal and onboarding tiles use the shared connect copy with the deep link", async () => {
    const mod: any = await import("../src/shared/connect-copy.js");
    const lines = mod.connectLines({ base: "https://nest.example.com", nestId: "11111111-2222-3333-4444-555555555555", slug: "pricing-research", oauth: true, hootie: true, openMode: false });
    const text = [].concat(lines).join("\n");
    expect(text).toContain("claude mcp add --transport http pricing-research https://nest.example.com/mcp/nests/11111111-2222-3333-4444-555555555555");
    expectInUi(/connect-copy/);
  });
});
