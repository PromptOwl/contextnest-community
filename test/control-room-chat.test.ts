/**
 * Control room in chat (PO-1666): a nest's keep-current agents and their
 * health in the Agents room, owner/admin only; the schedule op Hootie's tool
 * document binds to; the tool documents bind only to ops the server has.
 *
 * No model key: nothing here calls the model, and reading the room starts no run.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readdirSync, readFileSync } from "fs";
import { join } from "path";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
type User = { apiKey: string; userId: string; email: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let owner: User;
let admin: User;
let editor: User;
let stranger: User;
let nestId: string;
const AGENT = "nodes/curator";
const CONFIG = { persona: { name: "Curator", avatar: "CU" }, scope: { read: [], propose: [] }, caps: { max_proposals: 3 } };

async function callTool(key: string, name: string, args: Record<string, unknown>) {
  const res = await app.request(`/nests/${nestId}/mcp`, {
    method: "POST",
    headers: { ...MCP_HEADERS, Authorization: `Bearer ${key}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const text = await res.text();
  const line = text.startsWith("{") ? text : (text.split("\n").find((l: string) => l.startsWith("data: ")) ?? "").slice(6);
  const body = JSON.parse(line);
  return { text: String(body?.result?.content?.[0]?.text ?? body?.error?.message ?? ""), data: body?.result?.structuredContent, isError: body?.error !== undefined || body?.result?.isError === true };
}
const room = async (u: User) => {
  const r = await jsonRequest(app, "GET", `/me/chat/agents?nest=${nestId}`, undefined, u.apiKey);
  expect(r.status, JSON.stringify(r.data)).toBe(200);
  return r.data.room as { health: any[]; threads: any[]; rooms: any[] };
};
const runCount = async () => {
  const { getDb } = await import("../src/db/client.js");
  return ((await getDb().get("SELECT COUNT(*) AS n FROM runs WHERE nest_id = ?", [nestId])) as { n: number }).n;
};

beforeAll(async () => {
  process.env.FEATURE_WORKFLOW_PLANE = "true";
  process.env.FEATURE_METACOGNITION = "true";
  process.env.TEAM_CHAT_ENABLED = "true";
  process.env.EXPERIMENTAL_AGENT_STREAM = "true";
  env = setupTestEnv();
  app = await createTestApp("key", { ownerEmail: "priya@cr.test" });
  owner = await registerUser(app, "priya@cr.test", "Priya Owner");
  admin = await registerUser(app, "ada@cr.test", "Ada Admin");
  await resetAuthRateLimit();
  editor = await registerUser(app, "dana@cr.test", "Dana Editor");
  stranger = await registerUser(app, "sal@else.test", "Sal Stranger");
  await resetAuthRateLimit();
  nestId = (await jsonRequest(app, "POST", "/nests", { name: "Fernhill" }, owner.apiKey)).data.nest.id;
  await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: admin.email, permission: "admin" }, owner.apiKey);
  await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: editor.email, permission: "write" }, owner.apiKey);
  expect((await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Curator", content: "Keep the deal notes current.", type: "agent" }, owner.apiKey)).status).toBe(201);
  expect((await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title: "Juniper deal notes", content: "Pilot in March." }, owner.apiKey)).status).toBe(201);
  const saved = await callTool(owner.apiKey, "context_metacognition_configure", { agent: AGENT, ...CONFIG });
  expect(saved.isError, saved.text).toBe(false);
  // A failed run with steps, as the Control room's runs table keeps them.
  const { getDb } = await import("../src/db/client.js");
  const db = getDb();
  const at = new Date(Date.now() - 3600_000).toISOString();
  await db.run(
    "INSERT INTO runs (id, nest_id, agent_node, triggered_by, status, inputs, trace, started_at, finished_at) VALUES (?, ?, ?, ?, 'failed', NULL, ?, ?, ?)",
    ["run-cr-1", nestId, AGENT, owner.email, JSON.stringify({ error: "feed timed out" }), at, at],
  );
  await db.run("INSERT INTO run_steps (run_id, seq, node_id, edge_id, action, detail, at) VALUES (?, 1, ?, NULL, 'read', ?, ?)", ["run-cr-1", "nodes/juniper-deal-notes", JSON.stringify({ tool: "read_node" }), at]);
});

afterAll(async () => {
  const { waitForMetacognitionRuns } = await import("../src/metacognition/service.js");
  await waitForMetacognitionRuns();
  for (const k of ["FEATURE_WORKFLOW_PLANE", "FEATURE_METACOGNITION", "TEAM_CHAT_ENABLED", "EXPERIMENTAL_AGENT_STREAM"]) delete process.env[k];
  await env.cleanup();
});

describe("EX-5, EX-4: the schedule op", () => {
  it("EX-5 reads none, sets weekly, reads it back; the room shows the next run", async () => {
    const none = await callTool(owner.apiKey, "context_metacognition_schedule", { agent: AGENT });
    expect(none.isError, none.text).toBe(false);
    expect(none.data.schedule).toBeNull();
    const set = await callTool(admin.apiKey, "context_metacognition_schedule", { agent: AGENT, every_minutes: 10080 });
    expect(set.isError, set.text).toBe(false);
    expect(set.data.schedule).toEqual(expect.objectContaining({ every_minutes: 10080, enabled: true }));
    // The same row the REST routes manage.
    const rest = await jsonRequest(app, "GET", `/nests/${nestId}/schedules`, undefined, owner.apiKey);
    expect(rest.data.schedules).toEqual([expect.objectContaining({ agent_node: AGENT, every_minutes: 10080 })]);
    const bad = await callTool(owner.apiKey, "context_metacognition_schedule", { agent: AGENT, every_minutes: 1 });
    expect(bad.isError).toBe(true);
    const notAgent = await callTool(owner.apiKey, "context_metacognition_schedule", { agent: "nodes/juniper-deal-notes", every_minutes: 1440 });
    expect(notAgent.isError).toBe(true);
  });
});

describe("EX-1, EX-2, EX-3: health in the room, for owners and admins", () => {
  it("EX-1 / EX-3 the failing agent, its cadence, its last run and steps; reading starts no run", async () => {
    const before = await runCount();
    const h = (await room(owner)).health;
    expect(await runCount()).toBe(before);
    expect(h).toHaveLength(1);
    expect(h[0]).toEqual(expect.objectContaining({ nest_id: nestId, failing: 1, paused: 0 }));
    expect(h[0].next_run_at).toBeTruthy();
    const a = h[0].agents[0];
    expect(a).toEqual(expect.objectContaining({ node_id: AGENT, name: "Curator", state: "failing", every_minutes: 10080, runs_7d: 1 }));
    expect(a.runs[0]).toEqual(expect.objectContaining({ id: "run-cr-1", outcome: "failed" }));
    expect(a.runs[0].steps).toEqual(["read node: Juniper deal notes"]);
    expect((await room(admin)).health).toHaveLength(1);
  });

  it("EX-2 a switched-off agent counts as paused and has no next run", async () => {
    expect((await callTool(owner.apiKey, "context_metacognition_configure", { agent: AGENT, ...CONFIG, enabled: false })).isError).toBe(false);
    const h = (await room(owner)).health[0];
    expect(h).toEqual(expect.objectContaining({ paused: 1, failing: 0, next_run_at: null }));
    const mcp = await callTool(owner.apiKey, "context_channels", { action: "agents_room" });
    expect(mcp.text).toContain("Keep-current agents: 0 running, 1 paused");
    expect(mcp.text).toContain("Curator (nodes/curator): paused");
    expect((await callTool(owner.apiKey, "context_metacognition_configure", { agent: AGENT, ...CONFIG, enabled: true })).isError).toBe(false);
  });
});

describe("PO-1666 fix: configure with only { enabled } pauses or resumes and keeps the settings", () => {
  it("MCP and REST: the switch changes, nothing else; an editor is still refused", async () => {
    const off = await callTool(owner.apiKey, "context_metacognition_configure", { agent: AGENT, enabled: false });
    expect(off.isError, off.text).toBe(false);
    let a = (await jsonRequest(app, "GET", `/nests/${nestId}/metacognition/${AGENT}`, undefined, owner.apiKey)).data.agent;
    expect(a).toEqual(expect.objectContaining({ enabled: false }));
    expect(a.persona.name).toBe("Curator");
    expect(a.caps.max_proposals).toBe(3);
    expect((await room(owner)).health[0].paused).toBe(1);
    expect((await jsonRequest(app, "PUT", `/nests/${nestId}/metacognition/${AGENT}`, { enabled: true }, admin.apiKey)).status).toBe(200);
    a = (await jsonRequest(app, "GET", `/nests/${nestId}/metacognition/${AGENT}`, undefined, owner.apiKey)).data.agent;
    expect(a.enabled).toBe(true);
    expect(a.caps.max_proposals).toBe(3);
    expect((await callTool(editor.apiKey, "context_metacognition_configure", { agent: AGENT, enabled: false })).isError).toBe(true);
  });
});

describe("EX-6, EX-7 (denied)", () => {
  it("EX-6 an editor sees no keep-current agents or runs, and can't read or set the schedule", async () => {
    const r = await room(editor);
    expect(r.health).toEqual([]);
    expect(JSON.stringify(r)).not.toContain("Curator");
    expect(JSON.stringify(r)).not.toContain("feed timed out");
    const mcp = await callTool(editor.apiKey, "context_channels", { action: "agents_room" });
    expect(mcp.text).not.toContain("Keep-current");
    expect((await callTool(editor.apiKey, "context_metacognition_schedule", { agent: AGENT })).isError).toBe(true);
    expect((await callTool(editor.apiKey, "context_metacognition_schedule", { agent: AGENT, every_minutes: 1440 })).isError).toBe(true);
  });
  it("EX-7 someone not on the nest gets nothing", async () => {
    const r = await room(stranger);
    expect(r).toEqual(expect.objectContaining({ health: [], threads: [], rooms: [] }));
    expect((await callTool(stranger.apiKey, "context_metacognition_schedule", { agent: AGENT })).isError).toBe(true);
  });
});

describe("tool documents bind to ops the server has", () => {
  it("every mcp: binding in seeds/_hootie-system/tools names a registered tool, and writes go through the card", async () => {
    const { TOOL_CLASSIFICATION } = await import("../src/mcp/annotations.js");
    const dir = join(__dirname, "..", "seeds", "_hootie-system", "tools");
    const docs = readdirSync(dir).filter((n) => n.endsWith(".md"));
    expect(docs.length).toBeGreaterThan(0);
    for (const n of docs) {
      const front = /^---\n([\s\S]*?)\n---/.exec(readFileSync(join(dir, n), "utf8"))?.[1] ?? "";
      const bind = /binds_to: (\S+)/.exec(front)?.[1] ?? "";
      if (!bind.startsWith("mcp:")) continue;
      const op = bind.slice(4);
      expect(TOOL_CLASSIFICATION[op], `${n} binds to ${op}`).toBeTruthy();
      if (!TOOL_CLASSIFICATION[op].readOnlyHint) expect(front, `${n}: a write proposes`).toContain("writes: true");
    }
  });
});
