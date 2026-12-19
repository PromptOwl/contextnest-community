import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { agentOfChange, agentChoices } from "./my-agent-changes";

describe("PO-1699: My agents rows", () => {
  it("names the agent I wrote through", () => {
    expect(agentOfChange({ author: "ed@x.test", client: { agent: "grok" } })).toEqual({ label: "grok", param: "grok" });
  });
  it("names a hired agent by its handle, and filters by its address", () => {
    const author = "scout.0f9a-11@agent.contextnest.invalid";
    expect(agentOfChange({ author, client: null })).toEqual({ label: "scout", param: author });
  });
  it("a change that names no agent has none", () => {
    expect(agentOfChange({ author: "ed@x.test", client: null })).toBeNull();
    expect(agentOfChange({ author: "ed@x.test", client: { agent: "" } })).toBeNull();
  });
  it("lists each agent once", () => {
    const rows = [
      { author: "ed@x.test", client: { agent: "grok" } },
      { author: "ed@x.test", client: { agent: "claude" } },
      { author: "ed@x.test", client: { agent: "grok" } },
    ];
    expect(agentChoices(rows).map((a) => a.label)).toEqual(["grok", "claude"]);
  });
  it("My Work has a My agents section that reads /me/agent-changes", () => {
    const page = readFileSync(join(__dirname, "../pages/app/my-work/page.tsx"), "utf8");
    expect(page).toContain('{ key: "agents", label: "My agents"');
    const api = readFileSync(join(__dirname, "api.ts"), "utf8");
    expect(api).toContain("/me/agent-changes");
  });
});
