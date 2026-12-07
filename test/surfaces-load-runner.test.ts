/**
 * Slack load test inside the server (src/surfaces/load/runner.ts): locked unless
 * SLACK_LOAD_TEST_ALLOWED, one run per request, the setting cleared as it starts,
 * the report in the server log and behind a server-admin route.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";

let env: ReturnType<typeof setupTestEnv>;
beforeEach(() => {
  env = setupTestEnv();
});
afterEach(async () => {
  for (const k of ["SLACK_LOAD_TEST_ALLOWED", "SLACK_LOAD_TEST_NEST", "SLACK_LOAD_TEST_PER_MIN", "SLACK_LOAD_TEST_MINUTES", "PUBLIC_BASE_URL"]) delete process.env[k];
  vi.restoreAllMocks();
  await env?.cleanup?.();
});

async function setup() {
  const app = await createTestApp("key", { superAdmins: ["root@load.test"] });
  const root = await registerUser(app, "root@load.test", "Root");
  const bob = await registerUser(app, "bob@load.test", "Bob");
  const nest = (await jsonRequest(app, "POST", "/nests", { name: "Load nest" }, root.apiKey)).data.nest.id as string;
  return { app, root, bob, nest };
}

describe("Slack load test", () => {
  it("is refused unless SLACK_LOAD_TEST_ALLOWED, and nothing is saved", async () => {
    const { app, root, nest } = await setup();
    const r = await jsonRequest(app, "PATCH", "/admin/settings", { slack_load_test_nest: nest }, root.apiKey);
    expect(r.status).toBe(400);
    expect(r.data.fieldErrors.slack_load_test_nest).toMatch(/not allowed/);
    expect(process.env.SLACK_LOAD_TEST_NEST).toBeUndefined();
    const rep = await jsonRequest(app, "GET", "/admin/load-test/report", undefined, root.apiKey);
    expect(rep.data).toMatchObject({ allowed: false, running: false, last: null });
  });

  it("when allowed, a nest id starts one run, the setting is cleared, and the report is logged and served", async () => {
    process.env.SLACK_LOAD_TEST_ALLOWED = "true";
    process.env.PUBLIC_BASE_URL = "https://nest.load.test"; // the runner sends to the server's own public URL
    const { app, root, nest } = await setup();
    const lines: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void lines.push(a.map(String).join(" ")));
    const r = await jsonRequest(app, "PATCH", "/admin/settings", { slack_load_test_nest: nest, slack_load_test_per_min: "200" }, root.apiKey);
    expect(r.status).toBe(200);
    const runner = await import("../src/surfaces/load/runner.js");
    for (let i = 0; i < 100 && (runner.loadTestRunning() || !runner.lastLoadReport()); i++) await new Promise((ok) => setTimeout(ok, 20));
    // One-shot: all three cleared as the run starts, so a restart never repeats it and the next run never reuses the rate.
    expect(process.env.SLACK_LOAD_TEST_NEST).toBeUndefined();
    expect(process.env.SLACK_LOAD_TEST_PER_MIN).toBeUndefined();
    // This nest has no Slack channel bound, so the run reports why and sends nothing.
    const rep = await jsonRequest(app, "GET", "/admin/load-test/report", undefined, root.apiKey);
    expect(rep.data.allowed).toBe(true);
    expect(rep.data.running).toBe(false);
    expect(rep.data.last).toMatchObject({ nest, report: { error: expect.stringMatching(/no active Slack channel/) } });
    expect(lines.some((l) => l.startsWith("[load] report ") && l.includes(nest))).toBe(true);
  });

  it("refuses an out-of-range rate or length instead of silently using the default", async () => {
    process.env.SLACK_LOAD_TEST_ALLOWED = "true";
    const { app, root } = await setup();
    const a = await jsonRequest(app, "PATCH", "/admin/settings", { slack_load_test_per_min: "5000" }, root.apiKey);
    expect(a.status).toBe(400);
    expect(a.data.fieldErrors.slack_load_test_per_min).toMatch(/1 to 1000/);
    const b = await jsonRequest(app, "PATCH", "/admin/settings", { slack_load_test_minutes: "90" }, root.apiKey);
    expect(b.status).toBe(400);
    expect(b.data.fieldErrors.slack_load_test_minutes).toMatch(/at most 60/);
  });

  it("the report route is for server admins only", async () => {
    const { app, bob } = await setup();
    expect((await jsonRequest(app, "GET", "/admin/load-test/report", undefined, bob.apiKey)).status).toBe(403);
  });
});
