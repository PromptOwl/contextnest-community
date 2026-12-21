/**
 * PO-1614: agents and people are told how to build an app.
 *
 * A view with an html block and a data block bound to a table (write_to for
 * write-back) is a live app. One recipe text (src/views/app-recipe.ts) tells
 * every reader how to build one: the MCP create/update descriptions, Hootie's
 * system prompt, API.md and a "Build an app" document in every recipe seed.
 * Each `it` names the example it covers (EX-1..EX-6).
 */
import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from "./helpers.js";
import { parseManifest } from "../src/surfaces/services/seed-format.js";

const ROOT = process.cwd();
const RECIPES = ["product-factory", "gtm-factory", "operations", "ideation"];
/** The words every copy of the recipe must carry. */
const STEPS = [/type:? "?table"?/i, /:key/, /type:? "?artifact"?/i, /type:? "?view"?/i, /data_from/, /write_to/, /view:app/];

const toolDesc = async (name: string) => {
  const { TOOL_DEFINITIONS } = await import("../src/mcp/tools.js");
  const t = TOOL_DEFINITIONS.find((x: { name: string }) => x.name === name);
  expect(t, name).toBeTruthy();
  return String(t!.description);
};

describe("the recipe text", () => {
  it("is one exported text that names every step", async () => {
    const { APP_RECIPE } = await import("../src/views/app-recipe.js");
    for (const re of STEPS) expect(APP_RECIPE).toMatch(re);
    // The frame's sandbox has no allow-forms: a <form> never submits.
    expect(APP_RECIPE).toMatch(/not a <form>/);
    // The one place agents learn an app can write rows, and that both parts need approving (#764 review).
    expect(APP_RECIPE).toMatch(/reads and writes table rows/);
    expect(APP_RECIPE).toMatch(/the view and the artifact approved/);
    // Compact: it rides on every tools/list.
    expect(APP_RECIPE.length).toBeLessThanOrEqual(900);
  });
});

describe("EX-1 (agent): context_create tells an agent how to build an app", () => {
  it("the description carries the recipe", async () => {
    const { APP_RECIPE } = await import("../src/views/app-recipe.js");
    const d = await toolDesc("context_create");
    expect(d).toContain(APP_RECIPE);
  });
});

describe("EX-2 (agent): context_update tells an agent how to make a view an app", () => {
  it("the description points at the same blocks", async () => {
    const d = await toolDesc("context_update");
    expect(d).toMatch(/write_to/);
    expect(d).toMatch(/data_from/);
    expect(d).toMatch(/view:app/);
  });
});

describe("EX-3 (agent): the server-level endpoint carries the same recipe", () => {
  it("SERVER_TOOL_DEFINITIONS context_create includes it", async () => {
    const { APP_RECIPE } = await import("../src/views/app-recipe.js");
    const { SERVER_TOOL_DEFINITIONS } = await import("../src/mcp/server-routes.js");
    const t = SERVER_TOOL_DEFINITIONS.find((x: { name: string }) => x.name === "context_create");
    expect(String(t?.description)).toContain(APP_RECIPE);
  });
});

describe("EX-4: Hootie knows the recipe and that it cannot build the app itself", () => {
  it("the system prompt holds the recipe and the limit", async () => {
    const { buildSystemPrompt } = await import("../src/hootie/prompt.js");
    const p = buildSystemPrompt({ nestName: "Fernhill", userEmail: "priya@fernhill.test", anchor: null, blocks: [] }).system;
    for (const re of STEPS) expect(p).toMatch(re);
    expect(p).toMatch(/cannot (create|make)/i);
    // po-1773: the limit is required in every such answer, even from a nest document.
    expect(p).toMatch(/MUST end with one sentence that says you cannot create these from this panel/);
    // The recipe is product knowledge, not a nest fact: it sits before the documents.
    expect(p.indexOf("write_to")).toBeLessThan(p.indexOf("<documents>"));
  });
});

describe("EX-5: API.md has a Build an app section with the contract as built", () => {
  const api = readFileSync(join(ROOT, "API.md"), "utf8");
  const start = api.search(/^#{2,4} Build an app/m);
  const section = start < 0 ? "" : api.slice(start, start + 6000);
  it("the section exists and carries the recipe", () => {
    expect(start).toBeGreaterThan(-1);
    for (const re of STEPS) expect(section).toMatch(re);
  });
  it("states what an app reads and writes", () => {
    expect(section).toMatch(/table rows?.{0,40}read and write/i);
    expect(section).toMatch(/`list`.{0,80}read only/i);
    expect(section).toMatch(/`md`.{0,80}read only/i);
    expect(section).toMatch(/id, title, version, status, tags/);
    expect(section).toMatch(/nest-write-token/);
    expect(section).toMatch(/nest-write-result/);
    expect(section).toMatch(/allow-forms/);
    expect(section).not.toMatch(/onsubmit/);
  });
});

describe("EX-6: every recipe seed brings a Build an app document", () => {
  const readSeedNode = (seed: string) => readFileSync(join(ROOT, "seeds", seed, "build-an-app.md"), "utf8").replace(/\r\n/g, "\n");
  it("each seed lists it at the nest root, and every copy is the same text", () => {
    const first = readSeedNode(RECIPES[0]);
    expect(first).toMatch(/^---\ntitle: Build an app\n---/);
    for (const re of STEPS) expect(first).toMatch(re);
    expect(first).toMatch(/not a `<form>`/);
    for (const seed of RECIPES) {
      const m = parseManifest(readFileSync(join(ROOT, "seeds", seed, "seed.md"), "utf8"));
      expect(m.nodes, seed).toContainEqual({ id: `seeds/${seed}/build-an-app`, target: "build-an-app" });
      expect(readSeedNode(seed), seed).toBe(first);
    }
  });

  let owner: Awaited<ReturnType<typeof registerUser>>;
  let app: any;
  beforeAll(async () => {
    setupTestEnv();
    app = await createTestApp("key", { ownerEmail: "priya@fernhill.test" });
    owner = await registerUser(app, "priya@fernhill.test", "Priya");
  });
  it("a nest made from a recipe has nodes/build-an-app; a blank nest does not", async () => {
    const r = await jsonRequest(app, "POST", "/nests", { name: "Fernhill", recipe: "operations" }, owner.apiKey);
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    const doc = await jsonRequest(app, "GET", `/nests/${r.data.nest.id}/nodes/nodes/build-an-app`, undefined, owner.apiKey);
    expect(doc.status).toBe(200);
    expect(doc.data.node.content).toMatch(/write_to/);
    const blank = await jsonRequest(app, "POST", "/nests", { name: "Blank one" }, owner.apiKey);
    const none = await jsonRequest(app, "GET", `/nests/${blank.data.nest.id}/nodes/nodes/build-an-app`, undefined, owner.apiKey);
    expect(none.status).toBe(404);
  });
});
