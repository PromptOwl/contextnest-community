/**
 * One Setup page per nest (PO-1635, One nest shape story 3): what Setup shows,
 * read in one call. REST `GET /nests/:id/setup` and MCP `context_nest_setup`
 * answer the same, from the same service.
 *
 * EX-14 / EX-15 / EX-16 / EX-19 are the server half of the epic's examples
 * (the UI half is ui/src/lib/nest-tabs.test.ts and
 * ui/src/components/nest/NestSetupPage.test.tsx). The denied rows: an editor
 * gets Sources, Agents and a read-only Who can read it, and nothing that is
 * owner-only; a viewer gets no Setup (403); someone with no access gets 404
 * and learns nothing.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers.js";

const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
type User = { apiKey: string; userId: string; email: string };

let env: ReturnType<typeof setupTestEnv>;
let app: any;
let db: any;
let priya: User; // owner
let dana: User; // editor
let vic: User; // viewer
let sal: User; // no access
let nestId: string;

async function rpc(path: string, method: string, params: Record<string, unknown>, apiKey: string) {
  const res = await app.request(path, {
    method: "POST",
    headers: { ...MCP_HEADERS, Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const ct = res.headers.get("content-type") || "";
  if (ct.includes("application/json")) return { status: res.status, body: await res.json() };
  const text = await res.text();
  const line = text.split("\n").find((l: string) => l.startsWith("data: "));
  return { status: res.status, body: line ? JSON.parse(line.slice("data: ".length)) : { raw: text } };
}
async function callTool(apiKey: string, args: Record<string, unknown> = {}) {
  const { body } = await rpc(`/nests/${nestId}/mcp`, "tools/call", { name: "context_nest_setup", arguments: args }, apiKey);
  return {
    text: String(body?.result?.content?.[0]?.text ?? body?.error?.message ?? ""),
    data: body?.result?.structuredContent,
    isError: body?.result?.isError === true || !!body?.error,
  };
}
const setup = (u: User) => jsonRequest(app, "GET", `/nests/${nestId}/setup`, undefined, u.apiKey);

beforeAll(async () => {
  env = setupTestEnv();
  process.env.FEATURE_WORKFLOW_PLANE = "true";
  process.env.FEATURE_METACOGNITION = "true";
  process.env.FEATURE_SURFACES = "true";
  app = await createTestApp("key", { ownerEmail: "admin@server.test" });
  db = (await import("../src/db/client.js")).getDb();
  // The server's license admin registers first; Priya owns Fernhill without
  // being a server admin, so her answers are an owner's, not an admin's.
  await registerUser(app, "admin@server.test", "Admin");
  priya = await registerUser(app, "priya@fernhill.test", "Priya");
  dana = await registerUser(app, "dana@fernhill.test", "Dana");
  await resetAuthRateLimit();
  vic = await registerUser(app, "vic@fernhill.test", "Vic");
  sal = await registerUser(app, "sal@else.test", "Sal");
  const created = await jsonRequest(app, "POST", "/nests", { name: "Fernhill", recipe: "operations" }, priya.apiKey);
  expect(created.status, JSON.stringify(created.data)).toBe(201);
  nestId = created.data.nest.id;
  for (const [u, permission] of [
    [dana, "write"],
    [vic, "read"],
  ] as const) {
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: u.email, permission }, priya.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
  }
  // A distill of a public site by Priya, one by Dana (done, with drafts).
  const now = new Date().toISOString();
  const distill = (id: string, userId: string, url: string, nodes: string[]) =>
    db.run(
      "INSERT INTO distill_jobs (id, nest_id, user_id, url, status, phase, done_steps, total_steps, nodes_json, created_at, updated_at) VALUES (?, ?, ?, ?, 'done', 'done', 3, 3, ?, ?, ?)",
      [id, nestId, userId, url, JSON.stringify(nodes), now, now],
    );
  await distill("d-priya", priya.userId, "https://fernhill.example/", ["nodes/a", "nodes/b"]);
  await distill("d-dana", dana.userId, "https://github.com/PromptOwl/fernhill-docs", ["nodes/c"]);
  // Slack: #deals bound to Fernhill.
  await db.run(
    "INSERT INTO surface_installs (id, org_id, surface, mode, tenant_key, home_nest_id, installed_by_user_id, status) VALUES ('inst-1', 'default', 'slack', 'hosted', 'T1', ?, ?, 'active')",
    [nestId, priya.userId],
  );
  await db.run(
    "INSERT INTO surface_bindings (id, install_id, org_id, nest_id, conversation_id, conversation_kind, conversation_name, status) VALUES ('b-1', 'inst-1', 'default', ?, 'C1', 'public_channel', 'deals', 'active')",
    [nestId],
  );
});

afterAll(async () => {
  await env.cleanup();
});

describe("EX-14: an owner opens Setup", () => {
  it("gets five sections in order: Template, Sources, Agents, Who can read it, Where it opens", async () => {
    const r = await setup(priya);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.sections).toEqual(["template", "sources", "agents", "access", "opens-on"]);
    expect(r.data.role).toBe("owner");
  });

  it("Template names the recipe the nest started from", async () => {
    const r = await setup(priya);
    expect(r.data.template.blank).toBe(false);
    expect(r.data.template.applied[0]).toMatchObject({ id: "operations", name: "Operations" });
    expect(typeof r.data.template.applied[0].purpose).toBe("string");
  });

  it("Sources lists every distill of the nest, newest run per address, with its drafts", async () => {
    const r = await setup(priya);
    const urls = r.data.sources.distills.map((d: any) => d.url).sort();
    expect(urls).toEqual(["https://fernhill.example/", "https://github.com/PromptOwl/fernhill-docs"]);
    expect(r.data.sources.distills.find((d: any) => d.url === "https://fernhill.example/")).toMatchObject({ status: "done", drafts: 2 });
  });

  it("Agents says whether keep-current agents are on here and that the owner sets them up", async () => {
    const r = await setup(priya);
    expect(r.data.agents).toMatchObject({ available: true, can_manage: true });
    expect(Array.isArray(r.data.agents.list)).toBe(true);
  });

  it("Who can read it: visibility, people, review; the owner can change it", async () => {
    const r = await setup(priya);
    expect(r.data.access).toMatchObject({ visibility: "private", can_change: true });
    expect(r.data.access.people).toBe(3);
    expect(typeof r.data.access.review_on).toBe("boolean");
  });
});

describe("EX-16: Slack is connected", () => {
  it("the Slack source shows the conversations bound to the nest", async () => {
    const r = await setup(priya);
    expect(r.data.sources.slack.conversations).toEqual([{ name: "deals", kind: "public_channel", status: "active" }]);
    expect(r.data.sources.slack.connected).toBe(true);
  });
});

describe("EX-19: Where it opens set to Stream", () => {
  it("is what Setup reads back", async () => {
    expect((await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { opens_on: "stream" }, priya.apiKey)).status).toBe(200);
    expect((await setup(priya)).data.opens_on).toBe("stream");
    expect((await jsonRequest(app, "GET", `/nests/${nestId}`, undefined, vic.apiKey)).data.nest.opens_on).toBe("stream");
  });
});

describe("EX-15 (denied): an editor opens Setup", () => {
  it("gets Sources, Agents and Who can read it, and no Template or Where it opens", async () => {
    const r = await setup(dana);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.role).toBe("editor");
    expect(r.data.sections).toEqual(["sources", "agents", "access"]);
    expect(r.data.template).toBeNull();
    expect(r.data.opens_on).toBeNull();
  });

  it("Who can read it is read-only", async () => {
    expect((await setup(dana)).data.access.can_change).toBe(false);
  });

  it("sees only the distills they ran, and no Slack bindings (owner or admin only, as before)", async () => {
    const r = await setup(dana);
    expect(r.data.sources.distills.map((d: any) => d.url)).toEqual(["https://github.com/PromptOwl/fernhill-docs"]);
    expect(r.data.sources.slack).toBeNull();
    expect(JSON.stringify(r.data)).not.toContain("deals");
    expect(JSON.stringify(r.data)).not.toContain("fernhill.example");
  });

  it("Agents: the editor is told an owner sets them up, and gets no list", async () => {
    const r = await setup(dana);
    expect(r.data.agents).toMatchObject({ available: true, can_manage: false, list: null });
  });
});

describe("EX-6 (denied): a read-only member and someone with no access", () => {
  it("a viewer gets no Setup: 403, and nothing about the nest's sources", async () => {
    const r = await setup(vic);
    expect(r.status).toBe(403);
    expect(JSON.stringify(r.data)).not.toMatch(/deals|fernhill\.example|operations/i);
  });

  it("someone with no access gets 404 and learns nothing", async () => {
    const r = await setup(sal);
    expect(r.status).toBe(404);
    expect(JSON.stringify(r.data)).not.toMatch(/deals|fernhill|operations/i);
  });
});

describe("MCP parity: context_nest_setup answers what GET /nests/:id/setup answers", () => {
  it("the owner's and the editor's answers are the REST answers", async () => {
    for (const u of [priya, dana]) {
      const rest = (await setup(u)).data;
      const mcp = await callTool(u.apiKey);
      expect(mcp.isError, mcp.text).toBe(false);
      expect(mcp.data).toEqual(rest);
    }
  });

  it("the text names the sections in order", async () => {
    const mcp = await callTool(priya.apiKey);
    expect(mcp.text).toMatch(/Template.*Sources.*Agents.*Who can read it.*Where it opens/s);
  });

  it("a viewer is refused and someone with no access is told the nest is not found", async () => {
    const v = await callTool(vic.apiKey);
    expect(v.isError).toBe(true);
    expect(v.text).toMatch(/owner or editor/i);
    const s = await callTool(sal.apiKey);
    expect(s.isError).toBe(true);
    expect(s.text).not.toMatch(/deals|fernhill|operations/i);
  });

  it("is a read tool: a read-only key may call it", async () => {
    const { MCP_READ_TOOLS } = await import("../src/mcp/tools.js");
    expect(MCP_READ_TOOLS.has("context_nest_setup")).toBe(true);
  });
});

// Red team 2026-12-07 (HIGH): a read-only member who is a reviewer saw a Setup
// entry in the app, and behind it a page that never loaded, because the app
// worked out who gets Setup by its own rule while this route refused. The
// nest read now carries the server's answer, from the rule this route uses.
describe("the nest read says who gets Setup, by the Setup route's own rule", () => {
  const nest = (u: User) => jsonRequest(app, "GET", `/nests/${nestId}`, undefined, u.apiKey);
  let rae: User; // reads the nest, and reviews its drafts

  it("a read-only member who is a reviewer: GET /setup is 403, and the nest read says no Setup", async () => {
    await resetAuthRateLimit();
    rae = await registerUser(app, "rae@fernhill.test", "Rae");
    const c = await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: rae.email, permission: "read" }, priya.apiKey);
    expect(c.status, JSON.stringify(c.data)).toBeLessThan(300);
    const st = await jsonRequest(app, "POST", `/nests/${nestId}/stewards`, { scope: "nest", email: rae.email, role: "reviewer" }, priya.apiKey);
    expect(st.status, JSON.stringify(st.data)).toBeLessThan(300);
    expect((await setup(rae)).status).toBe(403);
    const n = await nest(rae);
    expect(n.status).toBe(200);
    expect(n.data.setup).toBeNull();
  });

  it("owner, editor and viewer: the nest read's `setup` is the role and sections GET /setup answers with", async () => {
    for (const u of [priya, dana]) {
      const full = (await setup(u)).data;
      expect((await nest(u)).data.setup).toEqual({ role: full.role, sections: full.sections });
    }
    expect((await nest(vic)).data.setup).toBeNull();
  });
});
