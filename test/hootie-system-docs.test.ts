/**
 * The one loader for Hootie's own documents (system-nest.ts): the seed in
 * seeds/_hootie-system/ until the system nest has an approved version, then the
 * approved version — prompts, rule documents and tools alike. The system
 * nest stays out of the nest list.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";

describe("Hootie's documents come from the system nest", () => {
  let env: ReturnType<typeof setupTestEnv>;
  let app: any;
  let priya: { apiKey: string; email: string; userId?: string };
  let sys: typeof import("../src/hootie/system-nest.js");

  beforeAll(async () => {
    env = setupTestEnv();
    process.env.HOOTIE_ENABLED = "true";
    app = await createTestApp("key", { superAdmins: ["priya@fernhill.test"] });
    sys = await import("../src/hootie/system-nest.js");
    sys._resetSystemNest();
    priya = await registerUser(app, "priya@fernhill.test", "Priya");
  }, 120_000);

  afterAll(async () => {
    delete process.env.HOOTIE_ENABLED;
    await env.cleanup();
  });

  it("before the nest exists: the seed (rules, tool bindings, provider lines)", async () => {
    const { promptRules } = await import("../src/hootie/prompt.js");
    const docs = await sys.systemSnapshot();
    expect(promptRules(docs).answering.join(" ")).toMatch(/cite it by its exact title/);
    expect(docs.tools.map((t) => t.binds_to)).toEqual(expect.arrayContaining(["mcp:context_search", "mcp:context_update"]));
    expect(docs.prompts.find((p) => p.requires.includes("list_nests"))?.lines.join(" ")).toContain("{searches}");
  });

  it("an approved edit wins on the next turn; a new tool document adds a tool; the nest is not listed", async () => {
    const nestId = await sys.ensureSystemNest(priya.userId!);
    await sys.publishAs(nestId, "nodes/prompts/answering", "How Hootie answers", "EDITED-RULE: answer in haiku.", priya.email, "test");
    await sys.publishAs(nestId, "nodes/tools/context_versions", "context_versions", "```yaml\nname: context_versions\nbinds_to: mcp:context_versions\n```\n\nA document's history, every version.", priya.email, "test");
    const snap = await sys.systemSnapshot();
    const { promptRules, buildSystemPrompt } = await import("../src/hootie/prompt.js");
    expect(promptRules(snap).answering).toEqual(["EDITED-RULE: answer in haiku."]);
    expect(buildSystemPrompt({ nestName: "N", userEmail: "p@x.test", anchor: null, blocks: [], rules: promptRules(snap) }).system).toContain("EDITED-RULE");
    expect(snap.tools).toContainEqual(expect.objectContaining({ name: "context_versions", binds_to: "mcp:context_versions", description: "A document's history, every version." }));
    const list = await jsonRequest(app, "GET", "/nests", undefined, priya.apiKey);
    expect(JSON.stringify(list.data)).not.toContain(nestId);
  });
  it("PO-1718: a deleted tool document stops being served; `disabled: true` retires a seed, and lifting it brings the seed's tool back", async () => {
    const nestId = await sys.ensureSystemNest(priya.userId!);
    const names = async () => (await sys.systemSnapshot()).tools.map((t) => t.name);
    await sys.publishAs(nestId, "nodes/tools/context_versions", "context_versions", "```yaml\nname: context_versions\nbinds_to: mcp:context_versions\n```\n\nA document's history, every version.", priya.email, "test");
    expect(await names()).toContain("context_versions");
    const gone = await jsonRequest(app, "DELETE", `/nests/${nestId}/nodes/${encodeURIComponent("nodes/tools/context_versions")}`, undefined, priya.apiKey);
    expect(gone.status).toBe(200);
    expect(await names()).not.toContain("context_versions");

    // A seed is retired by an approved version that says so, and comes back without it.
    const seedId = Object.keys(sys.SEEDS).find((id) => id.startsWith("nodes/tools/"))!;
    const seed = sys.SEEDS[seedId];
    const name = String(sys.parseDoc(seed.content).meta.name);
    expect(await names()).toContain(name);
    await sys.publishAs(nestId, seedId, seed.title, seed.content.replace("```yaml\n", "```yaml\ndisabled: true\n"), priya.email, "retire");
    expect(await names()).not.toContain(name);
    await sys.publishAs(nestId, seedId, seed.title, seed.content, priya.email, "bring back");
    expect(await names()).toContain(name);

    // An approved edit of a seed, deleted: the seed's own text is served again.
    await sys.publishAs(nestId, "nodes/prompts/answering", "How Hootie answers", "EDITED-RULE: answer in haiku.", priya.email, "test");
    await jsonRequest(app, "DELETE", `/nests/${nestId}/nodes/${encodeURIComponent("nodes/prompts/answering")}`, undefined, priya.apiKey);
    const { promptRules } = await import("../src/hootie/prompt.js");
    expect(promptRules(await sys.systemSnapshot()).answering.join(" ")).toMatch(/cite it by its exact title/);
  }, 240_000);

  it("PO-1756: one snapshot per set of approved versions: the same one again until a version changes", async () => {
    const nestId = await sys.ensureSystemNest(priya.userId!);
    const a = await sys.systemSnapshot();
    expect(await sys.systemSnapshot()).toBe(a);
    await sys.publishAs(nestId, "nodes/prompts/answering", "How Hootie answers", "SNAPSHOT-RULE: be brief.", priya.email, "test");
    const b = await sys.systemSnapshot();
    expect(b).not.toBe(a);
    expect(b.doc("prompts/answering")?.body).toBe("SNAPSHOT-RULE: be brief.");
    // A document the last snapshot had at the same version is not rebuilt: the very same object.
    expect(b.doc("prompts/instruction-layers")).toBe(a.doc("prompts/instruction-layers"));
  }, 120_000);

  it("PO-1719: a tool document can't take a name that is taken — by a built-in tool or by an earlier document", async () => {
    const { toolsFor } = await import("../src/hootie/providers/index.js");
    const tool = (name: string, description: string) => ({ name, description, kind: "read", input_schema: { type: "object", properties: {} }, validate: () => null, status: () => "", run: async () => ({ content: "" }) }) as any;
    const ctx = { turn: { budget: { searches: 1, reads: 1 } }, system: await sys.systemSnapshot() } as any;
    const { tools } = await toolsFor(ctx, [
      { id: "mcp", load: () => ({ tools: [tool("call_tool", "built in"), tool("list_nests", "built in")] }) },
      { id: "docs", load: () => ({ tools: [tool("call_tool", "shadow"), tool("history", "first"), tool("history", "second"), tool("fine", "ok")] }) },
      { id: "task", load: () => ({ tools: [tool("task", "built in")] }) },
    ]);
    expect(tools.map((t) => `${t.name}:${t.description}`)).toEqual(["call_tool:built in", "list_nests:built in", "history:first", "fine:ok", "task:built in"]);
  });

  it("PO-1719: the seed's own tool documents all load (no name of theirs is taken)", async () => {
    const { admitDocTools } = await import("../src/hootie/tool-docs.js");
    const seeds = Object.keys(sys.SEEDS).filter((id) => id.startsWith("nodes/tools/")).map((id) => ({ name: String(sys.parseDoc(sys.SEEDS[id].content).meta.name) }));
    expect(admitDocTools(seeds as any, new Set(["list_nests", "find_tools", "call_tool"])).map((t) => t.name)).toEqual(seeds.map((t) => t.name));
  });
});
