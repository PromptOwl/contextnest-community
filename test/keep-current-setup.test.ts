/**
 * PO-1558: one screen to set up an agent that keeps a nest current. The
 * screen calls existing routes in this order: create an agent document,
 * submit it for review, save the metacognition settings, add a schedule.
 * These tests run that path on a governed nest (review on) and check the
 * examples the server decides. The model is never called: every run here
 * is skipped before it would be.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let priya: { apiKey: string; email: string };
let alex: { apiKey: string; email: string };
let dana: { apiKey: string; email: string };
let vic: { apiKey: string; email: string };
let nestId: string;

const CONFIG = {
  enabled: true,
  persona: { name: "Competitor watch", avatar: null },
  scope: { read: ["competitors"], propose: ["*"] },
  caps: { max_steps: 12, max_tokens: 300_000, max_seconds: 300, max_proposals: 5, max_comments: 5 },
  feeds: [],
  mcp_servers: [],
};
const AGENT = "nodes/agents/competitor-watch";

async function waitForRun(runId: string) {
  for (let i = 0; i < 400; i++) {
    const r = await jsonRequest(app, "GET", `/runs/${runId}`, undefined, priya.apiKey);
    if (r.data?.run?.status && r.data.run.status !== "running") return r.data;
    await new Promise((res) => setTimeout(res, 25));
  }
  throw new Error(`run ${runId} never finished`);
}

beforeAll(async () => {
  process.env.FEATURE_WORKFLOW_PLANE = "true";
  process.env.FEATURE_METACOGNITION = "true";
  process.env.METACOGNITION_STARTS_PER_HOUR = "1000";
  env = setupTestEnv();
  app = await createTestApp("key", {
    gateway: { baseUrl: "https://gateway.promptowl.test", key: "po-key", defaultModel: "default-claude/claude-sonnet-5" },
  });
  priya = await registerUser(app, "priya@fernhill.test", "Priya");
  alex = await registerUser(app, "alex@fernhill.test", "Alex");
  await resetAuthRateLimit();
  dana = await registerUser(app, "dana@fernhill.test", "Dana");
  await resetAuthRateLimit();
  vic = await registerUser(app, "vic@fernhill.test", "Vic");
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, priya.apiKey)).data.nest.id;
  for (const [email, permission] of [[alex.email, "write"], [dana.email, "write"], [vic.email, "read"]]) {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email, permission }, priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  }
  await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Pricing", content: "# Pricing\n\nAcme: $10.", folder: "competitors" }, priya.apiKey);
  // Review on: Alex reviews the whole nest.
  const s = await jsonRequest(app, "POST", `/nests/${nestId}/stewards`, { scope: "nest", users: [{ email: alex.email, role: "reviewer" }] }, priya.apiKey);
  expect(s.status).toBe(201);
});

afterAll(async () => {
  for (const k of ["FEATURE_WORKFLOW_PLANE", "FEATURE_METACOGNITION", "METACOGNITION_STARTS_PER_HOUR"]) delete process.env[k];
  await env.cleanup();
});

describe("po-1558 one screen to set up an agent that keeps a nest current", () => {
  it("EX-1: the screen's calls make an agent document in review, its settings and a weekly schedule with a next run", async () => {
    const doc = await jsonRequest(
      app,
      "POST",
      `/nests/${nestId}/nodes`,
      { title: "Competitor watch", content: "Check our competitors' pricing pages and suggest edits.", type: "agent", folder: "agents" },
      priya.apiKey,
    );
    expect(doc.status, JSON.stringify(doc.data)).toBe(201);
    expect(doc.data.node.id).toBe(AGENT);
    expect(doc.data.node.status).toBe("draft");
    const sub = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${AGENT}/submit-review`, {}, priya.apiKey);
    expect(sub.status, JSON.stringify(sub.data)).toBeLessThan(300);
    const cfg = await jsonRequest(app, "PUT", `/nests/${nestId}/metacognition/${AGENT}`, CONFIG, priya.apiKey);
    expect(cfg.status, JSON.stringify(cfg.data)).toBe(200);
    const sch = await jsonRequest(app, "POST", `/nests/${nestId}/schedules`, { agent_node: AGENT, every_minutes: 10080 }, priya.apiKey);
    expect(sch.status, JSON.stringify(sch.data)).toBe(201);
    expect(sch.data.schedule.enabled).toBe(true);
    expect(typeof sch.data.schedule.next_due_at).toBe("string");
    // The reviewer the screen names: the node's resolved stewards.
    const st = await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${AGENT}/stewards`, undefined, priya.apiKey);
    expect(st.data.stewards.map((x: any) => x.email)).toContain(alex.email);
  });

  it("EX-2: while the instructions are not approved, a scheduled run is skipped with the reason", async () => {
    const { startMetacognitionRun } = await import("../src/metacognition/service.js");
    const runId = await startMetacognitionRun({ nestId, nodeId: AGENT, triggeredBy: `schedule:${priya.email}`, rateLimited: false });
    const r = await waitForRun(runId);
    expect(r.run.status).toBe("cancelled");
    expect(r.run.trace.skipped).toMatch(/no approved version/i);
  });

  it("EX-6: changed instructions wait for approval; the approved text is still what runs", async () => {
    const ok = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${AGENT}/approve`, {}, alex.apiKey);
    expect(ok.status, JSON.stringify(ok.data)).toBeLessThan(300);
    const edit = await jsonRequest(app, "PATCH", `/nests/${nestId}/nodes/${AGENT}`, { content: "Also check their feature pages." }, priya.apiKey);
    expect(edit.status, JSON.stringify(edit.data)).toBeLessThan(300);
    await jsonRequest(app, "POST", `/nests/${nestId}/nodes/${AGENT}/submit-review`, {}, priya.apiKey);
    const approved = await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${AGENT}?approved_only=1`, undefined, priya.apiKey);
    expect(approved.status).toBe(200);
    expect(approved.data.node.content).toContain("pricing pages");
    expect(approved.data.node.content).not.toContain("feature pages");
  });

  it("EX-7 (denied): Dana, an editor, cannot change the agent or its schedule", async () => {
    expect((await jsonRequest(app, "PUT", `/nests/${nestId}/metacognition/${AGENT}`, CONFIG, dana.apiKey)).status).toBe(403);
    expect((await jsonRequest(app, "POST", `/nests/${nestId}/schedules`, { agent_node: AGENT, every_minutes: 60 }, dana.apiKey)).status).toBe(403);
    const list = await jsonRequest(app, "GET", `/nests/${nestId}/schedules`, undefined, priya.apiKey);
    const id = list.data.schedules.find((s: any) => s.agent_node === AGENT).id;
    // To an editor the agent's schedule isn't there (PO-1725, rollup 4): 404, not 403.
    expect((await jsonRequest(app, "PATCH", `/nests/${nestId}/schedules/${id}`, { every_minutes: 60 }, dana.apiKey)).status).toBe(404);
  });

  it("EX-7 (denied): Dana, an editor, and Vic, a viewer, cannot set up, change, test-run or limit the agent", async () => {
    const list = await jsonRequest(app, "GET", `/nests/${nestId}/schedules`, undefined, priya.apiKey);
    const id = list.data.schedules.find((s: any) => s.agent_node === AGENT).id;
    for (const who of [dana, vic]) {
      for (const [method, path, body] of [
        ["PUT", `/nests/${nestId}/metacognition/${AGENT}`, CONFIG],
        ["PUT", `/nests/${nestId}/metacognition/${AGENT}`, { ...CONFIG, cost_limit_usd: 5 }],
        ["POST", `/nests/${nestId}/metacognition/${AGENT}/run`, { dry_run: true }],
        ["POST", `/nests/${nestId}/metacognition/${AGENT}/run`, {}],
        ["POST", `/nests/${nestId}/schedules`, { agent_node: AGENT, every_minutes: 60 }],
        ["PATCH", `/nests/${nestId}/schedules/${id}`, { at_time: "09:00", time_zone: "UTC" }],
      ] as const) {
        const r = await jsonRequest(app, method, path, body, who.apiKey);
        // A viewer is refused at write (403). To an editor the agent's schedule
        // isn't there, so PATCH answers 404 like a missing one (PO-1725, rollup 4).
        const want = method === "PATCH" && who === dana ? 404 : 403;
        expect(r.status, `${who.email} ${method} ${path} ${JSON.stringify(body)}`).toBe(want);
      }
    }
    // Nothing changed: no cost limit was saved.
    const view = await jsonRequest(app, "GET", `/nests/${nestId}/metacognition/${AGENT}`, undefined, priya.apiKey);
    expect(view.data.agent.cost_limit_usd ?? null).toBeNull();
  });

  it("EX-7 (hidden): Dana and Vic see none of the agent's runs or cost", async () => {
    const q = `/nests/${nestId}/runs?agent=${encodeURIComponent(AGENT)}`;
    const own = await jsonRequest(app, "GET", q, undefined, priya.apiKey);
    expect(own.data.runs.length).toBeGreaterThan(0);
    const runId = own.data.runs[0].id;
    for (const who of [dana, vic]) {
      const list = await jsonRequest(app, "GET", q, undefined, who.apiKey);
      expect(list.status).toBe(200);
      expect(list.data.runs).toEqual([]);
      expect((await jsonRequest(app, "GET", `/runs/${runId}`, undefined, who.apiKey)).status).toBe(404);
      for (const path of [`/nests/${nestId}/metacognition`, `/nests/${nestId}/metacognition/${AGENT}`, `/nests/${nestId}/metacognition/${AGENT}/stats`]) {
        expect((await jsonRequest(app, "GET", path, undefined, who.apiKey)).status, `${who.email} ${path}`).toBe(403);
      }
    }
  });

  it("EX-3: a test run names the person who started it, not the test: marker", async () => {
    const { startedBy } = await import("../src/metacognition/store.js");
    expect(startedBy(`test:${priya.email}`)).toBe(priya.email);
    expect(startedBy(`schedule:${priya.email}`)).toBe(`schedule:${priya.email}`);
  });

  it("EX-10: pausing the schedule leaves no next run", async () => {
    const list = await jsonRequest(app, "GET", `/nests/${nestId}/schedules`, undefined, priya.apiKey);
    const id = list.data.schedules.find((s: any) => s.agent_node === AGENT).id;
    const p = await jsonRequest(app, "PATCH", `/nests/${nestId}/schedules/${id}`, { enabled: false }, priya.apiKey);
    expect(p.status).toBe(200);
    expect(p.data.schedule.enabled).toBe(false);
    expect(p.data.schedule.next_due_at).toBeNull();
  });
});
