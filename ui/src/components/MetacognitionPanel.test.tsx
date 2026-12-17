/** A Slack listener's row: where it listens and where to change it, never the generic settings. */
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ManagedBySlack, agentDocLabel } from "./MetacognitionPanel";

const base = { kind: "slack" as const, channel: "product", status: "active", folders: ["decisions/", "/"] };
const html = (over: Partial<typeof base> | { channel: null } = {}, canOpenSetup = true) =>
  renderToStaticMarkup(<ManagedBySlack managed={{ ...base, ...over }} canOpenSetup={canOpenSetup} />);

describe("ManagedBySlack", () => {
  it("names the channel and folders and links to Setup for a server admin", () => {
    const h = html();
    expect(h).toContain("Listens in #product");
    expect(h).toContain("decisions/, the top level");
    expect(h).toContain('href="/control-room?section=setup"');
    expect(h).toContain('href="/control-room?section=agents"');
  });
  it("gives a nest admin who can't open the Control room words, not a dead link", () => {
    expect(html({}, false)).not.toContain("href");
    expect(html({}, false)).toContain("A server admin can change it");
  });
  it("says when it is paused, has no folders, or has no channel name", () => {
    expect(html({ status: "paused_guard" })).toContain("Paused in #product");
    expect(html({ folders: [] })).toContain("proposes nothing");
    expect(html({ channel: null })).toContain("a Slack conversation");
  });
});

describe("agentDocLabel (PO-1635 follow-up: one way to name an agent's document)", () => {
  const docs = [
    { id: "nodes/agents/pricing-watch", title: "Pricing watch" },
    { id: "nodes/agents/curator", title: "Curator instructions" },
  ];
  it("is the document's title, never its path", () => {
    expect(agentDocLabel("nodes/agents/curator", "Curator", docs)).toBe("Curator instructions");
  });
  it("a document the list does not carry reads as words, not agents/nest-agent", () => {
    expect(agentDocLabel("nodes/agents/nest-agent", "Fernhill agent", docs)).toBe("Nest agent");
  });
  it("says nothing when the document is named like the agent", () => {
    expect(agentDocLabel("nodes/agents/pricing-watch", "Pricing watch", docs)).toBeNull();
    expect(agentDocLabel("nodes/agents/nest-agent", "Nest agent", [])).toBeNull();
  });
});

describe("the agent row's actions stay on the name's line (PO-1635 follow-up)", () => {
  it("keeps the buttons in a column that does not wrap", async () => {
    const { readFileSync } = await import("node:fs");
    const { fileURLToPath } = await import("node:url");
    const src = readFileSync(fileURLToPath(new URL("./MetacognitionPanel.tsx", import.meta.url)), "utf8");
    expect(src).toMatch(/data-testid="metacognition-agent-actions"/);
    expect(src).not.toMatch(/runs \{titleOf\(/);
  });
});
