/** The MCP tab of the Distill page: what it tells the person's agent to poll (PO-1955 W2). */
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("../../auth/AuthContext", () => ({ useAuth: () => ({ mcpOauthEnabled: false }) }));
import { McpEndpointPanel } from "./McpEndpointPanel";

afterEach(() => vi.unstubAllGlobals());

describe("McpEndpointPanel", () => {
  it("names the tool that a key for one nest can use too", () => {
    vi.stubGlobal("window", { location: { origin: "https://nest.test" } });
    const html = renderToStaticMarkup(<McpEndpointPanel {...({ nestName: "Team notes" } as Parameters<typeof McpEndpointPanel>[0])} />);
    expect(html).toContain("Your agent can ask for the progress of a run with <code>context_distill_jobs</code> and the job id.");
    expect(html).not.toContain("context_onboarding");
  });
});
