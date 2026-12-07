/**
 * po-1601 — GET /surfaces/status gives a server admin each Slack workspace's load:
 * Slack calls and 429s (since start), paused bindings, judge queue depth and median judge time.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { randomBytes } from "crypto";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";
// Imported after createTestApp: its vi.resetModules makes top-level imports stale copies.
let slackCall: typeof import("../src/surfaces/adapters/slack/api.js").slackCall;

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let root: Awaited<ReturnType<typeof registerUser>>;
let installId: string;

beforeAll(async () => {
  process.env.FEATURE_WORKFLOW_PLANE = "true";
  process.env.FEATURE_METACOGNITION = "true";
  process.env.FEATURE_SURFACES = "true";
  process.env.SURFACES_BUFFER_KEY = randomBytes(32).toString("base64");
  // First call answers 200, every later one 429 with a long Retry-After (no retry wait).
  let n = 0;
  vi.stubGlobal("fetch", async () =>
    n++ === 0
      ? new Response(JSON.stringify({ ok: true }), { status: 200 })
      : new Response("", { status: 429, headers: { "retry-after": "60" } }),
  );
  env = setupTestEnv();
  app = await createTestApp("key", { superAdmins: ["root@wm.test"], ownerEmail: "lic@wm.test" });
  const { getDb } = await import("../src/db/client.js");
  const { setSecret } = await import("../src/surfaces/services/secret-store.js");
  ({ slackCall } = await import("../src/surfaces/adapters/slack/api.js"));
  root = await registerUser(app, "root@wm.test", "Root");
  await resetAuthRateLimit();
  const nestId = (await jsonRequest(app, "POST", "/nests", { name: "Ops" }, root.apiKey)).data.nest.id;
  installId = (await jsonRequest(app, "POST", "/surfaces/slack/installs", { home_nest_id: nestId }, root.apiKey)).data.install_id;
  await setSecret(installId, "bot_token", "xoxb-wm", null);

  const db = getDb();
  const bind = (id: string, status: string) =>
    db.run(
      "INSERT INTO surface_bindings (id, install_id, org_id, nest_id, conversation_id, conversation_kind, listener_agent_node_id, status) VALUES (?, ?, 'o', ?, ?, 'public_channel', 'nodes/l', ?)",
      [id, installId, nestId, `C_${id}`, status],
    );
  await bind("b_active", "active");
  await bind("b_paused", "paused_guard");
  const win = (id: string, status: string, runId: string | null, judgedAt: string | null) =>
    db.run(
      "INSERT INTO surface_windows (id, binding_id, nest_id, thread_key, opened_at, last_message_at, status, run_id, judged_at) VALUES (?, 'b_active', ?, ?, 'x', 'x', ?, ?, ?)",
      [id, nestId, id, status, runId, judgedAt],
    );
  await win("w_closing", "closing", null, null);
  await win("w_judging", "judging", null, null);
  for (const [id, ms] of [["r1", 1000], ["r2", 3000], ["r3", 5000]] as const) {
    await db.run(
      "INSERT INTO runs (id, nest_id, agent_node, triggered_by, status, started_at, finished_at, claimed_by) VALUES (?, ?, 'nodes/l', 'surfaces:window', 'succeeded', ?, ?, 'server:surfaces')",
      [id, nestId, new Date(0).toISOString(), new Date(ms).toISOString()],
    );
    await win(`w_${id}`, "judged", id, new Date(ms).toISOString());
  }
});

afterAll(async () => {
  vi.unstubAllGlobals();
  for (const k of ["FEATURE_WORKFLOW_PLANE", "FEATURE_METACOGNITION", "FEATURE_SURFACES", "SURFACES_BUFFER_KEY"]) delete process.env[k];
  await env?.cleanup();
});

describe("control room workspace metrics", () => {
  it("counts Slack calls and 429s per bot token, and reads paused, queue and judge time from the DB", async () => {
    await slackCall("chat.postMessage", { channel: "C1" }, { token: "xoxb-wm" });
    await expect(slackCall("chat.postMessage", { channel: "C1" }, { token: "xoxb-wm" })).rejects.toThrow();
    await slackCall("chat.postMessage", { channel: "C1" }, { token: "xoxb-other" }).catch(() => {});

    const r = await jsonRequest(app, "GET", "/surfaces/status", undefined, root.apiKey);
    expect(r.status).toBe(200);
    const m = r.data.installs.find((i: any) => i.id === installId).metrics;
    expect(m).toEqual({ calls: 2, rate_limited: 1, paused_bindings: 1, judge_queue: 2, judge_median_ms: 3000 });
  });
});
