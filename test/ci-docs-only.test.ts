import { describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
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

/**
 * The variables that tell git which repo, work tree, index and object store to use. Git exports
 * some of them to hooks and to `git rebase --exec` (GIT_DIR in a linked worktree, GIT_INDEX_FILE
 * in a pre-commit hook), so a test run from there would otherwise point git at the developer's repo.
 */
const GIT_LOCATION_VARS = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_COMMON_DIR",
  "GIT_PREFIX",
];

/** process.env without GIT_LOCATION_VARS: git finds the repo from its cwd, and nowhere else. */
function envWithoutGitLocation(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const name of GIT_LOCATION_VARS) delete env[name];
  return env;
}

/**
 * The env for git, and for the detector, in a throwaway repo: no git location variables, no
 * config a parent `git -c` passes down (GIT_CONFIG_PARAMETERS, GIT_CONFIG_COUNT …), and no global
 * or system config (commit.gpgsign, hooks, diff options), plus `extra`.
 */
function isolatedGitEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env = envWithoutGitLocation();
  for (const name of Object.keys(env)) if (/^GIT_CONFIG(?:_|$)/.test(name)) delete env[name];
  return { ...env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", ...extra };
}

const DOCS = [
  "README.md",
  "REVIEW.md",
  "CHANGELOG.md",
  "docs/prds/api-convergence.md",
  ".changeset/bright-owls-sing.md",
  ".claude/skills/dev-workflow/SKILL.md",
  ".claude/agents/architect.md",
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
    [".github/pull_request_template.md", "a unit test reads it"],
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

/** Repo-relative, with forward slashes, or null when the path is outside the repo. */
function repoPath(abs: string): string | null {
  const rel = relative(repoRoot, abs);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return null;
  return rel.split(sep).join("/");
}

/**
 * The repo paths of the `.md` files a source file reads, from quoted literals:
 * `readFileSync("README.md")` (cwd, the repo root), `"../README.md"` (also from
 * the file's folder), `join(repoRoot, ".github/pull_request_template.md")`,
 * `join(__dirname, "..", "API.md")`, `resolve(__dirname, "../README.md")`,
 * `new URL("../README.md", import.meta.url)`, and any path-like literal
 * (`"docs/x.md"`) that names a file in the repo. Paths built from a variable
 * (a temp folder, a data dir) do not count.
 */
function mdReads(source: string, fileDir: string): string[] {
  const LIT = String.raw`["'\x60]([^"'\x60$\n]*\.md)["'\x60]`;
  const ROOT_ANCHOR = String.raw`repoRoot|REPO_ROOT|ROOT|process\.cwd\(\)`;
  const DIR_ANCHOR = String.raw`__dirname|import\.meta\.dirname|(?:path\.)?dirname\(\s*fileURLToPath\(\s*import\.meta\.url\s*\)\s*\)`;
  const JOINED = new RegExp(
    String.raw`\b(?:join|resolve)\(\s*(${ROOT_ANCHOR}|${DIR_ANCHOR})((?:\s*,\s*["'\x60][^"'\x60$\n]*["'\x60])+)\s*,?\s*\)`,
    "g",
  );
  const URL_FORM = new RegExp(String.raw`new URL\(\s*${LIT}\s*,\s*import\.meta\.url\s*\)`, "g");
  const DIRECT = new RegExp(String.raw`\b(?:readFileSync|readFile|existsSync|statSync|lstatSync|accessSync|createReadStream|openSync)\(\s*${LIT}`, "g");
  const PATHLIKE = new RegExp(String.raw`["'\x60]((?:\.{1,2}/)?[A-Za-z0-9_.-]+(?:/[A-Za-z0-9_.@-]+)+\.md)["'\x60]`, "g");

  const found: string[] = [];
  const keep = (abs: string) => {
    const rel = repoPath(abs);
    if (rel && existsSync(abs) && statSync(abs).isFile()) found.push(rel);
  };
  const fromRootOrHere = (lit: string) => {
    if (isAbsolute(lit)) return;
    keep(resolve(repoRoot, lit));
    if (lit.startsWith("./") || lit.startsWith("../")) keep(resolve(fileDir, lit));
  };
  for (const m of source.matchAll(JOINED)) {
    const segments = [...m[2].matchAll(/["'\x60]([^"'\x60$\n]*)["'\x60]/g)].map((s) => s[1]);
    if (!segments[segments.length - 1].endsWith(".md")) continue;
    const base = new RegExp(`^(?:${ROOT_ANCHOR})$`).test(m[1]) ? repoRoot : fileDir;
    keep(resolve(base, ...segments));
  }
  for (const m of source.matchAll(URL_FORM)) keep(resolve(fileDir, m[1]));
  for (const m of source.matchAll(DIRECT)) fromRootOrHere(m[1]);
  for (const m of source.matchAll(PATHLIKE)) fromRootOrHere(m[1]);
  return [...new Set(found)];
}

describe("PO-1812 docs-only pull requests, QA round 1", () => {
  it.each([
    "docs/examples/sample.test.ts",
    ".claude/skills/dev-workflow/scripts/ticket.test.mjs",
    ".changeset/helper.test.js",
    ".changeset/config.json",
    ".changeset/changelog.cjs",
  ])("EX-6 %s is code: under docs/, .changeset/ and .claude/ only .md files are docs", (file) => {
    // Given one changed file; When the detector classifies it; Then it is code.
    expect(isDocsFile(file), `${file} is not documentation`).toBe(false);
    expect(classify([file])).toMatchObject({ code: true, codeFiles: [file] });
  });

  it("EX-6 docs/guide.md, .changeset/brave-owl.md and .claude/agents/architect.md stay docs", () => {
    const docs = ["docs/guide.md", ".changeset/brave-owl.md", ".claude/agents/architect.md"];
    for (const file of docs) expect(isDocsFile(file), file).toBe(true);
    expect(classify(docs)).toMatchObject({ code: false, codeFiles: [] });
  });

  it("EX-7 a PR that changes only .github/pull_request_template.md is code: a unit test reads that file", () => {
    const file = ".github/pull_request_template.md";
    expect(isDocsFile(file), `${file} is read by test/ci-pr-checklist.test.ts`).toBe(false);
    expect(classify([file])).toMatchObject({ code: true, codeFiles: [file] });
  });

  it("EX-9 no quoted .md path that test/, ui/src/ or scripts/ reads is a path the detector calls docs", () => {
    // Given the repo as it is.
    const SOURCE = /\.(ts|tsx|mts|cts|mjs|cjs|js|jsx)$/;
    const sources = (dir: string): string[] =>
      readdirSync(dir).flatMap((name) => {
        const full = join(dir, name);
        if (name === "node_modules") return [];
        if (statSync(full).isDirectory()) return sources(full);
        return SOURCE.test(name) ? [full] : [];
      });
    const EXCLUDED = new Set(["scripts/ci/docs-only.mjs", "test/ci-docs-only.test.ts"]);

    // When the guard resolves each read form to a repo path…
    const testDir = join(repoRoot, "test");
    expect(mdReads('readFileSync("README.md")', testDir)).toEqual(["README.md"]);
    expect(mdReads('readFileSync("../README.md")', testDir)).toEqual(["README.md"]);
    expect(mdReads('join(repoRoot, ".github/pull_request_template.md")', testDir)).toEqual([".github/pull_request_template.md"]);
    expect(mdReads('new URL("../README.md", import.meta.url)', testDir)).toEqual(["README.md"]);
    expect(mdReads('resolve(__dirname, "../README.md")', testDir)).toEqual(["README.md"]);
    expect(mdReads('join(tempDir, "README.md")', testDir)).toEqual([]);

    // …and scans test/, ui/src/ and scripts/ (not the detector or this file).
    const readBy = new Map<string, string[]>();
    for (const file of ["test", "ui/src", "scripts"].flatMap((d) => sources(join(repoRoot, d)))) {
      const rel = repoPath(file)!;
      if (EXCLUDED.has(rel)) continue;
      for (const md of mdReads(readFileSync(file, "utf8"), dirname(file))) {
        readBy.set(md, [...(readBy.get(md) ?? []), rel]);
      }
    }
    expect([...readBy.keys()]).toEqual(
      expect.arrayContaining(["API.md", "CONFIGURATION.md", ".github/pull_request_template.md"]),
    );

    // Then none of them is a path the detector calls docs.
    const docsReads = [...readBy].filter(([md]) => isDocsFile(md)).map(([md, by]) => `${md} (read by ${by.join(", ")})`);
    expect(docsReads, "a docs-only PR could change a file these read without running them").toEqual([]);
  });

  it("EX-9 every file in the repo that the detector calls docs ends in .md, so no test file can be skipped", () => {
    const files = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], { cwd: repoRoot, encoding: "utf8", env: envWithoutGitLocation() })
      .split("\0")
      .filter(Boolean);
    expect(files.length).toBeGreaterThan(100);
    const notMarkdown = files.filter((f) => isDocsFile(f) && !f.endsWith(".md"));
    expect(notMarkdown, "docs files that are not .md").toEqual([]);
  });
});

describe("the detector on a pull request's merge commit", () => {
  type Repo = { dir: string; git: (...args: string[]) => string };
  const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
  const AUTHOR = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };

  /**
   * A new empty temp folder for one throwaway repo. A test makes it just before its `try` and
   * builds the repo inside the `try`, so the `finally` deletes the folder even when setup fails.
   */
  const tempDir = (prefix = "ci-docs-only-") => mkdtempSync(join(tmpdir(), prefix));
  /** The repo in `dir`, its git cut off from the developer's repo and git config (isolatedGitEnv). */
  const repoIn = (dir: string): Repo => ({
    dir,
    git: (...args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8", env: isolatedGitEnv(AUTHOR) }),
  });

  /**
   * Builds in `dir` a repo whose HEAD merges a branch that changed `files` into main, like the PR checkout.
   * `base` files exist on main before the branch; the branch `git rm -r`s each of `remove`.
   */
  function prCheckout(dir: string, files: string[], { base = [], remove = [] }: { base?: string[]; remove?: string[] } = {}): Repo {
    const repo = repoIn(dir);
    const { git } = repo;
    git("init", "-q", "-b", "main");
    writeFileSync(join(dir, "README.md"), "base\n");
    for (const f of base) {
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      writeFileSync(join(dir, f), "base\n");
    }
    git("add", ".");
    git("commit", "-q", "-m", "base");
    git("checkout", "-q", "-b", "feature");
    for (const f of files) {
      mkdirSync(dirname(join(dir, f)), { recursive: true });
      writeFileSync(join(dir, f), "changed\n");
    }
    for (const r of remove) git("rm", "-r", "-q", r);
    git("add", ".");
    git("commit", "-q", "-m", "change");
    git("checkout", "-q", "main");
    writeFileSync(join(dir, "CHANGELOG.md"), "main moved on\n");
    git("add", ".");
    git("commit", "-q", "-m", "main moves");
    git("merge", "-q", "--no-ff", "-m", "merge", "feature");
    return repo;
  }
  /** The docs-only check in `dir`, with the same isolated env as the repo's git. */
  const run = (dir: string, event = "pull_request") =>
    execFileSync(process.execPath, [SCRIPT], {
      cwd: dir,
      encoding: "utf8",
      env: isolatedGitEnv({ GITHUB_EVENT_NAME: event, GITHUB_STEP_SUMMARY: "" }),
    });

  /** Writes `text` to the repo-relative `path` and stages it. */
  const write = ({ dir, git }: Repo, path: string, text = "changed\n") => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
    git("add", "--", path);
  };
  /** `ln -s <target> <path>` (replacing whatever is at `path`), staged. */
  const link = ({ dir, git }: Repo, target: string, path: string) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    rmSync(join(dir, path), { recursive: true, force: true });
    symlinkSync(target, join(dir, path));
    git("add", "--", path);
  };
  /**
   * Stages a submodule entry (a gitlink, mode 160000) at `path` that points at a new commit,
   * and leaves the empty folder a checkout without submodules has there.
   */
  const gitlink = ({ dir, git }: Repo, path: string, label: string) => {
    const commit = git("commit-tree", EMPTY_TREE, "-m", label).trim();
    git("update-index", "--add", "--cacheinfo", `160000,${commit},${path}`);
    mkdirSync(join(dir, path), { recursive: true });
  };
  /** Stages the removal of the submodule entry at `path` and its empty folder. .gitmodules stays as it is. */
  const dropGitlink = ({ dir, git }: Repo, path: string) => {
    git("update-index", "--force-remove", path);
    rmSync(join(dir, path), { recursive: true, force: true });
  };

  /**
   * Like prCheckout, but `onBase` and `onBranch` stage their own changes, so a test can commit
   * a symlink or a gitlink exactly. HEAD merges the branch into a main that moved on meanwhile.
   */
  function prMerge(dir: string, onBase: (repo: Repo) => void, onBranch: (repo: Repo) => void): Repo {
    const repo = repoIn(dir);
    const { git } = repo;
    git("init", "-q", "-b", "main");
    write(repo, "README.md", "base\n");
    onBase(repo);
    git("commit", "-q", "-m", "base");
    git("checkout", "-q", "-b", "feature");
    onBranch(repo);
    git("commit", "-q", "-m", "change");
    git("checkout", "-q", "main");
    write(repo, "CHANGELOG.md", "main moved on\n");
    git("commit", "-q", "-m", "main moves");
    git("merge", "-q", "--no-ff", "-m", "merge", "feature");
    return repo;
  }

  /**
   * What the merge commit changes, read back from git: the new mode, the status and the path of each
   * entry. With `--ignore-submodules=none`, so an `ignore` setting in .gitmodules cannot hide a submodule entry here.
   */
  const changesInMerge = ({ git }: Repo) => {
    const fields = git("diff", "--raw", "-z", "--no-renames", "--no-abbrev", "--ignore-submodules=none", "HEAD^1", "HEAD").split("\0");
    const entries: { mode: string; status: string; path: string }[] = [];
    for (let i = 0; i + 1 < fields.length; i += 2) {
      const [, mode, , , status] = fields[i].split(" ");
      entries.push({ mode, status, path: fields[i + 1] });
    }
    return entries;
  };
  /** The mode of `path` in the tree of `rev` (120000 for a symlink), or "" when it is not there. */
  const modeAt = ({ git }: Repo, rev: string, path: string) => git("ls-tree", rev, "--", path).split(" ")[0];

  it("EX-1 says code=false for a docs-only PR, ignoring what main changed meanwhile", () => {
    const dir = tempDir();
    try {
      prCheckout(dir, ["docs/guide.md", "README.md"]);
      expect(run(dir).trim()).toBe("code=false");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("EX-2 says code=true when the PR changes code", () => {
    const dir = tempDir();
    try {
      prCheckout(dir, ["docs/guide.md", "src/app.ts"]);
      expect(run(dir).trim()).toBe("code=true");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("EX-4 says code=true outside a pull request, and when HEAD is not a merge commit", () => {
    const dir = tempDir();
    try {
      const { git } = prCheckout(dir, ["docs/guide.md"]);
      expect(run(dir, "push").trim()).toBe("code=true");
      git("checkout", "-q", "feature");
      expect(run(dir).trim()).toBe("code=true");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("EX-4 says code=true, and exits 0, where git cannot answer", () => {
    const dir = tempDir("ci-docs-only-nogit-");
    try {
      expect(run(dir).trim()).toBe("code=true");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  describe("PO-1812 QA round 1", () => {
    it.each([
      ["git rm -r .claude", { base: [".claude/agents/architect.md", ".claude/skills/dev-workflow/SKILL.md"], remove: [".claude"] }],
      ["deleting docs/x.md", { base: ["docs/x.md"], remove: ["docs/x.md"] }],
    ])("EX-8 a merge commit that deletes docs (%s) says code=true: a deletion can break a registry glob or a reader", (_case, change) => {
      // Given a PR merge commit whose only change deletes documentation.
      const dir = tempDir();
      try {
        const { git } = prCheckout(dir, [], change);
        const changes = git("diff", "--name-status", "HEAD^1", "HEAD").trim().split("\n");
        expect(changes.length).toBeGreaterThan(0);
        for (const line of changes) expect(line, "the PR only deletes").toMatch(/^D\t/);
        // When the detector runs on it; Then the tests run.
        expect(run(dir).trim()).toBe("code=true");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("EX-10 a PR that changes only docs/café.md says code=false: the non-ASCII path is read unquoted", () => {
      const dir = tempDir();
      try {
        const { git } = prCheckout(dir, ["docs/café.md"]);
        // Git's default (and the CI runner's): non-ASCII paths are quoted in plain output.
        git("config", "core.quotePath", "true");
        expect(git("diff", "--name-only", "HEAD^1", "HEAD").trim()).toBe('"docs/caf\\303\\251.md"');
        expect(run(dir).trim()).toBe("code=false");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("PO-1815 QA round 2: a symlink or a submodule entry is never a document", () => {
    const SYMLINKS = [
      {
        change: "adds docs/loop.md as a symlink to the test folder",
        entry: { mode: "120000", status: "A", path: "docs/loop.md" },
        onBase: (r: Repo) => write(r, "test/example.test.ts", "it('runs', () => {});\n"),
        onBranch: (r: Repo) => link(r, "../test", "docs/loop.md"),
      },
      {
        change: "adds docs/setup.md as a symlink to a file (package.json)",
        entry: { mode: "120000", status: "A", path: "docs/setup.md" },
        onBase: (r: Repo) => write(r, "package.json", "{}\n"),
        onBranch: (r: Repo) => link(r, "../package.json", "docs/setup.md"),
      },
      {
        change: "adds docs/alias.md as a symlink to another Markdown file",
        entry: { mode: "120000", status: "A", path: "docs/alias.md" },
        onBase: (r: Repo) => write(r, "docs/guide.md", "base\n"),
        onBranch: (r: Repo) => link(r, "guide.md", "docs/alias.md"),
      },
      {
        change: "turns docs/guide.md into a symlink to the test folder",
        entry: { mode: "120000", status: "T", path: "docs/guide.md" },
        onBase: (r: Repo) => {
          write(r, "docs/guide.md", "base\n");
          write(r, "test/example.test.ts", "it('runs', () => {});\n");
        },
        onBranch: (r: Repo) => link(r, "../test", "docs/guide.md"),
      },
      {
        change: "points the existing symlink docs/loop.md at the test folder",
        entry: { mode: "120000", status: "M", path: "docs/loop.md" },
        onBase: (r: Repo) => {
          write(r, "docs/guide.md", "base\n");
          write(r, "test/example.test.ts", "it('runs', () => {});\n");
          link(r, "guide.md", "docs/loop.md");
        },
        onBranch: (r: Repo) => link(r, "../test", "docs/loop.md"),
      },
    ];

    it.each(SYMLINKS.map((c) => [c.change, c] as const))("EX-13 a PR that only %s is code, not docs-only", (_change, { entry, onBase, onBranch }) => {
      // Given a PR merge commit whose only change is a symlink at a .md path.
      const dir = tempDir("ci-docs-only-links-");
      try {
        const repo = prMerge(dir, onBase, onBranch);
        expect(changesInMerge(repo), "the PR's only change").toEqual([entry]);
        // When the docs-only check classifies it from the merge commit;
        // Then it is code, so every test job runs.
        expect(run(repo.dir).trim(), `${entry.path} is a symlink, not a document`).toBe("code=true");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    const SUBMODULES = [
      {
        change: "adds a submodule entry at docs/vendor.md",
        entry: { mode: "160000", status: "A", path: "docs/vendor.md" },
        onBase: (_r: Repo) => {},
        onBranch: (r: Repo) => gitlink(r, "docs/vendor.md", "vendor v1"),
      },
      {
        change: "moves the submodule entry handbook.md to another commit",
        entry: { mode: "160000", status: "M", path: "handbook.md" },
        onBase: (r: Repo) => gitlink(r, "handbook.md", "handbook v1"),
        onBranch: (r: Repo) => gitlink(r, "handbook.md", "handbook v2"),
      },
    ];

    it.each(SUBMODULES.map((c) => [c.change, c] as const))("EX-13b a PR that only %s is code, not docs-only", (_change, { entry, onBase, onBranch }) => {
      // Given a PR merge commit whose only change is a submodule entry at a .md path.
      const dir = tempDir("ci-docs-only-links-");
      try {
        const repo = prMerge(dir, onBase, onBranch);
        expect(changesInMerge(repo), "the PR's only change").toEqual([entry]);
        // When the docs-only check classifies it;
        // Then it is code, so every test job runs.
        expect(run(repo.dir).trim(), `${entry.path} is a submodule entry, not a document`).toBe("code=true");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    it("EX-13c a PR that changes only ordinary Markdown files in the docs folders stays docs-only", () => {
      // Given a PR merge commit that adds and edits regular Markdown files only. One of them
      // holds the text "../test": a regular file whose text looks like a link target is still a document.
      const dir = tempDir("ci-docs-only-links-");
      try {
        const repo = prMerge(
          dir,
          (r) => {
            write(r, "docs/guide.md", "base\n");
            write(r, "tests/README.md", "base\n");
            write(r, "test/example.test.ts", "it('runs', () => {});\n");
          },
          (r) => {
            write(r, "README.md");
            write(r, "docs/guide.md");
            write(r, "docs/how-to/setup.md");
            write(r, "docs/pointer.md", "../test");
            write(r, ".changeset/brave-owl.md");
            write(r, ".claude/agents/architect.md");
            write(r, "tests/README.md");
            write(r, "deploy/compose/README.md");
          },
        );
        const changes = changesInMerge(repo);
        expect(changes.map((c) => c.path).sort()).toEqual([
          ".changeset/brave-owl.md",
          ".claude/agents/architect.md",
          "README.md",
          "deploy/compose/README.md",
          "docs/guide.md",
          "docs/how-to/setup.md",
          "docs/pointer.md",
          "tests/README.md",
        ]);
        for (const c of changes) expect(c.mode, `${c.path} is a regular file`).toBe("100644");
        // When the check classifies it; Then it stays docs-only.
        expect(run(repo.dir).trim()).toBe("code=false");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("PO-1815 QA round 3: a symlink or submodule change stays code beside a doc edit, and under .gitmodules ignore = all", () => {
    const README_EDIT = { mode: "100644", status: "M", path: "README.md" };
    /** Stages a .gitmodules that declares one submodule, at `path`, with `ignore = all`. */
    const ignoreAll = (r: Repo, path: string) =>
      write(r, ".gitmodules", `[submodule "vendored"]\n\tpath = ${path}\n\turl = ./vendored\n\tignore = all\n`);

    // Every PR here also edits README.md. Without it, a PR whose one change git leaves out has an
    // empty change list, and an empty list is already code (fail-open), so the test could not see
    // the submodule entry go missing.
    const IGNORED = [
      {
        id: "EX-14",
        change: "moves the submodule entry handbook.md to another commit",
        entry: { mode: "160000", status: "M", path: "handbook.md" },
        onBase: (r: Repo) => {
          ignoreAll(r, "handbook.md");
          gitlink(r, "handbook.md", "handbook v1");
        },
        onBranch: (r: Repo) => gitlink(r, "handbook.md", "handbook v2"),
      },
      {
        id: "EX-14b",
        change: "deletes the submodule entry handbook.md",
        entry: { mode: "000000", status: "D", path: "handbook.md" },
        onBase: (r: Repo) => {
          ignoreAll(r, "handbook.md");
          gitlink(r, "handbook.md", "handbook v1");
        },
        onBranch: (r: Repo) => dropGitlink(r, "handbook.md"),
      },
      {
        id: "EX-14c",
        change: "adds a submodule entry at docs/vendor.md",
        entry: { mode: "160000", status: "A", path: "docs/vendor.md" },
        onBase: (r: Repo) => ignoreAll(r, "docs/vendor.md"),
        onBranch: (r: Repo) => gitlink(r, "docs/vendor.md", "vendor v1"),
      },
    ];

    it.each(IGNORED.map((c) => [c.id, c.change, c] as const))(
      "%s a PR that %s, which the base's .gitmodules marks ignore = all, and also edits README.md is code",
      (_id, _change, { entry, onBase, onBranch }) => {
        // Given a base whose .gitmodules declares the submodule at entry.path with `ignore = all`,
        // and a PR that changes that submodule entry and edits README.md.
        const dir = tempDir("ci-docs-only-links-");
        try {
          const repo = prMerge(dir, onBase, (r) => {
            onBranch(r);
            write(r, "README.md", "edited\n");
          });
          expect(changesInMerge(repo), "what the PR changes").toEqual([README_EDIT, entry]);
          expect(repo.git("diff", "--name-only", "HEAD^1", "HEAD").trim(), "a plain git diff leaves the ignored submodule entry out").toBe("README.md");
          expect(repo.git("show", "HEAD:.gitmodules"), "the merge commit keeps the .gitmodules entry").toContain(`path = ${entry.path}`);
          // When the docs-only check classifies the PR merge commit;
          // Then it is code, so every test job runs.
          expect(run(repo.dir).trim(), `${entry.path} is a submodule entry, whatever .gitmodules says about it`).toBe("code=true");
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      },
    );

    it("EX-13d a PR that turns the symlink docs/loop.md back into a regular Markdown file is code", () => {
      // Given a base where docs/loop.md is a symlink to the test folder, and a PR that replaces
      // that symlink with a regular Markdown file of the same name.
      const dir = tempDir("ci-docs-only-links-");
      try {
        const repo = prMerge(
          dir,
          (r) => {
            write(r, "test/example.test.ts", "it('runs', () => {});\n");
            link(r, "../test", "docs/loop.md");
          },
          (r) => {
            rmSync(join(r.dir, "docs/loop.md"), { force: true });
            write(r, "docs/loop.md", "# The loop\n");
          },
        );
        expect(modeAt(repo, "HEAD^1", "docs/loop.md"), "docs/loop.md in the base").toBe("120000");
        expect(changesInMerge(repo), "the PR's only change").toEqual([{ mode: "100644", status: "T", path: "docs/loop.md" }]);
        // When the docs-only check classifies it;
        // Then it is code: the PR removes a symlink, whatever the file is now.
        expect(run(repo.dir).trim(), "docs/loop.md was a symlink before the PR").toBe("code=true");
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    });

    // EX-13b's cases (and a deletion) with a README.md edit beside them: the change list is never
    // empty, so a detector that dropped submodule entries from its diff would say docs-only here.
    const GITLINKS = [
      {
        change: "adds a submodule entry at docs/vendor.md",
        entry: { mode: "160000", status: "A", path: "docs/vendor.md" },
        onBase: (_r: Repo) => {},
        onBranch: (r: Repo) => gitlink(r, "docs/vendor.md", "vendor v1"),
      },
      {
        change: "moves the submodule entry handbook.md to another commit",
        entry: { mode: "160000", status: "M", path: "handbook.md" },
        onBase: (r: Repo) => gitlink(r, "handbook.md", "handbook v1"),
        onBranch: (r: Repo) => gitlink(r, "handbook.md", "handbook v2"),
      },
      {
        change: "deletes the submodule entry handbook.md",
        entry: { mode: "000000", status: "D", path: "handbook.md" },
        onBase: (r: Repo) => gitlink(r, "handbook.md", "handbook v1"),
        onBranch: (r: Repo) => dropGitlink(r, "handbook.md"),
      },
    ];

    it.each(GITLINKS.map((c) => [c.change, c] as const))(
      "EX-13e a PR that %s and also edits README.md is code",
      (_change, { entry, onBase, onBranch }) => {
        // Given a repo with no .gitmodules, and a PR that changes one submodule entry and edits README.md.
        const dir = tempDir("ci-docs-only-links-");
        try {
          const repo = prMerge(dir, onBase, (r) => {
            onBranch(r);
            write(r, "README.md", "edited\n");
          });
          expect(modeAt(repo, "HEAD", ".gitmodules"), "no .gitmodules").toBe("");
          expect(changesInMerge(repo), "what the PR changes").toEqual([README_EDIT, entry]);
          // When the docs-only check classifies it;
          // Then it is code, so every test job runs.
          expect(run(repo.dir).trim(), `${entry.path} is a submodule entry, not a document`).toBe("code=true");
        } finally {
          rmSync(dir, { recursive: true, force: true });
        }
      },
    );
  });
});

/**
 * Evaluates a GitHub Actions `${{ }}` expression for the summary job: literals,
 * property access (`needs.unit-postgres.result`, `needs['unit'].result`), `!`,
 * `==`, `!=`, `&&`, `||`, parentheses, and the status functions. Anything else
 * throws, naming the expression, rather than guessing.
 */
function evaluateExpression(expr: string, ctx: Record<string, unknown>, status = { failed: false }): unknown {
  const tokens: string[] = [];
  const TOKEN = /\s*('(?:[^']|'')*'|&&|\|\||==|!=|[!()[\].,]|[A-Za-z_][\w-]*|\d+(?:\.\d+)?)/y;
  for (let i = 0; i < expr.length && expr.slice(i).trim(); ) {
    TOKEN.lastIndex = i;
    const m = TOKEN.exec(expr);
    if (!m) throw new Error(`the test cannot evaluate \${{ ${expr} }}`);
    tokens.push(m[1]);
    i = TOKEN.lastIndex;
  }
  let pos = 0;
  const peek = () => tokens[pos];
  const take = (t?: string) => {
    const tok = tokens[pos++];
    if (t !== undefined && tok !== t) throw new Error(`the test cannot evaluate \${{ ${expr} }} (expected ${t})`);
    return tok;
  };
  const truthy = (v: unknown) => !(v === false || v === null || v === undefined || v === "" || v === 0);
  const toNumber = (v: unknown) => (v === null || v === undefined ? 0 : typeof v === "boolean" ? Number(v) : Number(v));
  const equal = (a: unknown, b: unknown) =>
    typeof a === "string" && typeof b === "string" ? a.toLowerCase() === b.toLowerCase() : typeof a === typeof b ? a === b : toNumber(a) === toNumber(b);
  const FUNCTIONS: Record<string, () => unknown> = {
    always: () => true,
    success: () => !status.failed,
    failure: () => status.failed,
    cancelled: () => false,
  };
  const primary = (): unknown => {
    const tok = take();
    if (tok === undefined) throw new Error(`the test cannot evaluate \${{ ${expr} }}`);
    if (tok === "(") {
      const v = or();
      take(")");
      return v;
    }
    if (tok.startsWith("'")) return tok.slice(1, -1).replace(/''/g, "'");
    if (/^\d/.test(tok)) return Number(tok);
    if (tok === "true" || tok === "false") return tok === "true";
    if (tok === "null") return null;
    if (peek() === "(") {
      take("(");
      take(")");
      if (!FUNCTIONS[tok]) throw new Error(`the test cannot evaluate \${{ ${expr} }} (function ${tok})`);
      return FUNCTIONS[tok]();
    }
    if (!/^[A-Za-z_]/.test(tok)) throw new Error(`the test cannot evaluate \${{ ${expr} }}`);
    let value: any = ctx[tok];
    for (;;) {
      if (peek() === ".") {
        take(".");
        value = value?.[take()] ?? null;
      } else if (peek() === "[") {
        take("[");
        const key = or();
        take("]");
        value = value?.[String(key)] ?? null;
      } else return value ?? null;
    }
  };
  const unary = (): unknown => (peek() === "!" ? (take(), !truthy(unary())) : primary());
  const eq = (): unknown => {
    const left = unary();
    if (peek() === "==" || peek() === "!=") {
      const op = take();
      const right = unary();
      return op === "==" ? equal(left, right) : !equal(left, right);
    }
    return left;
  };
  const and = (): unknown => {
    let v = eq();
    while (peek() === "&&") {
      take();
      const r = eq();
      v = truthy(v) ? r : v;
    }
    return v;
  };
  const or = (): unknown => {
    let v = and();
    while (peek() === "||") {
      take();
      const r = and();
      v = truthy(v) ? v : r;
    }
    return v;
  };
  const value = or();
  if (pos !== tokens.length) throw new Error(`the test cannot evaluate \${{ ${expr} }}`);
  return value;
}

const asText = (v: unknown) => (v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));
const substitute = (text: string, ctx: Record<string, unknown>, status = { failed: false }) =>
  text.replace(/\$\{\{([\s\S]*?)\}\}/g, (_m, e: string) => asText(evaluateExpression(e.trim(), ctx, status)));

/**
 * Runs a workflow job's `run:` steps under bash the way the runner does
 * (`bash --noprofile --norc -eo pipefail`), with `${{ }}` substituted in the
 * script and in `env:` (workflow, job and step). Returns the job's exit code.
 */
function runJob(file: string, jobName: string, ctx: Record<string, unknown>): { exit: number; output: string } {
  const wf = workflow(file);
  const job = wf.jobs[jobName];
  const status = { failed: false };
  let output = "";
  for (const step of job.steps ?? []) {
    if (typeof step.run !== "string") continue;
    const condition = step.if === undefined ? "success()" : String(step.if).replace(/^\s*\$\{\{([\s\S]*)\}\}\s*$/, "$1");
    if (!evaluateExpression(condition, ctx, status)) continue;
    const env: Record<string, string> = {};
    for (const [k, v] of Object.entries({ ...wf.env, ...job.env, ...step.env })) env[k] = substitute(String(v), ctx, status);
    const r = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", substitute(step.run, ctx, status)], {
      cwd: repoRoot,
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", GITHUB_STEP_SUMMARY: "/dev/null", GITHUB_OUTPUT: "/dev/null", GITHUB_ENV: "/dev/null", ...env },
    });
    output += `${r.stdout ?? ""}${r.stderr ?? ""}`;
    if (r.status !== 0) status.failed = true;
  }
  return { exit: status.failed ? 1 : 0, output };
}

describe("PO-1812 workflow wiring, QA round 1", () => {
  const CODES = [
    ["false", "false"],
    ["true", "true"],
    ["", "empty"],
  ];
  const RESULTS = [
    ["skipped", "skipped"],
    ["success", "success"],
    ["success", "failure"],
  ];
  const EX11 = CODES.flatMap(([code, label]) =>
    RESULTS.map(([unit, postgres]) => {
      const green = (code === "false" && unit === "skipped" && postgres === "skipped") || (unit === "success" && postgres === "success");
      return { code, label, unit, postgres, green, outcome: green ? "exits 0" : "is red" };
    }),
  );

  it.each(EX11)(
    "EX-11 code=$label, shards $unit, postgres $postgres: the Unit tests summary $outcome",
    ({ code, unit, postgres, green }) => {
      // Given the summary job's inputs.
      const ctx = {
        needs: {
          changes: { result: code === "" ? "failure" : "success", outputs: { code } },
          unit: { result: unit, outputs: {} },
          "unit-postgres": { result: postgres, outputs: {} },
        },
      };
      // When its run: script runs under bash.
      const { exit, output } = runJob("engine-convergence.yml", "unit-all", ctx);
      // Then it exits 0 only for a docs-only PR with both jobs skipped, or both jobs green.
      expect(exit, output).toBe(green ? 0 : 1);
    },
  );

  it("EX-12 no run: script in engine-convergence.yml or e2e-pr-build.yml interpolates ${{ needs.* }}; the values reach it through env:", () => {
    // Given the changed workflows; When their run: scripts are read.
    const interpolated: string[] = [];
    for (const file of ["engine-convergence.yml", "e2e-pr-build.yml"]) {
      for (const [jobName, job] of Object.entries<any>(workflow(file).jobs)) {
        (job.steps ?? []).forEach((step: any, i: number) => {
          if (typeof step.run === "string" && /\$\{\{[^}]*\bneeds\b/.test(step.run)) {
            interpolated.push(`${file} › ${jobName} › ${step.name ?? `step ${i + 1}`}`);
          }
        });
      }
    }
    // Then none does…
    expect(interpolated, "run: scripts that interpolate ${{ needs.* }}").toEqual([]);
    // …and the Unit tests summary gets its three inputs from env:.
    const all = workflow("engine-convergence.yml").jobs["unit-all"];
    const envValues = [all.env ?? {}, ...all.steps.filter((s: any) => typeof s.run === "string").map((s: any) => s.env ?? {})]
      .flatMap((e: Record<string, unknown>) => Object.values(e).map(String))
      .join("\n");
    expect(envValues).toMatch(/needs\s*(?:\.\s*changes|\[\s*'changes'\s*\])\s*\.\s*outputs\s*\.\s*code/);
    expect(envValues).toMatch(/needs\s*(?:\.\s*unit|\[\s*'unit'\s*\])\s*\.\s*result/);
    expect(envValues).toMatch(/needs\s*(?:\.\s*unit-postgres|\[\s*'unit-postgres'\s*\])\s*\.\s*result/);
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
    // The check as a whole (its run: script plus its env:) reads the docs-only
    // answer and both jobs' results, and compares them with "skipped". Where each
    // value enters is EX-12's concern; how the check behaves is EX-11's.
    const step = all.steps.find((s: any) => s.name === "Check every unit test job passed");
    const check = [step.run, ...Object.values({ ...all.env, ...step.env }).map(String)].join("\n");
    expect(check).toMatch(/needs\s*(?:\.\s*changes|\[\s*'changes'\s*\])\s*\.\s*outputs\s*\.\s*code/);
    expect(check).toMatch(/needs\s*(?:\.\s*unit|\[\s*'unit'\s*\])\s*\.\s*result/);
    expect(check).toMatch(/needs\s*(?:\.\s*unit-postgres|\[\s*'unit-postgres'\s*\])\s*\.\s*result/);
    expect(check).toMatch(/["']skipped["']/);
  });
});
