import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { harnessById, renderHarnessDoc } from "./agent-connect-docs";
import { harnessTiles, type TileContext } from "./onboarding";
import { claudeConnectorSteps } from "./first-run";
import { cloudGuides } from "./setup-page";
import { nestSetupPrompt } from "./connect";

const serverUrl = "https://nest.example.com";
const nestUrl = `${serverUrl}/nests/n-1/mcp`;
const deepLink = `${serverUrl}/mcp/nests/n-1`;
const ctx: TileContext = {
  nest: { id: "n-1", name: "My nest", mcp_url: nestUrl, server_mcp_url: `${serverUrl}/mcp` },
  serverUrl,
  openMode: false,
  mcpOauthEnabled: true,
  hootieEnabled: true,
};
const plain = (text: string) => text.replace(/\*\*/g, "");

function expectCurrentMenus(text: string) {
  expect(text).toContain("Plugins");
  expect(text).toContain("Connectors");
  expect(text).toContain("+ Add");
  expect(text).toContain("Add custom connector");
  // The deliberately preserved lowercase /customize/connectors URL is allowed.
  expect(text).not.toMatch(/Customize|\bSettings → Connectors/);
}

function expectOrganizationSteps(text: string) {
  const copy = plain(text);
  expect(copy).toMatch(/Team and Enterprise/);
  expect(copy).toMatch(/Owner/);
  expect(copy).toContain("Organization settings → Connectors");
  expect(copy).toMatch(/members[\s\S]*Plugins → Connectors[\s\S]*Connect/);
}

describe("PO-1926 Claude Plugins setup copy", () => {
  it("EX-1 the panel label names Plugins, not Customize", () => {
    const claude = harnessById("claude-desktop")!;
    expect(claude.where).toBe("Plugins → Connectors → Add custom connector");
  });

  it.each([false, true])("EX-1 panel instructions use current menus and organization roles (open=%s)", (openMode) => {
    const copy = renderHarnessDoc(harnessById("claude-desktop")!, { serverUrl, openMode });
    expectCurrentMenus(copy);
    expectOrganizationSteps(copy);
    expect(plain(copy)).toContain("Custom → Web");
    expect(copy).toContain(`${serverUrl}/mcp`);
    expect(copy).toContain("[Open the settings page](https://claude.ai/customize/connectors)");
  });

  it("EX-1 the setup page reuses the updated Claude guide", () => {
    const guide = cloudGuides(serverUrl, "work").find((g) => g.id === "claude-desktop")!;
    expectCurrentMenus(guide.steps);
    expectOrganizationSteps(guide.steps);
    expect(guide.steps).toContain(renderHarnessDoc(harnessById("claude-desktop")!, { serverUrl }));
  });

  it.each([true, false])("EX-2 the Welcome tile uses Plugins and plan-specific steps (OAuth=%s)", (mcpOauthEnabled) => {
    const tile = harnessTiles({ ...ctx, mcpOauthEnabled }).find((t) => t.id === "claude")!;
    expectCurrentMenus(tile.steps);
    expectOrganizationSteps(tile.steps);
    expect(tile.connectUrl).toBe(mcpOauthEnabled ? deepLink : nestUrl);
    expect(tile.auth).toBe(mcpOauthEnabled ? "oauth" : "key");
    expect(tile.steps).toContain(mcpOauthEnabled ? deepLink : nestUrl);
    expect(tile.steps).toContain(mcpOauthEnabled ? "No key to paste" : "Bearer <your ContextNest API key>");
    if (mcpOauthEnabled) {
      expect(plain(tile.steps)).toContain("Continue");
      expect(plain(tile.steps)).toContain("Leave sign-in on OAuth");
    }
  });

  it.each([
    { oauth: true, openMode: false },
    { oauth: false, openMode: false },
    { oauth: false, openMode: true },
  ])("EX-2 current first-run fallback explains member connection ($oauth/$openMode)", (mode) => {
    const steps = claudeConnectorSteps({ serverMcpUrl: deepLink, nestMcpUrl: nestUrl, ...mode });
    expectCurrentMenus(steps);
    expectOrganizationSteps(steps);
    expect(steps).toContain(mode.oauth && !mode.openMode ? deepLink : nestUrl);
    if (mode.openMode) expect(steps).not.toMatch(/API key|Bearer|OAuth/);
    else expect(steps).toContain(mode.oauth ? "OAuth" : "Authorization: Bearer");
  });

  it("EX-3 the collapsed Connect dialog Claude connector paragraph names Plugins and owner/member steps", () => {
    // Source-level coverage follows this repo's node-only tests for collapsed
    // Radix content. Actual expansion/tab selection remains a browser QA check.
    const source = readFileSync(new URL("../components/ConnectModal.tsx", import.meta.url), "utf8");
    const start = source.indexOf("<strong>Claude connector</strong>");
    expect(start).toBeGreaterThan(-1);
    const paragraph = source.slice(start, source.indexOf("</p>", start))
      .replace(/<[^>]+>/g, "").replace(/\s+/g, " ");
    expectCurrentMenus(paragraph);
    expect(paragraph).toContain("Plugins → Connectors → + Add → Add custom connector");
    expectOrganizationSteps(paragraph);
    expect(source).toContain("mcpOauthEnabled ? nestDeepLink(serverUrl, nestId) : serverMcpUrl(serverUrl)");
  });

  it.each([false, true])("EX-4 agent handoff uses a Claude-specific Plugins path without changing read URLs (open=%s)", (openMode) => {
    const prompt = nestSetupPrompt("My nest", serverUrl, "n-1", openMode);
    expect(prompt).toContain("in Claude: Plugins → Connectors");
    expect(prompt).not.toContain("Settings → Connectors");
    expect(prompt).toContain(`${serverUrl}/nests/n-1/context`);
    expect(prompt).toContain(nestUrl);
    if (openMode) expect(prompt).not.toContain("Authorization: Bearer");
    else expect(prompt).toContain("Authorization: Bearer");
  });
});