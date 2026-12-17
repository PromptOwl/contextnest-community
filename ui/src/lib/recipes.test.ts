import { describe, it, expect } from "vitest";
import {
  BLANK_RECIPE_ID,
  HARNESS_CHOICES,
  appliedSummary,
  orderedRecipes,
  pickerOrder,
  recipeGroups,
  recipeParam,
  recipeSummary,
  stageLabel,
  type Recipe,
} from "./recipes";

const recipe = (over: Partial<Recipe> & { id: string }): Recipe => ({
  name: over.id,
  purpose: "p",
  description: null,
  version: 1,
  source: "bundled",
  gets: { folders: [], documents: [], instructions: false, definitions: 0, boards: [], channels: [], agents: [], distill: false },
  ...over,
});

describe("stageLabel", () => {
  it("turns a stage slug into a heading", () => {
    expect(stageLabel("red-team")).toBe("Red team");
    expect(stageLabel("prd")).toBe("PRD");
    expect(stageLabel("smoke-eval")).toBe("Smoke eval");
    expect(stageLabel("in-progress")).toBe("In progress");
  });
});

describe("recipeSummary (AC8, AC9: what you get on the card)", () => {
  it("board with its stage count, documents, channels, agents", () => {
    const r = recipe({
      id: "product-factory",
      gets: {
        folders: ["specs/"],
        documents: ["Runbook", "Thesis"],
        instructions: true,
        definitions: 4,
        boards: [{ name: "Build pipeline", stages: ["a", "b", "c"] }],
        channels: [{ name: "builds", purpose: "x" }],
        agents: [{ kind: "key", handle: "builder", why: "w", channels: [] }],
        distill: true,
      },
    });
    expect(recipeSummary(r)).toEqual(["Build pipeline board, 3 stages", "3 starter documents", "1 channel", "1 agent to hire"]);
  });
  it("PO-1618 EX-14: counts tables, dashboards and apps (a view with an html block is an app)", () => {
    const r = recipe({
      id: "lib:team-tracker",
      source: "library",
      gets: {
        folders: ["work/"],
        documents: [],
        instructions: false,
        definitions: 0,
        boards: [],
        channels: [],
        agents: [],
        distill: false,
        tables: ["Requests"],
        views: [
          { title: "Dashboard", app: true },
          { title: "Overview", app: false },
        ],
        artifacts: ["Requests app"],
      },
    });
    expect(recipeSummary(r)).toEqual(["1 table", "1 dashboard", "1 app"]);
  });
  it("Blank says it adds nothing", () => {
    expect(recipeSummary(recipe({ id: BLANK_RECIPE_ID }))).toEqual(["Nothing added. Start from an empty nest."]);
  });
});

describe("ordering and the create parameter", () => {
  it("Blank goes last; Blank sends no recipe", () => {
    expect(orderedRecipes([recipe({ id: "blank" }), recipe({ id: "a" }), recipe({ id: "b" })]).map((r) => r.id)).toEqual(["a", "b", "blank"]);
    expect(recipeParam("blank")).toBeUndefined();
    expect(recipeParam(null)).toBeUndefined();
    expect(recipeParam("ideation")).toBe("ideation");
  });
});

describe("appliedSummary", () => {
  it("PO-1618: counts tables, dashboards and apps the template created", () => {
    const s = appliedSummary(
      {
        id: "lib:team-tracker",
        status: "applied",
        items: [
          { kind: "table", target: "nodes/work/requests", action: "created" },
          { kind: "artifact", target: "nodes/work/requests-app", action: "created" },
          { kind: "view", target: "nodes/work/dashboard", action: "created" },
        ],
        drafts: 0,
        suggested_agents: [],
      },
      "Team tracker",
    );
    expect(s).toBe("Team tracker is set up: 1 table, 1 dashboard, 1 page.");
  });
  it("PO-1618: says which template items were skipped, and why", () => {
    const s = appliedSummary(
      {
        id: "lib:team-tracker",
        status: "applied",
        items: [
          { kind: "table", target: "nodes/work/requests", action: "skipped", note: "Tables are off on this server." },
          { kind: "view", target: "nodes/work/dashboard", action: "created" },
        ],
        drafts: 0,
        suggested_agents: [],
      },
      "Team tracker",
    );
    expect(s).toBe("Team tracker is set up: 1 dashboard. 1 item skipped: Tables are off on this server.");
  });
  it("counts what was made and says when channels were skipped", () => {
    const s = appliedSummary(
      {
        id: "ops",
        status: "applied",
        drafts: 0,
        suggested_agents: [],
        items: [
          { kind: "folder", target: "a/", action: "created" },
          { kind: "context", target: "CONTEXT.md", action: "created" },
          { kind: "node", target: "nodes/x", action: "created" },
          { kind: "board", target: "B", action: "created" },
          { kind: "channel", target: "ops", action: "skipped", note: "off" },
        ],
      },
      "Operations",
    );
    expect(s).toBe("Operations is set up: 2 documents, 1 board. Channels were skipped because team chat is off.");
  });
  it("a failed apply says items may be missing, not that the nest is empty", () => {
    const msg = appliedSummary({ id: "x", status: "failed", items: [], drafts: 0, suggested_agents: [], error: "boom" }, "X");
    expect(msg).toMatch(/could not be applied: boom/);
    expect(msg).toMatch(/some recipe items may be missing/);
  });
  it("nothing to say without a result", () => {
    expect(appliedSummary(null, "X")).toBeNull();
  });
});

describe("HARNESS_CHOICES (AC8, AC9: the three harness options)", () => {
  it("Local, Central lite, Central durable; only Local is available until the deploy bundle ships", () => {
    expect(HARNESS_CHOICES.map((h) => h.id)).toEqual(["local", "central-lite", "central-durable"]);
    expect(HARNESS_CHOICES.filter((h) => h.available).map((h) => h.id)).toEqual(["local"]);
  });
});

describe("recipeGroups (PO-1620)", () => {
  const r = (id: string, source: Recipe["source"]): Recipe => ({ id, name: id, purpose: "", description: null, version: 2, source, gets: { folders: [], documents: [], instructions: false, definitions: 0, boards: [], channels: [], agents: [], distill: false } });
  it("EX-9: groups Built-in, then Your organization, then a disabled Marketplace; Blank is in no group and walks last", () => {
    const list = [r("lib:acme", "library"), r("product-factory", "bundled"), r("blank", "none")];
    const g = recipeGroups(list);
    expect(g.map((x) => [x.label, x.recipes.map((y) => y.id), x.disabled])).toEqual([
      ["Built-in", ["product-factory"], false],
      ["Your organization", ["lib:acme"], false],
      ["Marketplace (coming)", [], true],
    ]);
    expect(pickerOrder(list).map((x) => x.id)).toEqual(["product-factory", "lib:acme", "blank"]);
  });
  it("leaves out an empty organization group", () => {
    expect(recipeGroups([r("ideation", "bundled")]).map((x) => x.key)).toEqual(["built-in", "marketplace"]);
  });
});
