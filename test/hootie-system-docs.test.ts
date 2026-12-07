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
    const { systemDocs } = await import("../src/hootie/tool-docs.js");
    await sys.refreshSystemDocs();
    expect(promptRules().answering.join(" ")).toMatch(/cite it by its exact title/);
    const docs = await systemDocs();
    expect(docs.tools.map((t) => t.binds_to)).toEqual(expect.arrayContaining(["mcp:context_search", "mcp:context_update"]));
    expect(docs.prompts.find((p) => p.requires.includes("list_nests"))?.lines.join(" ")).toContain("{searches}");
  });

  it("an approved edit wins on the next turn; a new tool document adds a tool; the nest is not listed", async () => {
    const nestId = await sys.ensureSystemNest(priya.userId!);
    await sys.publishAs(nestId, "nodes/prompts/answering", "How Hootie answers", "EDITED-RULE: answer in haiku.", priya.email, "test");
    await sys.publishAs(nestId, "nodes/tools/context_versions", "context_versions", "```yaml\nname: context_versions\nbinds_to: mcp:context_versions\n```\n\nA document's history, every version.", priya.email, "test");
    await sys.refreshSystemDocs();
    const { promptRules, buildSystemPrompt } = await import("../src/hootie/prompt.js");
    expect(promptRules().answering).toEqual(["EDITED-RULE: answer in haiku."]);
    expect(buildSystemPrompt({ nestName: "N", userEmail: "p@x.test", anchor: null, blocks: [] }).system).toContain("EDITED-RULE");
    const { systemDocs } = await import("../src/hootie/tool-docs.js");
    expect((await systemDocs()).tools).toContainEqual(expect.objectContaining({ name: "context_versions", binds_to: "mcp:context_versions", description: "A document's history, every version." }));
    const list = await jsonRequest(app, "GET", "/nests", undefined, priya.apiKey);
    expect(JSON.stringify(list.data)).not.toContain(nestId);
  });
});
