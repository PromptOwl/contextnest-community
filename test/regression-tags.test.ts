import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ROOT,
  activeTests,
  addTagToTests,
  desiredDescribeTags,
  globToRegExp,
  inferAreas,
  journeysFor,
  loadRegistry,
  rewriteDescribeTags,
  specFiles,
  suiteNames,
  titleTags,
  topLevelDescribes,
  FEATURES_DIR,
} from "../scripts/regression/lib.mjs";
import { analyze, checkRegistry, normalizeTicket } from "../scripts/regression/tag.mjs";
import { plan, prBuildEnv } from "../scripts/regression/run-local.mjs";

/**
 * The regression tags (tests/regression/README.md) stay true:
 * one vocabulary, every e2e suite tagged with its product area, the written
 * tags up to date, and the local run built from the PR build's own settings.
 */

const registry = loadRegistry();

// The Engineering Ops nest's product areas (community-epics-index) and
// journeys (product-definition/journeys). A tag outside these lists is a
// second name for something the nest already names.
const NEST_AREAS = [
  "review-and-approval",
  "nest-home-and-information-architecture",
  "sharing-visibility-and-access",
  "public-links-and-reader",
  "keys-connect-and-headless",
  "agent-team-stream-and-chat",
  "stream-and-pins",
  "control-room-and-surfaces",
  "hootie-nest-agent",
  "boards-and-tasks",
  "agents-hire-metacognition-and-plugins",
  "retrieval-visibility",
  "first-run-and-self-host",
  "content-documents-tables-and-views",
  "quality-rails-e2e-and-ci",
];
const NEST_JOURNEYS = ["nest-owner", "invited-member", "reviewer", "agent", "server-admin"];

describe("regression tag registry", () => {
  it("uses the nest's product areas and journeys, and no other names", () => {
    expect(Object.keys(registry.areas).sort()).toEqual(NEST_AREAS.map((a) => `@area-${a}`).sort());
    expect(Object.keys(registry.journeys).sort()).toEqual(NEST_JOURNEYS.map((j) => `@journey-${j}`).sort());
    expect(Object.keys(registry.tiers).sort()).toEqual(["@always", "@regression", "@smoke"]);
  });

  it("has no stale rule: every glob matches a file in the repo", () => {
    expect(checkRegistry(registry)).toEqual([]);
  });
});

describe("e2e suites in this repo", () => {
  it("are tagged, and the written tags are up to date (npm run regression:tag)", () => {
    const { problems } = analyze({ write: false });
    expect(problems).toEqual([]);
  });

  it("every suite carries @regression and a product area on each top-level describe", () => {
    for (const suite of suiteNames().filter((s) => s !== "global-cleanup")) {
      for (const file of specFiles(join(FEATURES_DIR, suite))) {
        for (const d of topLevelDescribes(readFileSync(file, "utf8"))) {
          expect(d.tags, `${suite}: ${d.title}`).toContain("@regression");
          expect(d.tags.some((t: string) => t.startsWith("@area-")), `${suite}: ${d.title}`).toBe(true);
        }
      }
    }
  });

  it("the always-run teardown is @always, so a filtered run keeps it", () => {
    const source = readFileSync(join(FEATURES_DIR, "global-cleanup", "global_cleanup.spec.js"), "utf8");
    expect(topLevelDescribes(source)[0].tags).toEqual(["@always"]);
  });

  it("keeps @smoke small: it runs on every local change", () => {
    const smoke = suiteNames().flatMap((suite) =>
      specFiles(join(FEATURES_DIR, suite)).flatMap((file) =>
        activeTests(readFileSync(file, "utf8")).filter((t: { title: string }) => titleTags(t.title).includes("@smoke")),
      ),
    );
    expect(smoke.length).toBeGreaterThan(0);
    expect(smoke.length, "more than 15 @smoke tests: move some to @regression only").toBeLessThanOrEqual(15);
  });
});

describe("tagging rules", () => {
  it("globs: ** crosses folders, * stays in one", () => {
    expect(globToRegExp("src/mcp/**").test("src/mcp/tools/a.ts")).toBe(true);
    expect(globToRegExp("test/board*.test.ts").test("test/boards.test.ts")).toBe(true);
    expect(globToRegExp("test/board*.test.ts").test("test/x/board.test.ts")).toBe(false);
    expect(globToRegExp("ui/src/components/board/**/*.test.ts*").test("ui/src/components/board/TaskForm.test.tsx")).toBe(true);
  });

  it("journeys come from the test-id prefixes on the journey pages", () => {
    expect(journeysFor(["CN-STEW"], registry)).toEqual(["@journey-nest-owner"]);
    expect(journeysFor(["CN-ACCESS"], registry)).toEqual(["@journey-invited-member", "@journey-reviewer"]);
    // CN-ST (stream) is not CN-STEW (stewards): prefixes match whole.
    expect(journeysFor(["CN-ST"], registry)).toEqual(["@journey-invited-member"]);
    expect(journeysFor(["CN-NOPE"], registry)).toEqual([]);
  });

  it("a describe gets @regression, areas, journeys, and keeps tags the tagger does not own", () => {
    expect(
      desiredDescribeTags({
        infra: false,
        suiteTags: ["@area-review-and-approval"],
        prefixes: ["CN-WORK"],
        existing: ["@journey-agent", "@slow", "@regression"],
        registry,
      }),
    ).toEqual(["@regression", "@area-review-and-approval", "@journey-reviewer", "@slow"]);
  });

  it("rewriting describe tags is idempotent and keeps other details", () => {
    const source = [
      "test.describe('A, with comma', () => {",
      "  test('CN-X-001 one', async () => {});",
      "});",
      "test.describe('B', { annotation: { type: 'x' } }, () => {});",
    ].join("\n");
    const tags = () => ["@regression", "@area-boards-and-tasks"];
    const once = rewriteDescribeTags(source, tags);
    expect(once.source).toContain("test.describe('A, with comma', { tag: ['@regression', '@area-boards-and-tasks'] }, () => {");
    expect(once.source).toContain("test.describe('B', { tag: ['@regression', '@area-boards-and-tasks'], annotation: { type: 'x' } }, () => {});");
    expect(rewriteDescribeTags(once.source, tags).changed).toBe(false);
    expect(rewriteDescribeTags("test('CN-X-001 x', async () => {});", tags).problems).toHaveLength(1);
  });

  it("a ticket tag goes on the named tests only, merged with their own tags", () => {
    const source = [
      "  test('CN-X-001 new', async ({ page }) => {});",
      "  test('CN-X-002 also new', { tag: '@smoke' }, async () => {});",
      "  test('CN-X-003 old', async () => {});",
      "  test(",
      "    'CN-X-004 spans lines', async () => {});",
    ].join("\n");
    const { source: out, missed } = addTagToTests(source, ["CN-X-001 new", "CN-X-002 also new", "CN-X-004 spans lines"], "@po-42");
    expect(out).toContain("test('CN-X-001 new', { tag: ['@po-42'] }, async ({ page }) => {});");
    expect(out).toContain("test('CN-X-002 also new', { tag: ['@smoke', '@po-42'] }, async () => {});");
    expect(out).toContain("test('CN-X-003 old', async () => {});");
    expect(missed).toEqual(["CN-X-004 spans lines"]);
    expect(normalizeTicket("PO-1234")).toBe("@po-1234");
    expect(normalizeTicket("#ticket:po-77")).toBe("@po-77");
    expect(() => normalizeTicket("CU-abc")).toThrow(/PO-1234/);
  });

  it("commented-out tests are not tests, and only `@word` after a space is a title tag", () => {
    const tests = activeTests("test('CN-A-001 a @smoke', async () => {});\n// test('CN-A-002 b', async () => {});");
    expect(tests.map((t: { id: string }) => t.id)).toEqual(["CN-A-001"]);
    expect(titleTags("CN-A-001 mails qa@example.com @smoke")).toEqual(["@smoke"]);
  });
});

describe("local run selection", () => {
  it("a change maps to its product areas; a wide path escalates to the full run", () => {
    expect(inferAreas(["src/nests/board-service.ts"], registry).areas).toEqual(["@area-boards-and-tasks"]);
    expect(inferAreas(["package-lock.json"], registry).wide).toEqual(["package-lock.json"]);
    expect(inferAreas(["README.md"], registry).unmatched).toEqual(["README.md"]);
  });

  it("affected: smoke plus the touched areas, their unit tests, and @always", () => {
    const p = plan({ changed: ["src/nests/board-service.ts"] });
    expect(p.tier).toBe("affected");
    expect(p.grep).toEqual(["@smoke", "@area-boards-and-tasks"]);
    expect(p.grepPattern).toBe("(?:@smoke)|(?:@area-boards-and-tasks)|(?:@always)");
    expect(p.unit.mode === "files" && p.unit.files).toContain("test/board-tasks.test.ts");
  });

  it("a CI or tooling change runs the quality-rails unit tests, but adds no e2e selector", () => {
    const p = plan({ changed: ["scripts/ci/docs-only.mjs"] });
    expect(p.tier).toBe("affected");
    expect(p.areas).toEqual(["@area-quality-rails-e2e-and-ci"]);
    expect(p.unit.mode === "files" && p.unit.files).toEqual(
      expect.arrayContaining(["test/ci-docs-only.test.ts", "test/regression-tags.test.ts", "test/fetch-review-tasks.test.ts"]),
    );
    // No e2e suite carries the quality-rails tag, so it would select nothing.
    expect(p.grep).toEqual(["@smoke"]);
  });

  it("an engine bump (lockfile) runs everything", () => {
    const p = plan({ changed: ["package-lock.json"] });
    expect(p.tier).toBe("full");
    expect(p.grep).toBeNull();
    expect(p.unit).toEqual({ mode: "all" });
  });

  it("an edited e2e helper selects the suites that import it", () => {
    expect(plan({ changed: ["tests/src/page_factory/app/review_queue_page.js"] }).areas).toContain("@area-review-and-approval");
  });

  it("smoke stays smoke, plus what was asked for by name", () => {
    const p = plan({ changed: ["src/nests/board-service.ts"], tier: "smoke", journeys: ["reviewer"], ticket: "PO-9" });
    expect(p.grep).toEqual(["@smoke", "@journey-reviewer", "@po-9"]);
  });

  it("refuses names that are not in the registry", () => {
    expect(() => plan({ changed: [], areas: ["boards"] })).toThrow(/unknown area @area-boards/);
    expect(() => plan({ changed: [], tier: "everything" })).toThrow(/--tier/);
  });

  describe("PO-1812", () => {
    it("a change to the review's task parser runs the checklist and fetch tests", () => {
      // Given a change to scripts/fetch-review-tasks.mjs; When plan() runs.
      const p = plan({ changed: ["scripts/fetch-review-tasks.mjs"] });
      // Then it selects the quality-rails area and both unit test files.
      expect(p.areas).toContain("@area-quality-rails-e2e-and-ci");
      expect(p.unit.mode === "files" && p.unit.files).toEqual(
        expect.arrayContaining(["test/fetch-review-tasks.test.ts", "test/ci-pr-checklist.test.ts"]),
      );
    });
  });

  it("uses the e2e (PR build) workflow's accounts and CN_EXPECT_* switches", () => {
    const workflow = readFileSync(join(ROOT, ".github/workflows/e2e-pr-build.yml"), "utf8");
    const env = prBuildEnv();
    const expects = [...workflow.matchAll(/^\s+(CN_EXPECT_[A-Z_]+):/gm)].map((m) => m[1]);
    expect(expects.length).toBeGreaterThan(0);
    for (const key of expects) expect(env[key], key).toBe("1");
    expect(env.TEST_ACCOUNT1_USER).toMatch(/@example\.com$/);
    expect(env.TEST_ACCOUNT2_USER).toMatch(/@example\.com$/);
  });
});
