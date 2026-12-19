/**
 * PO-1464: a nest's task rules can refuse a move out of backlog until the
 * task's body has the sections a story needs (its Examples). The rule sits in
 * the shared update path, so REST, the UI and MCP get the same refusal.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest, resetAuthRateLimit } from "./helpers";
import { cleanTaskRules, leaveStageRefusal, NO_TASK_RULES } from "../src/nodes/task-rules.js";

let env: ReturnType<typeof setupTestEnv>;
let app: any;
type U = { apiKey: string; email: string };
let owner: U, writer: U;
let nestId: string;
const REFUSAL = "Add the Examples section before this task leaves backlog.";

async function mcp(apiKey: string, name: string, args: Record<string, unknown>) {
  const res = await app.request(`/nests/${nestId}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const ct = res.headers.get("content-type") || "";
  const body = ct.includes("application/json")
    ? await res.json()
    : JSON.parse((await res.text()).split("\n").find((l: string) => l.startsWith("data: "))!.slice(6));
  return body.result as { content: { text: string }[]; isError?: boolean };
}

const task = async (title: string, content: string) => {
  const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes`, { title, type: "task", content, tags: ["#stage:backlog"] }, writer.apiKey);
  expect(r.status).toBeLessThan(300);
  return r.data.node?.id ?? r.data.id;
};
const tagsOf = async (id: string) => (await jsonRequest(app, "GET", `/nests/${nestId}/nodes/${id}`, undefined, owner.apiKey)).data.node.tags as string[];
const move = (id: string, u: U = writer) => jsonRequest(app, "PATCH", `/nests/${nestId}/nodes/${id}`, { tags: ["#stage:in-progress"] }, u.apiKey);

beforeAll(async () => {
  env = setupTestEnv();
  app = await createTestApp("key");
  owner = await registerUser(app, "owner@acme.test");
  await resetAuthRateLimit();
  writer = await registerUser(app, "writer@acme.test");
  const n = await jsonRequest(app, "POST", "/nests", { name: "Factory" }, owner.apiKey);
  nestId = n.data.nest.id;
  await jsonRequest(app, "POST", `/nests/${nestId}/collaborators`, { email: writer.email, permission: "write" }, owner.apiKey, { "X-Confirm-Billing": "true" } as any);
  const set = await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, {
    task_rules: { exclusive_namespaces: ["stage"], default_stage_tag: "stage:backlog", ticket_numbering: false, leave_stage_sections: { backlog: ["Examples"] } },
  }, owner.apiKey);
  expect(set.status).toBe(200);
});

afterAll(() => env.cleanup());

describe("PO-1464: a task needs its Examples to leave backlog", () => {
  it("EX-1: a writer's move without Examples is refused, and the tag stays backlog", async () => {
    const id = await task("No examples", "## TL;DR\nSomething.");
    const r = await move(id);
    expect(r.status).toBe(400);
    expect(r.data.error).toBe(REFUSAL);
    expect((await tagsOf(id)).map((t) => t.replace(/^#/, ""))).toContain("stage:backlog");
  });

  it("EX-2: the MCP stage change gets the same refusal", async () => {
    const id = await task("No examples MCP", "Just text.");
    const r = await mcp(writer.apiKey, "context_update", { id, tags: ["#stage:in-progress"] });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain(REFUSAL);
  });

  it("access: the owner is refused too", async () => {
    const id = await task("Owner tries", "No section.");
    expect((await move(id, owner)).status).toBe(400);
  });

  it("EX-3: a task with the Examples section moves", async () => {
    const id = await task("Has examples", "## Examples\n| EX-1 | ... |");
    expect((await move(id)).status).toBe(200);
  });

  it("adding the section in the same write lets it move", async () => {
    const id = await task("Adds examples", "Nothing yet.");
    const r = await jsonRequest(app, "PATCH", `/nests/${nestId}/nodes/${id}`, { content: "### examples\nEX-1", tags: ["#stage:in-progress"] }, writer.apiKey);
    expect(r.status).toBe(200);
  });

  it("access: a writer can't set the rule", async () => {
    const r = await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { task_rules: { leave_stage_sections: {} } }, writer.apiKey);
    expect(r.status).toBe(403);
  });

  it("access: an agent key can't set the rule", async () => {
    process.env.TEAM_CHAT_ENABLED = "true"; // hiring needs team chat
    const h = await jsonRequest(app, "POST", `/nests/${nestId}/hire`, { kind: "key", handle: "rulebot" }, writer.apiKey);
    expect(h.status, JSON.stringify(h.data)).toBe(201);
    delete process.env.TEAM_CHAT_ENABLED;
    const r = await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { task_rules: { leave_stage_sections: {} } }, h.data.api_key);
    expect(r.status).toBe(403);
  });

  it("a bulk move (board, context_bulk_update) gets the same refusal", async () => {
    const id = await task("Bulk no examples", "No section.");
    const r = await jsonRequest(app, "POST", `/nests/${nestId}/nodes/bulk-update`, { ids: [id], patch: { add_tags: ["#stage:in-progress"], remove_tags: ["#stage:backlog"] } }, writer.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data.results[0].outcome, JSON.stringify(r.data)).not.toBe("updated");
    expect(JSON.stringify(r.data.results[0])).toContain("Examples");
    expect((await tagsOf(id)).map((t) => t.replace(/^#/, ""))).toContain("stage:backlog");
  });

  it("a settings save that leaves the field out (the settings card) keeps the rule", async () => {
    await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { task_rules: { exclusive_namespaces: ["stage"], default_stage_tag: "stage:backlog", ticket_numbering: false } }, owner.apiKey);
    const id = await task("Still ruled", "No section.");
    expect((await move(id)).status).toBe(400);
  });

  it("EX-4: with no required sections set, any task moves", async () => {
    await jsonRequest(app, "PATCH", `/nests/${nestId}/settings`, { task_rules: { exclusive_namespaces: ["stage"], default_stage_tag: "stage:backlog", ticket_numbering: false, leave_stage_sections: {} } }, owner.apiKey);
    const id = await task("Free move", "No section.");
    expect((await move(id)).status).toBe(200);
  });
});

describe("leaveStageRefusal (pure)", () => {
  const rules = cleanTaskRules({ exclusive_namespaces: ["stage"], default_stage_tag: "stage:backlog", leave_stage_sections: { backlog: ["Examples", "Access table"] } });
  it("names every missing section", () => {
    expect(leaveStageRefusal(["#stage:backlog"], ["#stage:ready"], "", rules)).toBe(
      "Add the Examples and Access table sections before this task leaves backlog.",
    );
  });
  it("only a move out of the listed stage is checked", () => {
    expect(leaveStageRefusal(["#stage:ready"], ["#stage:done"], "", rules)).toBeNull();
    expect(leaveStageRefusal(["#stage:backlog"], ["#stage:backlog", "#x"], "", rules)).toBeNull();
  });
  it("the section must be a heading line, not a word in the text", () => {
    expect(leaveStageRefusal(["#stage:backlog"], ["#stage:ready"], "See Examples below", rules)).not.toBeNull();
  });
  it("a body with Windows line ends has its sections", () => {
    expect(leaveStageRefusal(["#stage:backlog"], ["#stage:ready"], "## Examples\r\nEX-1\r\n## Access table\r\n| a |\r\n", rules)).toBeNull();
  });
  it("no rule, no check", () => {
    expect(leaveStageRefusal(["#stage:backlog"], ["#stage:ready"], "", { ...NO_TASK_RULES })).toBeNull();
  });
  it("a bad rule is refused when set", () => {
    expect(() => cleanTaskRules({ leave_stage_sections: { backlog: "Examples" } })).toThrow(/list of 1–10 section names/);
  });
});
