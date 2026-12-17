import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";

// The funnel events the API client sends: distill_started after an accepted
// start, and plan_limit_hit with a path that carries no names from the nest.

const track = vi.fn();
vi.mock("./analytics", async (orig) => ({ ...(await orig<typeof import("./analytics")>()), track: (...a: unknown[]) => track(...a) }));

import { apiShape } from "./analytics";
import { startDistillSource, addCollaborator } from "./api";

describe("apiShape", () => {
  it("keeps route words and replaces ids, slugs, document ids and emails", () => {
    expect(apiShape("/nests/acme-handbook/nodes/nodes%2Fprojects%2Fsecret-plan?x=1")).toBe("/nests/:id/nodes/:id");
    expect(apiShape("/nests/0918c6ae-07a2-4ba2-b0b8-cd8f254b23a2/members/jo@example.com")).toBe("/nests/:id/members/:id");
    expect(apiShape("/teams/marketing/members")).toBe("/teams/:id/members");
    expect(apiShape("/tags/secret-launch")).toBe("/tags/:id");
    expect(apiShape("/users/jo-handle/nests")).toBe("/users/:id/nests");
    expect(apiShape("/onboarding/nest")).toBe("/onboarding/:id");
  });
});

describe("funnel events from the API client", () => {
  beforeEach(() => track.mockClear());
  afterEach(() => vi.unstubAllGlobals());

  it("tracks distill_started with the mode once the server accepted the start", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ mode: "server", job: { id: "j1" } }), { status: 200 })));
    await startDistillSource("n1", { kind: "site", url: "https://example.com" });
    expect(track).toHaveBeenCalledWith("distill_started", { source_kind: "site", from: "distill_form", mode: "server" });
  });

  it("does not track distill_started when the start is refused", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "bad source" }), { status: 400 })));
    await expect(startDistillSource("n1", { kind: "site" })).rejects.toThrow("bad source");
    expect(track).not.toHaveBeenCalledWith("distill_started", expect.anything());
  });

  it("tracks plan_limit_hit with the route shape only", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "limit", code: "plan_limit" }), { status: 402 })));
    vi.stubGlobal("window", new EventTarget());
    await expect(addCollaborator("my-private-nest", { email: "rita@x.com", permission: "write" })).rejects.toThrow("limit");
    const [, props] = track.mock.calls.find(([e]) => e === "plan_limit_hit")!;
    expect(props.path).toMatch(/^\/nests\/:id\//);
    expect(JSON.stringify(props)).not.toMatch(/my-private-nest|rita/);
  });
});
