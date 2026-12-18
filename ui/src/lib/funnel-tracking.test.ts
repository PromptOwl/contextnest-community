import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";

// The funnel events the API client sends: distill_started after an accepted
// start, and plan_limit_hit with the server's limit name and no path.

const track = vi.fn();
vi.mock("./analytics", async (orig) => ({ ...(await orig<typeof import("./analytics")>()), track: (...a: unknown[]) => track(...a) }));

import { startDistillSource, startDistill, guessSourceKind, addCollaborator } from "./api";

describe("funnel events from the API client", () => {
  beforeEach(() => track.mockClear());
  afterEach(() => vi.unstubAllGlobals());

  it("tracks distill_started with the mode once the server accepted the start", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ mode: "server", job: { id: "j1" } }), { status: 200 })));
    await startDistillSource("n1", { kind: "site", url: "https://example.com" });
    expect(track).toHaveBeenCalledWith("distill_started", { source_kind: "site", from: "distill_form", mode: "server" });
  });

  it("labels an onboarding start by the server's adapter, or by the URL when the person's agent runs it", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ mode: "server", job: { id: "j1", source_kind: "github" } }), { status: 200 })));
    await startDistill("n1", "https://github.com/acme/repo");
    expect(track).toHaveBeenCalledWith("distill_started", { source_kind: "github", from: "onboarding", mode: "server" });
    track.mockClear();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ mode: "agent", reason: "r", prompt: "p", ontology_id: "o" }), { status: 200 })));
    await startDistill("n1", "https://drive.google.com/drive/folders/abc");
    expect(track).toHaveBeenCalledWith("distill_started", { source_kind: "gdrive", from: "onboarding", mode: "agent" });
    expect(guessSourceKind("https://www.example.com/docs")).toBe("site");
    expect(guessSourceKind("not a url")).toBe("url");
  });

  it("does not track distill_started when the start is refused", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "bad source" }), { status: 400 })));
    await expect(startDistillSource("n1", { kind: "site" })).rejects.toThrow("bad source");
    expect(track).not.toHaveBeenCalledWith("distill_started", expect.anything());
  });

  it("tracks plan_limit_hit with the limit and no path or names", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "limit", code: "plan_limit", limit: "users", max: 5 }), { status: 402 })));
    vi.stubGlobal("window", new EventTarget());
    await expect(addCollaborator("my-private-nest", { email: "rita@x.com", permission: "write" })).rejects.toThrow("limit");
    expect(track).toHaveBeenCalledWith("plan_limit_hit", { limit: "users", max: 5 });
  });
});
