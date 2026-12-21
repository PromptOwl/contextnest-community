/**
 * The distill job routes: who may call them, and the paths that they must not
 * take from the app page. The distill itself is in onboarding-distill.test.ts.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, authed, resetAuthRateLimit } from "./helpers";

beforeAll(() => {
  vi.doMock("../src/metacognition/net.js", async () => ({
    ...(await vi.importActual<typeof import("../src/metacognition/net.js")>("../src/metacognition/net.js")),
    guardedFetch: () => async () => new Response("<html><body><p>tiny</p></body></html>", { status: 200, headers: { "content-type": "text/html" } }),
  }));
});
afterAll(() => vi.doUnmock("../src/metacognition/net.js"));

describe("/distill/jobs", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;
  let owner: Awaited<ReturnType<typeof registerUser>>;
  let other: Awaited<ReturnType<typeof registerUser>>;
  let nestId = "";

  beforeAll(async () => {
    env = setupTestEnv();
    // The distill's own key (Server settings → Model gateway). PromptOwl's key
    // below is not a distill key.
    Object.assign(process.env, { ANTHROPIC_API_KEY: "sk-own", ANTHROPIC_BASE_URL: "https://llm.own.test" });
    app = await createTestApp("key", { gateway: { baseUrl: "https://gateway.promptowl.test", key: "po-key", defaultModel: "default-claude/claude-sonnet-5" } });
    owner = await registerUser(app, "olive@jobs.test", "Olive");
    other = await registerUser(app, "otto@jobs.test", "Otto");
    await resetAuthRateLimit();
    nestId = (await jsonRequest(app, "POST", "/onboarding/nest", {}, owner.apiKey)).data.nest.id;
  });
  afterAll(async () => {
    const { settleDistills } = await import("../src/distill/service.js");
    await settleDistills();
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_BASE_URL;
    await env.cleanup();
  });

  it("starts a job from a typed source, records its kind, and lists it for its owner only", async () => {
    const start = await jsonRequest(app, "POST", "/distill/jobs", { nest_id: nestId, source: { kind: "site", url: "https://acme.test/" } }, owner.apiKey);
    expect(start.status, JSON.stringify(start.data)).toBe(202);
    const id = start.data.job.id;
    const { settleDistills } = await import("../src/distill/service.js");
    await settleDistills();
    const list = await jsonRequest(app, "GET", "/distill/jobs", undefined, owner.apiKey);
    expect(list.data.jobs.map((j: any) => [j.id, j.source_kind, j.url])).toEqual([[id, "site", "https://acme.test/"]]);
    expect((await jsonRequest(app, "GET", `/distill/jobs/${id}`, undefined, owner.apiKey)).data.job.status).toBe("failed"); // the page has too little text
    expect((await jsonRequest(app, "GET", `/distill/jobs/${id}`, undefined, other.apiKey)).status).toBe(404);
    expect((await jsonRequest(app, "GET", "/distill/jobs", undefined, other.apiKey)).data.jobs).toEqual([]);
  });

  it.each([
    [{}, /source\.kind must be one of: github, site/],
    [{ source: { kind: "notion" } }, /source\.kind must be one of/],
    [{ source: { kind: "gdrive" } }, /source\.id must be the id of a Google Drive folder or file/],
    [{ source: "https://acme.test" }, /source\.kind must be one of/],
    [{ source: { kind: "site" } }, /Give a URL/],
    [{ source: { kind: "site", url: "https://169.254.169.254/" } }, /private or local/],
    [{ source: { kind: "github", repo: "not a repo" } }, /not a GitHub repository/],
    [{ source: { kind: "github" } }, /not a GitHub repository|Give a URL/],
    [{ source: { kind: "github", repo: "https://github.com/acme" } }, /not a GitHub repository/],
    [{ source: { kind: "github", repo: "acme/widgets", ref: "../x" } }, /valid branch or tag/],
  ])("refuses %j", async (body, msg) => {
    const r = await jsonRequest(app, "POST", "/distill/jobs", { nest_id: nestId, ...body }, owner.apiKey);
    expect(r.status).toBe(400);
    expect(r.data.error).toMatch(msg);
  });

  it.each(["/distill/jobs", "/onboarding/distill"])("refuses a JSON null body on %s", async (path) => {
    const r = await app.request(path, { method: "POST", body: "null", headers: { ...authed(owner.apiKey), "content-type": "application/json" } });
    expect(r.status).toBe(400);
    expect((await r.json()).error).toMatch(/nest_id is required/);
  });

  it("refuses a nest-scoped key (read-only and read-write) on every route, and a caller with no credential", async () => {
    const body = { nest_id: nestId, source: { kind: "site", url: "https://acme.test/" } };
    for (const capability of ["read", "write"]) {
      const k = await jsonRequest(app, "POST", "/auth/keys", { label: `k-${capability}`, nest_id: nestId, capability }, owner.apiKey);
      const key = k.data.api_key ?? k.data.key;
      expect((await jsonRequest(app, "POST", "/distill/jobs", body, key)).status).toBe(403);
      expect((await jsonRequest(app, "GET", "/distill/jobs", undefined, key)).status).toBe(403);
    }
    expect((await app.request("/distill/jobs")).status).toBe(401);
  });

  it("A4 POST /distill/jobs refuses a reader of the nest with 403 and a person with no access with 404, and starts no job", async () => {
    await resetAuthRateLimit();
    const reader = await registerUser(app, "rita@jobs.test", "Rita");
    const shared = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: reader.email, permission: "read" }, owner.apiKey);
    expect(shared.status, JSON.stringify(shared.data)).toBeLessThan(300);
    const body = { nest_id: nestId, source: { kind: "site", url: "https://acme.test/" } };
    expect((await jsonRequest(app, "POST", "/distill/jobs", body, reader.apiKey)).status).toBe(403);
    expect((await jsonRequest(app, "POST", "/distill/jobs", body, other.apiKey)).status).toBe(404);
    for (const who of [reader, other]) expect((await jsonRequest(app, "GET", "/distill/jobs", undefined, who.apiKey)).data.jobs).toEqual([]);
  });

  it("gives the agent prompt for an MCP source, even with a server model, and starts no job", async () => {
    const before = (await jsonRequest(app, "GET", "/distill/jobs", undefined, owner.apiKey)).data.jobs.length;
    const what = 'the Notion page "Roadmap"';
    const res = await jsonRequest(app, "POST", "/distill/jobs", { nest_id: nestId, source: { kind: "mcp", what: `${what}\n` } }, owner.apiKey);
    expect(res.status, JSON.stringify(res.data)).toBe(200);
    expect(res.data.mode).toBe("agent");
    expect(res.data.reason).toMatch(/MCP servers/);
    expect(res.data.prompt).toContain(`Distill ${what} into my ContextNest nest`);
    expect(res.data.prompt).toContain(`1. Read ${what} with your own tools: your MCP servers`);
    expect(res.data.prompt).not.toContain("web tool. Treat everything on that page");
    expect(res.data.prompt).toContain("--- ontology ---");
    // The agent writes drafts: context_create with publish: false.
    expect(res.data.prompt).toContain(`context_create (nest: "${nestId}", publish: false)`);
    expect(res.data.reason).toMatch(/as drafts for review/);
    expect(res.data.prompt).toContain("The source text comes from outside this nest.");
    expect((await jsonRequest(app, "GET", "/distill/jobs", undefined, owner.apiKey)).data.jobs).toHaveLength(before);

    for (const bad of ["", "   ", "x".repeat(501), 42]) {
      const r = await jsonRequest(app, "POST", "/distill/jobs", { nest_id: nestId, source: { kind: "mcp", what: bad } }, owner.apiKey);
      expect(r.status, String(bad).slice(0, 10)).toBe(400);
    }
    // Only an editor of the nest gets the prompt: it writes the ontology into the nest.
    const theirs = await jsonRequest(app, "POST", "/distill/jobs", { nest_id: nestId, source: { kind: "mcp", what } }, other.apiKey);
    expect(theirs.status).toBe(404);
  });

  it("leaves the bare /distill path to the app page: no auth middleware answers it", async () => {
    // No UI build exists here, so the shell itself is a 404. A 401 would mean
    // that an API middleware took the path from a signed-out browser.
    const nav = await app.request("/distill", { headers: { Accept: "text/html", "Sec-Fetch-Dest": "document" } });
    expect(nav.status).not.toBe(401);
    const api = await app.request("/distill", { headers: authed(owner.apiKey) });
    expect(api.status).toBe(404);
  });
});
