/**
 * po-1599 — a bind refused because Nest's own per-workspace Slack budget is full answers
 * 409 "try again in a minute", not the uniform 404 "Conversation not found." (M5).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomBytes } from "crypto";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";
// Imported after createTestApp: its vi.resetModules makes top-level imports stale copies.
let getDb: typeof import("../src/db/client.js").getDb;
let slackCall: typeof import("../src/surfaces/adapters/slack/api.js").slackCall;

const TOKEN = "xoxb-busy";
const fetched = new Map<string, number>();
let env: ReturnType<typeof setupTestEnv>;
let app: any;
let alice: Awaited<ReturnType<typeof registerUser>>;
let nestId: string;
let installId: string;

beforeAll(async () => {
  process.env.FEATURE_WORKFLOW_PLANE = "true";
  process.env.FEATURE_METACOGNITION = "true";
  process.env.FEATURE_SURFACES = "true";
  process.env.SURFACES_BUFFER_KEY = randomBytes(32).toString("base64");
  vi.stubGlobal("fetch", async (url: any) => {
    const method = String(url).slice("https://slack.com/api/".length);
    fetched.set(method, (fetched.get(method) ?? 0) + 1);
    return new Response(JSON.stringify({ ok: true, channel: { id: "C1", name: "c1", is_private: true } }), { status: 200 });
  });
  env = setupTestEnv();
  process.env.SLACK_CALL_BUDGET = "true"; // setupTestEnv turns the budget off
  app = await createTestApp("key", { superAdmins: ["root@busy.test"], ownerEmail: "lic@busy.test" });
  ({ getDb } = await import("../src/db/client.js"));
  ({ slackCall } = await import("../src/surfaces/adapters/slack/api.js"));
  const { setSecret } = await import("../src/surfaces/services/secret-store.js");
  const root = await registerUser(app, "root@busy.test", "Root");
  await resetAuthRateLimit();
  alice = await registerUser(app, "alice@busy.test", "Alice");
  await resetAuthRateLimit();
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Busy" }, alice.apiKey)).data.nest.id;
  installId = (await jsonRequest(app, "POST", "/surfaces/slack/installs", { home_nest_id: nestId }, root.apiKey)).data.install_id;
  await getDb().run("UPDATE surface_installs SET status = 'active', team_id = 'T1', tenant_key = 'T1', bot_user_id = 'UBOT' WHERE id = ?", [installId]);
  await setSecret(installId, "bot_token", TOKEN, null);
});

afterAll(async () => {
  vi.unstubAllGlobals();
  for (const k of ["FEATURE_WORKFLOW_PLANE", "FEATURE_METACOGNITION", "FEATURE_SURFACES", "SURFACES_BUFFER_KEY", "SLACK_CALL_BUDGET"]) delete process.env[k];
  await env?.cleanup();
});

describe("bind while the workspace's Slack budget is full", () => {
  it("answers 409 with a retry message, and does not call Slack", async () => {
    // conversations.info allows 50 calls a minute for each workspace.
    for (let i = 0; i < 50; i++) await slackCall("conversations.info", { channel: "C1" }, { token: TOKEN });
    expect(fetched.get("conversations.info")).toBe(50);

    const r = await jsonRequest(app, "POST", "/surfaces/bindings", { install_id: installId, conversation_id: "C1", nest_id: nestId }, alice.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(409);
    expect(JSON.stringify(r.data)).toContain("Try again in a minute");
    expect(fetched.get("conversations.info")).toBe(50);
  });

  it("a dirty binding's re-check holds (flags off, still active, still dirty) instead of pausing", async () => {
    // Runs after the test above: the budget is still full.
    await getDb().run(
      `INSERT INTO surface_bindings (id, install_id, org_id, nest_id, conversation_id, conversation_kind, status, capture_ok, surface_ok, guard_dirty, guard_dirty_epoch)
       VALUES ('b_new', ?, 'o', ?, 'C2', 'private_channel', 'active', 1, 0, 1, 1)`,
      [installId, nestId],
    );
    const { runGuardSweep } = await import("../src/surfaces/services/guard-runner.js");
    await runGuardSweep(Date.now());
    const b = await getDb().get("SELECT status, capture_ok, surface_ok, guard_dirty FROM surface_bindings WHERE id = 'b_new'");
    expect(b).toEqual({ status: "active", capture_ok: 0, surface_ok: 0, guard_dirty: 1 });
  });
});
