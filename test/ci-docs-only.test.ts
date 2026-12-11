import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { classify, isDocsFile, READ_BY_TESTS } from "../scripts/ci/docs-only.mjs";

/**
 * A pull request that changes only documentation skips the typecheck, unit and
 * e2e jobs, but their checks still report (a job skipped by its `if` counts as
 * passed), so required checks never wait forever. Anything else, or any doubt,
 * runs everything.
 */

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(repoRoot, "scripts/ci/docs-only.mjs");
const workflow = (file: string) =>
  yaml.load(readFileSync(join(repoRoot, ".github/workflows", file), "utf8")) as any;
const FAIL_OPEN = "${{ !cancelled() && needs.changes.outputs.code != 'false' }}";

const DOCS = [
  "README.md",
  "REVIEW.md",
  "CHANGELOG.md",
  "docs/prds/api-convergence.md",
  ".changeset/bright-owls-sing.md",
  ".claude/skills/dev-workflow/SKILL.md",
  ".claude/agents/architect.md",
  ".github/pull_request_template.md",
  "tests/README.md",
  "tests/regression/README.md",
  "deploy/compose/README.md",
  "LICENSE.md",
];

describe("docs-only pull requests", () => {
  it("EX-1 a PR that changes only docs skips the test jobs", () => {
    for (const file of DOCS) expect(isDocsFile(file), file).toBe(true);
    expect(classify(DOCS)).toMatchObject({ code: false, codeFiles: [] });
  });

  it.each([
    ["API.md", "a unit test reads it"],
    ["CONFIGURATION.md", "a unit test reads it"],
    ["seeds/product-factory/standards/definition-of-done.md", "seeds ship in the image"],
    ["src/templates/welcome.md", "code folder"],
    ["ui/src/pages/app/guide/topic.md", "code folder"],
    ["test/fixtures/templates/team-tracker/seed.md", "test fixture"],
    [".github/workflows/e2e-pr-build.yml", "the CI itself"],
    ["package.json", "dependencies"],
    ["scripts/ci/docs-only.mjs", "this detector"],
    ["tests/features/journeys/golden_path.spec.js", "an e2e spec"],
    ["tests/regression/registry.json", "read by a unit test"],
  ])("EX-2 %s still runs the tests (%s)", (file) => {
    expect(isDocsFile(file)).toBe(false);
    expect(classify([file])).toMatchObject({ code: true, codeFiles: [file] });
  });

  it("EX-3 one code file among docs runs the tests, and the reason names it", () => {
    const result = classify([...DOCS, "src/app.ts"]);
    expect(result.code).toBe(true);
    expect(result.codeFiles).toEqual(["src/app.ts"]);
    expect(result.reason).toContain("src/app.ts");
  });

  it("EX-4 when no changed files are known, everything runs", () => {
    expect(classify([]).code).toBe(true);
    expect(classify(null).code).toBe(true);
  });

  it("EX-5 every root doc a unit test reads counts as code", () => {
    // Literal reads of a file at the repo root: join(__dirname, "..", "API.md"),
    // join(ROOT, "API.md"), join(process.cwd(), "API.md"). Paths in a temp folder do not count.
    const ROOT_ARG = String.raw`(?:__dirname\s*,\s*["'\x60]\.\.["'\x60]|ROOT|repoRoot|process\.cwd\(\))`;
    const READ = new RegExp(String.raw`(?:join|resolve)\(\s*${ROOT_ARG}\s*,\s*["'\x60]([A-Za-z0-9_.-]+\.md)["'\x60]\s*\)`, "g");
    const files = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const full = join(dir, name);
        if (name === "node_modules") return [];
        if (statSync(full).isDirectory()) return files(full);
        return /\.(test\.)?(ts|tsx|mjs|js)$/.test(name) ? [full] : [];
      });
    const read = new Set<string>();
    for (const file of [...files(join(repoRoot, "test")), ...files(join(repoRoot, "ui/src"))]) {
      for (const m of readFileSync(file, "utf8").matchAll(READ)) {
        if (existsSync(join(repoRoot, m[1]))) read.add(m[1]);
      }
    }
    expect([...read].sort()).toEqual(expect.arrayContaining(["API.md", "CONFIGURATION.md"]));
    for (const doc of read) expect(READ_BY_TESTS, `${doc} is read by a test`).toContain(doc);
  });
});

describe("the detector on a pull request's merge commit", () => {
  /** A repo whose HEAD merges a branch that changed `files` into main, like the PR checkout. */
  function prCheckout(files: string[]) {
    const dir = mkdtempSync(join(tmpdir(), "ci-docs-only-"));
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" } });
    git("init", "-q", "-b", "main");
    writeFileSync(join(dir, "README.md"), "base\n");
    git("add", ".");
    git("commit", "-q", "-m", "base");
    git("checkout", "-q", "-b", "feature");
    for (const f of files) {
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      writeFileSync(join(dir, f), "changed\n");
    }
    git("add", ".");
    git("commit", "-q", "-m", "change");
    git("checkout", "-q", "main");
    writeFileSync(join(dir, "CHANGELOG.md"), "main moved on\n");
    git("add", ".");
    git("commit", "-q", "-m", "main moves");
    git("merge", "-q", "--no-ff", "-m", "merge", "feature");
    return { dir, git };
  }
  const run = (dir: string, event = "pull_request") =>
    execFileSync(process.execPath, [SCRIPT], {
      cwd: dir,
      encoding: "utf8",
      env: { ...process.env, GITHUB_EVENT_NAME: event, GITHUB_STEP_SUMMARY: "" },
    });

  it("EX-1 says code=false for a docs-only PR, ignoring what main changed meanwhile", () => {
    const { dir } = prCheckout(["docs/guide.md", "README.md"]);
    try {
      expect(run(dir).trim()).toBe("code=false");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("EX-2 says code=true when the PR changes code", () => {
    const { dir } = prCheckout(["docs/guide.md", "src/app.ts"]);
    try {
      expect(run(dir).trim()).toBe("code=true");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("EX-4 says code=true outside a pull request, and when HEAD is not a merge commit", () => {
    const { dir, git } = prCheckout(["docs/guide.md"]);
    try {
      expect(run(dir, "push").trim()).toBe("code=true");
      git("checkout", "-q", "feature");
      expect(run(dir).trim()).toBe("code=true");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("EX-4 says code=true, and exits 0, where git cannot answer", () => {
    const dir = mkdtempSync(join(tmpdir(), "ci-docs-only-nogit-"));
    try {
      expect(run(dir).trim()).toBe("code=true");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("workflow wiring", () => {
  const wiring = [
    { file: "engine-convergence.yml", gated: ["convergence", "unit", "unit-postgres"] },
    { file: "e2e-pr-build.yml", gated: ["e2e-pr-build"] },
  ];

  it.each(wiring)("$file decides docs-only in a `changes` job", ({ file }) => {
    const changes = workflow(file).jobs.changes;
    expect(changes.outputs.code).toBe("${{ steps.scope.outputs.code }}");
    const checkout = changes.steps.find((s: any) => String(s.uses).startsWith("actions/checkout@"));
    expect(checkout.with["fetch-depth"]).toBe(2); // the merge commit and its base parent
    const scope = changes.steps.find((s: any) => s.id === "scope");
    expect(scope.run).toContain('node scripts/ci/docs-only.mjs >> "$GITHUB_OUTPUT"');
  });

  it.each(wiring)("$file skips its test jobs only on an explicit docs-only answer", ({ file, gated }) => {
    const jobs = workflow(file).jobs;
    for (const name of gated) {
      expect([jobs[name].needs].flat(), name).toContain("changes");
      // Fail open: a failed or missing answer runs the tests.
      expect(jobs[name].if, name).toBe(FAIL_OPEN);
    }
  });

  it("the unit summary passes a docs-only PR only when both unit jobs were skipped for it", () => {
    const all = workflow("engine-convergence.yml").jobs["unit-all"];
    expect(all.needs).toEqual(["changes", "unit", "unit-postgres"]);
    expect(all.if).toBe("always()");
    const run = all.steps.find((s: any) => s.name === "Check every unit test job passed").run;
    expect(run).toContain("needs.changes.outputs.code");
    expect(run).toContain('"skipped"');
  });
});
