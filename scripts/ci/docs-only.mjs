#!/usr/bin/env node
// Says whether a pull request changes only documentation, so CI can skip the
// typecheck, unit and e2e jobs for it. Prints `code=true` or `code=false` for
// $GITHUB_OUTPUT; the reason goes to stderr and the run's Summary page.
//
// It fails open: anything it does not recognise as documentation, any error,
// and any event that is not a pull request print `code=true`, and it always
// exits 0. The jobs it gates run unless the answer is exactly `false`.
//
// On a pull_request event, actions/checkout checks out the merge commit the PR
// would make. With fetch-depth 2 its first parent is the base branch, so
// `git diff HEAD^1 HEAD` is what the PR changes, whatever the base did since.
//
// Usage (in a workflow step): node scripts/ci/docs-only.mjs >> "$GITHUB_OUTPUT"
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/**
 * Root docs that a unit test reads. A change to one of them can fail a test,
 * so it is code. test/ci-docs-only.test.ts fails when a test starts reading
 * another root doc that is missing here.
 */
export const READ_BY_TESTS = ["API.md", "CONFIGURATION.md"];

/**
 * Documentation, by path: Markdown files only, so no test file, config or
 * script can ever be skipped. Everything else is code, including seeds/**, any
 * .md under src/, ui/ or test/, and the PR template (a unit test reads it).
 */
const DOCS = [
  /^[^/]+\.md$/, // root docs (minus READ_BY_TESTS)
  /^docs\/.+\.md$/,
  /^\.changeset\/.+\.md$/, // release notes; .changeset/config.json and its modules are code
  /^\.claude\/.+\.md$/, // agents and skills for Claude Code; nothing runs them in CI
  /^tests\/.+\.md$/,
  /^deploy\/.+\.md$/,
];

/** True when a change to this repo-relative path cannot change what the tests see. */
export function isDocsFile(path) {
  if (READ_BY_TESTS.includes(path)) return false;
  return DOCS.some((re) => re.test(path));
}

/**
 * `files` changed by the PR → `{ code, codeFiles, reason }`. No list (or an empty one) means code.
 * `deleted` lists the files the PR removes: a deletion is always code, because a test or a
 * regression-registry glob can depend on a file existing, whatever kind of file it is.
 */
export function classify(files, deleted = []) {
  if (!files || files.length === 0) {
    return { code: true, codeFiles: [], reason: "No changed files found, so every job runs." };
  }
  if (deleted.length > 0) {
    const shown = deleted.slice(0, 10).join(", ");
    return { code: true, codeFiles: [...deleted], reason: `The pull request deletes ${deleted.length} file(s) (${shown}${deleted.length > 10 ? ", …" : ""}), so every job runs.` };
  }
  const codeFiles = files.filter((f) => !isDocsFile(f));
  if (codeFiles.length === 0) {
    return { code: false, codeFiles, reason: `Docs-only pull request (${files.length} file(s)): the typecheck, unit and e2e jobs are skipped and report as passed.` };
  }
  const shown = codeFiles.slice(0, 10).join(", ");
  return { code: true, codeFiles, reason: `Code changed (${codeFiles.length} file(s): ${shown}${codeFiles.length > 10 ? ", …" : ""}), so every job runs.` };
}

/**
 * What the checked-out PR merge commit changes → `{ files, deleted }` (repo-relative paths,
 * unquoted, so non-ASCII names read as written), or null when HEAD is not a merge commit.
 */
export function changedFilesInMergeCommit(cwd = process.cwd()) {
  const git = (...args) => execFileSync("git", ["-c", "core.quotePath=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const parents = git("rev-list", "--parents", "-n", "1", "HEAD").trim().split(/\s+/).slice(1);
  if (parents.length !== 2) return null;
  // -z: NUL-separated "status, path" pairs, with paths byte for byte.
  const fields = git("diff", "--name-status", "-z", "--no-renames", "HEAD^1", "HEAD").split("\0");
  const files = [];
  const deleted = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [status, path] = [fields[i], fields[i + 1]];
    if (!path) continue;
    files.push(path);
    if (status.startsWith("D")) deleted.push(path);
  }
  return { files, deleted };
}

function main() {
  let result;
  try {
    if (process.env.GITHUB_EVENT_NAME !== "pull_request") {
      result = { code: true, reason: `Not a pull request (${process.env.GITHUB_EVENT_NAME || "no event"}), so every job runs.` };
    } else {
      const changes = changedFilesInMergeCommit();
      result = changes ? classify(changes.files, changes.deleted) : { code: true, reason: "HEAD is not the PR's merge commit, so every job runs." };
    }
  } catch (err) {
    result = { code: true, reason: `Could not read the changed files (${String(err?.message ?? err).split("\n")[0]}), so every job runs.` };
  }
  process.stdout.write(`code=${result.code}\n`);
  process.stderr.write(`${result.reason}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    try {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Changed files\n${result.reason}\n`);
    } catch {
      // The summary is a courtesy; the answer above is what counts.
    }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) main();
