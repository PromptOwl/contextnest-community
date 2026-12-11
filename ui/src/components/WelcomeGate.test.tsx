import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { readFileSync } from "node:fs";

// PO-1628 red-team fix (2026-12-07): the first-run welcome gate was written
// twice, once on Home and once on All nests. One gate, used by both.

vi.mock("../auth/AuthContext", () => ({ useAuth: () => ({ adminStatus: { me: { name: "Rita" } }, authMode: "password", logoUrl: null }) }));
vi.mock("../lib/app-nav", () => ({ useAppNav: () => ({ openNest: () => {}, manageKeys: () => {} }) }));
vi.mock("./WelcomeScreen", () => ({
  ONBOARDING_QUERY_KEY: ["onboarding"],
  WelcomeScreen: () => <div data-testid="welcome-screen">WELCOME</div>,
}));

import { WelcomeGate } from "./WelcomeGate";

const render = (state: unknown) => {
  const qc = new QueryClient();
  if (state !== undefined) qc.setQueryData(["onboarding"], state);
  return renderToStaticMarkup(
    <QueryClientProvider client={qc}>
      <WelcomeGate>
        <div>THE PAGE</div>
      </WelcomeGate>
    </QueryClientProvider>,
  );
};

describe("EX-25: the welcome gate", () => {
  it("a first run sees Getting started in place of the page", () => {
    const html = render({ show: true, enabled: true });
    expect(html).toContain("WELCOME");
    expect(html).not.toContain("THE PAGE");
  });
  it("anyone else sees the page", () => {
    const html = render({ show: false, enabled: true });
    expect(html).toContain("THE PAGE");
    expect(html).not.toContain("WELCOME");
  });
  it("holds the page until the gate is known, so a first run never sees it flash", () => {
    expect(render(undefined)).toBe("");
  });
  it("Home and All nests both use it, and neither draws the welcome screen itself", () => {
    for (const page of ["home", "nests"]) {
      const src = readFileSync(new URL(`../pages/app/${page}/page.tsx`, import.meta.url), "utf8");
      expect(src).toContain("<WelcomeGate");
      expect(src).not.toContain("<WelcomeScreen");
      expect(src).not.toContain("homeShowsWelcome");
    }
  });
});
