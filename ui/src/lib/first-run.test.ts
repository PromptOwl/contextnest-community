import { describe, it, expect } from "vitest";
import {
  CLAUDE_PLUGIN_STEPS,
  FIRST_RUN_STEPS,
  FIRST_RUN_TOOLTIPS,
  claudeConnectorSteps,
  factPreview,
  factsSummary,
  factsToCheck,
  isEmail,
  nextStep,
  pluginFits,
  recipeCards,
  setupChecklist,
  slackSuggestionDue,
  sourceButtons,
  suggestedRecipe,
  uploadKind,
  uploadTitle,
  websiteUrl,
} from "./first-run";

describe("the steps", () => {
  it("EX-1 run in the onboarding doc's order for a signed-in person", () => {
    expect(FIRST_RUN_STEPS.map((s) => s.id)).toEqual(["website", "learn", "check", "ask", "recipe", "sources", "connect", "invite"]);
    expect(nextStep("ask")).toBe("recipe");
    expect(nextStep("invite")).toBeNull();
  });

  it("EX-1 use the plain words: no MCP, governance or distill jargon in a title or description", () => {
    for (const s of FIRST_RUN_STEPS) expect(`${s.title} ${s.description}`).not.toMatch(/\b(MCP|governance|governed|distill|steward|harness)\b/i);
    for (const t of Object.values(FIRST_RUN_TOOLTIPS)) expect(t).not.toMatch(/\b(MCP|governance|distill)\b/i);
  });
});

describe("1. Start with your website", () => {
  it("EX-2 takes a bare domain and adds https", () => {
    expect(websiteUrl("acme.com")).toBe("https://acme.com/");
    expect(websiteUrl("  https://www.acme.com/about ")).toBe("https://www.acme.com/about");
  });
  it("EX-2 refuses what is not a website", () => {
    for (const bad of ["", "acme", "not a url", "ftp://acme.com", "javascript:alert(1)", "mailto:a@acme.com"]) expect(websiteUrl(bad)).toBeNull();
  });
});

describe("3. Check five facts", () => {
  it("EX-4 shows the first five drafts", () => {
    const nodes = Array.from({ length: 8 }, (_, i) => ({ id: `n${i}`, title: `T${i}` }));
    expect(factsToCheck(nodes).map((n) => n.id)).toEqual(["n0", "n1", "n2", "n3", "n4"]);
    expect(factsToCheck(null)).toEqual([]);
  });
  it("EX-4 previews a draft as plain text, cut at a word", () => {
    expect(factPreview("---\ntitle: x\n---\n# Pricing\n\n**Pro** is [$12](https://a.test) a month. See [[Plans|our plans]].")).toBe("Pricing Pro is $12 a month. See our plans.");
    const long = factPreview("word ".repeat(100), 40);
    expect(long.length).toBeLessThanOrEqual(41);
    expect(long.endsWith("…")).toBe(true);
  });
  it("EX-4 sums up what was decided", () => {
    expect(factsSummary({ a: "approved", b: "removed" }, 5)).toBe("1 approved, 1 removed, 3 to go.");
    expect(factsSummary({ a: "approved", b: "approved" }, 2)).toBe("All 2 checked: 2 approved, 0 removed.");
  });
});

describe("5. Pick what this nest is for", () => {
  const offered = [{ id: "product-factory" }, { id: "gtm-factory" }, { id: "operations" }, { id: "ideation" }, { id: "blank" }];
  it("EX-6 shows five cards with one line each, Start blank last", () => {
    const cards = recipeCards(offered);
    expect(cards.map((c) => c.label)).toEqual(["Build products", "Run go-to-market", "Map how work flows", "Collect and rank ideas", "Start blank"]);
    for (const c of cards) expect(c.gets.length).toBeGreaterThan(10);
  });
  it("EX-6 leaves out a card whose recipe the server does not offer, but always offers Start blank", () => {
    expect(recipeCards([{ id: "operations" }]).map((c) => c.id)).toEqual(["operations", "blank"]);
    expect(recipeCards(null).map((c) => c.id)).toEqual(["blank"]);
  });
  it("EX-6 pre-picks the card closest to the role", () => {
    const cards = recipeCards(offered);
    expect(suggestedRecipe("Marketer", cards)).toBe("gtm-factory");
    expect(suggestedRecipe("Developer", cards)).toBe("product-factory");
    expect(suggestedRecipe("Operations", cards)).toBe("operations");
    expect(suggestedRecipe("Strategy", cards)).toBe("ideation");
    expect(suggestedRecipe(null, cards)).toBe("blank");
    expect(suggestedRecipe("Marketer", recipeCards([{ id: "operations" }]))).toBe("blank");
  });
});

describe("6. Add more sources", () => {
  it("EX-8 shows Upload files only until the server switches GitHub and Google Drive on", () => {
    expect(sourceButtons({ github: false, gdrive: false }).map((b) => b.id)).toEqual(["upload"]);
    expect(sourceButtons(undefined).map((b) => b.id)).toEqual(["upload"]);
    expect(sourceButtons({ github: true, gdrive: true }).map((b) => b.label)).toEqual(["Upload files", "GitHub repo", "Google Drive"]);
  });
  it("EX-9 takes PDF and Markdown files", () => {
    expect(uploadKind("Handbook.PDF")).toBe("pdf");
    expect(uploadKind("notes.md")).toBe("document");
    expect(uploadKind("notes.txt")).toBe("document");
    expect(uploadKind("deck.pptx")).toBeNull();
    expect(uploadTitle("Pricing 2026.md")).toBe("Pricing 2026");
  });
});

describe("7. Connect your AI tool", () => {
  it("EX-10 leads with the plugin only on the server the plugin connects to", () => {
    expect(pluginFits("https://nest.promptowl.ai")).toBe(true);
    expect(pluginFits("https://nest.promptowl.ai/")).toBe(true);
    expect(pluginFits("https://context.acme.internal")).toBe(false);
    expect(pluginFits("not a url")).toBe(false);
  });
  it("EX-10 tells people to add the plugin, then press Connect", () => {
    expect(CLAUDE_PLUGIN_STEPS).toMatch(/Plugins/);
    expect(CLAUDE_PLUGIN_STEPS).toMatch(/Connect/);
    expect(CLAUDE_PLUGIN_STEPS).not.toMatch(/Customize/);
  });
  const ctx = { serverMcpUrl: "https://s.test/mcp", nestMcpUrl: "https://s.test/nests/n1/mcp", oauth: true, openMode: false };
  it("EX-10 names the menus Claude shows now in the custom connector fallback", () => {
    const steps = claudeConnectorSteps(ctx);
    expect(steps).toMatch(/Plugins/);
    expect(steps).toMatch(/Organization settings → Connectors/);
    expect(steps).not.toMatch(/Customize|Settings → Connectors\b(?! )/);
    expect(steps).toContain("https://s.test/mcp");
  });
  it("EX-10 uses the nest URL and an API key when sign-in is off, and no credential in open mode", () => {
    expect(claudeConnectorSteps({ ...ctx, oauth: false })).toMatch(/nests\/n1\/mcp[\s\S]*API key/);
    expect(claudeConnectorSteps({ ...ctx, openMode: true })).toMatch(/no authentication/);
  });
});

describe("8. Invite a reviewer", () => {
  it("EX-11 takes one email address", () => {
    expect(isEmail("sam@acme.com")).toBe(true);
    expect(isEmail("sam")).toBe(false);
    expect(isEmail("sam @acme.com")).toBe(false);
  });
});

describe("Later, not now: Slack", () => {
  const day = 24 * 60 * 60 * 1000;
  it("EX-13 is suggested only once the nest is three days old", () => {
    const now = Date.parse("2026-12-19T12:00:00Z");
    expect(slackSuggestionDue("2026-12-19 08:00:00", now)).toBe(false);
    expect(slackSuggestionDue(new Date(now - 3 * day).toISOString(), now)).toBe(true);
    expect(slackSuggestionDue("2026-12-15 08:00:00", now)).toBe(true);
    expect(slackSuggestionDue(null, now)).toBe(false);
  });
});

describe("the setup checklist", () => {
  it("EX-12 lists the four things a new nest needs, in order, with what is done", () => {
    const list = setupChecklist({ website: true, sources: false, connected: false, asked: true });
    expect(list.map((i) => i.label)).toEqual(["Add your website", "Add more sources", "Connect your AI tool", "Ask your first question"]);
    expect(list.map((i) => i.done)).toEqual([true, false, false, true]);
  });
});
