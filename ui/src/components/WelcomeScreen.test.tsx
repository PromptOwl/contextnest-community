import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { OnboardingState } from "../lib/onboarding";

// The final first-run flow: what the welcome screen shows before anyone clicks.
// The step logic is unit-tested in lib/first-run.test.ts; this renders the screen.

vi.mock("../lib/analytics", () => ({ track: () => {} }));

import { WelcomeScreen } from "./WelcomeScreen";

const base: OnboardingState = {
  enabled: true,
  show: true,
  first_run: true,
  shared_nests: 0,
  dismissed: false,
  nest: null,
  can_create_nest: true,
  suggested_nest_name: "Pia's nest",
  server_url: "https://nest.promptowl.ai",
  open_mode: false,
  mcp_oauth_enabled: true,
  hootie_enabled: true,
  distill: { enabled: true, model_available: true, mode: "server" },
  connectors: {
    slack: { configured: false, can_connect: false, connected: false, admin_settings_path: null, reason: "A server admin must configure Slack first.", disclosure: "", contacts: [] },
  },
  sources: { github: false, gdrive: false },
};

const nest = (createdAt: string) => ({
  id: "n1",
  name: "Pia's nest",
  mcp_url: "https://nest.promptowl.ai/nests/n1/mcp",
  server_mcp_url: "https://nest.promptowl.ai/mcp",
  created_at: createdAt,
});

const render = (state: OnboardingState) => {
  const qc = new QueryClient();
  qc.setQueryData(["recipes"], { recipes: [] });
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <WelcomeScreen state={state} logoUrl="/logo.svg" userName="Pia Park" onOpenNest={() => {}} onManageKeys={() => {}} onClosed={() => {}} />
    </QueryClientProvider>,
  );
};

const order = (html: string, words: string[]) => words.map((w) => html.indexOf(w));

describe("the welcome screen, final flow", () => {
  it("EX-1 opens on Start with your website for a first run, with the six roles and every later step named in order", () => {
    const html = render(base);
    expect(html).toContain("Welcome, Pia");
    expect(html).toContain('data-testid="welcome-website"');
    for (const r of ["Developer", "Marketer", "Product", "Strategy", "Operations", "Service"]) expect(html).toContain(`>${r}<`);
    expect(html).toContain("Build my nest");
    const at = order(html, [
      "Start with your website",
      "Watch it learn",
      "Check five facts",
      "Ask it something",
      "Pick what this nest is for",
      "Where else should your nest learn from?",
      "Use your nest from Claude",
      "Invite a reviewer",
    ]);
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    // No checklist before there is a nest, and no jargon on the first screen.
    expect(html).not.toContain('data-testid="setup-checklist"');
    expect(html).not.toMatch(/\bMCP\b|harness|governance|Distill a source/);
  });

  it("EX-12 shows the setup checklist once the nest exists", () => {
    const html = render({ ...base, nest: nest(new Date().toISOString()) });
    expect(html).toContain('data-testid="setup-checklist"');
    for (const l of ["Add your website", "Add more sources", "Connect your AI tool", "Ask your first question"]) expect(html).toContain(l);
    expect(html).toContain("Read my website");
  });

  it("EX-13 suggests Slack only once the nest is a few days old", () => {
    expect(render({ ...base, nest: nest(new Date().toISOString()) })).not.toContain('data-testid="welcome-later"');
    expect(render({ ...base, nest: nest(new Date(Date.now() - 4 * 86_400_000).toISOString()) })).toContain('data-testid="welcome-later"');
  });

  it("tells someone who cannot create a nest who can", () => {
    const html = render({ ...base, can_create_nest: false });
    expect(html).toContain("Only a server admin can create nests on this server.");
    expect(html).not.toContain('data-testid="welcome-website"');
  });

  it("keeps Skip and Done, which the e2e suite and the gate rely on", () => {
    const html = render(base);
    expect(html).toContain('data-testid="welcome-screen"');
    expect(html).toContain('data-testid="welcome-skip"');
    expect(html).toContain('data-testid="welcome-done"');
  });
});
