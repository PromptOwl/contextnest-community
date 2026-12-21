import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";

// The funnel events the API client sends: distill_started after an accepted
// start, and plan_limit_hit with the server's limit name and no path.

const track = vi.fn();
vi.mock("./analytics", async (orig) => ({ ...(await orig<typeof import("./analytics")>()), track: (...a: unknown[]) => track(...a) }));

import { startDistillSource, startDistill, runDistillSchedule, guessSourceKind, addCollaborator } from "./api";

describe("funnel events from the API client", () => {
  beforeEach(() => track.mockClear());
  afterEach(() => vi.unstubAllGlobals());

  it("tracks distill_started with the mode once the server accepted the start", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ mode: "server", job: { id: "j1" } }), { status: 200 })));
    await startDistillSource("n1", { kind: "site", url: "https://example.com" });
    expect(track).toHaveBeenCalledWith("distill_started", { source_kind: "site", from: "distill_form", mode: "server" });
  });

  it("labels a nest Setup start by the server's adapter, or by the URL when the person's agent runs it", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ mode: "server", job: { id: "j1", source_kind: "github" } }), { status: 200 })));
    await startDistill("n1", "https://github.com/acme/repo");
    expect(track).toHaveBeenCalledWith("distill_started", { source_kind: "github", from: "nest_setup", mode: "server" });
    track.mockClear();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ mode: "agent", reason: "r", prompt: "p", ontology_id: "o" }), { status: 200 })));
    await startDistill("n1", "https://drive.google.com/drive/folders/abc");
    expect(track).toHaveBeenCalledWith("distill_started", { source_kind: "gdrive", from: "nest_setup", mode: "agent" });
    expect(guessSourceKind("https://www.example.com/docs")).toBe("site");
    expect(guessSourceKind("not a url")).toBe("url");
  });

  it("PO-1898 EX-7 names where a distill was started: nest Setup, the welcome screen or the Distill page", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ mode: "server", job: { id: "j1", source_kind: "site" } }), { status: 200 })));
    const site = { kind: "site", url: "https://example.com" };
    await startDistill("n1", site.url);
    await startDistillSource("n1", site, "onboarding");
    await startDistillSource("n1", site);
    expect(track.mock.calls).toEqual(
      ["nest_setup", "onboarding", "distill_form"].map((from) => ["distill_started", { source_kind: "site", from, mode: "server" }]),
    );
  });

  it("PO-1898 EX-9 an accepted Run now sends distill_started from the schedule", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ mode: "server", job: { id: "j1", source_kind: "site" } }), { status: 202 })));
    await runDistillSchedule("dsch_1", "site");
    expect(track.mock.calls).toEqual([["distill_started", { source_kind: "site", from: "schedule", mode: "server" }]]);
  });

  it("PO-1898 EX-9 a refused Run now sends nothing", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "One distill is running" }), { status: 429 })));
    await expect(runDistillSchedule("dsch_1", "site")).rejects.toThrow("One distill is running");
    expect(track).not.toHaveBeenCalled();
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
