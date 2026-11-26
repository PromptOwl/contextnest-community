/**
 * Which files of a repository a distill reads, ported from promptOwl
 * (lib/distill/githubFetch.ts). Pure, except walkTree, which reads the tree
 * through the function it is given.
 */
import { AppError } from "../../shared/errors.js";
import type { RepoArchetype, RepoFingerprint } from "./repo-scan.js";

export interface TreeEntry {
  path: string;
  /** Size in bytes, from the tree. */
  size?: number;
  /** Git blob id. */
  sha?: string;
}

export const NOISE = /(^|\/)(node_modules|vendor|dist|build|out|\.next|\.git|coverage|__snapshots__|\.turbo|target)(\/|$)/;
const TEST_LIKE = /(^|\/)(tests?|__tests__|spec|e2e|fixtures?)(\/|$)|\.(test|spec)\.[a-z]+$/i;
export const LOCKFILES = /(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock|Gemfile\.lock|composer\.lock)$/;
const ASSET_EXT = /\.(css|scss|less|png|jpe?g|gif|svg|ico|webp|woff2?|ttf|eot|map|min\.js|lock|snap)$/i;
const GENERATED = /(^|\/)(generated|__generated__|\.pb\.|_pb2\.)/;
const CODE_EXT = /\.(ts|tsx|js|jsx|mjs|cjs|py|rb|go|rs|java|kt|php|cs|swift|scala|ex|exs|c|h|cpp|cc|hpp)$/i;
const KEEP_DOCS = /(^|\/)(README|ARCHITECTURE|CONTRIBUTING|ADR|adr-)/i;
/** Written text: a repository of notes or docs has little code. */
const DOC_EXT = /\.(md|mdx|txt|rst|adoc)$/i;
/** Text files that are not about the repository. Manifests are read on their own. */
const NOT_DOCS = /(^|\/)(LICEN[CS]E|COPYING|NOTICE|CHANGELOG|CHANGES|HISTORY|requirements[\w.-]*|constraints|CMakeLists|robots)\.[a-z]+$/i;

/** Why a path is left out, or null when it is eligible. */
export function skipReason(p: string): string | null {
  if (NOISE.test(p)) return "noise directory (vendored/build/vcs)";
  if (TEST_LIKE.test(p)) return "test or fixture";
  if (LOCKFILES.test(p)) return "lockfile";
  if (GENERATED.test(p)) return "generated";
  // Before the kept docs, which match by the start of a name: "adr.png" is an asset.
  if (ASSET_EXT.test(p)) return "asset";
  if (KEEP_DOCS.test(p)) return null;
  if (NOT_DOCS.test(p)) return "license, changelog or package list";
  if (!CODE_EXT.test(p) && !DOC_EXT.test(p)) return "not source code or a document";
  return null;
}

/** Per-archetype path boosts for the priority layer (higher = more important). */
function archetypeBoost(path: string, archetype: RepoArchetype): number {
  const p = path.toLowerCase();
  if (archetype === "webapp") {
    if (/(^|\/)(app|pages)\/.*\/(route|page|layout)\.[jt]sx?$/.test(p) || /(^|\/)api\//.test(p)) return 6;
    if (/(^|\/)(routes?|controllers?|handlers?|resolvers?)\//.test(p)) return 6;
    if (/(^|\/)(middleware)\b/.test(p)) return 5;
    if (/(^|\/)(models?|schema|entities|migrations?)\//.test(p) || /(^|\/)(auth)\b/.test(p)) return 5;
    if (/(^|\/)(services?|lib|server)\//.test(p)) return 3;
    if (/(^|\/)(components?|ui|styles?)\//.test(p)) return 1;
  } else if (archetype === "library") {
    if (/(^|\/)(src\/)?index\.[jt]sx?$/.test(p) || /(^|\/)exports?\b/.test(p)) return 6;
    if (/(^|\/)(src|lib)\//.test(p)) return 4;
    if (/(^|\/)(internal|private|impl)\//.test(p)) return 1;
  } else if (archetype === "cli") {
    if (/(^|\/)(commands?|cmd|bin)\//.test(p)) return 6;
    if (/(^|\/)(services?|core|lib)\//.test(p)) return 3;
    if (/(config|settings)/.test(p)) return 3;
  }
  return 2; // default weight for other code files
}

/** Sample/demo/doc code — not the product. Rank far below real source so a
 *  repo's core (lib/, src/) wins over its example apps. */
const DEMO_LIKE = /(^|\/)(examples?|samples?|demos?|fixtures?|playground|benchmark|benchmarks|website)(\/|$)/i;

function score(entry: TreeEntry, fp: RepoFingerprint): number {
  const path = entry.path;
  let s = archetypeBoost(path, fp.archetype);
  if (fp.entryPoints.includes(path)) s += 4;
  if (fp.configFiles.includes(path)) s += 3;
  if (KEEP_DOCS.test(path)) s += 2;
  // shallow files tend to be more central
  const depth = path.split("/").length;
  s += Math.max(0, 3 - depth) * 0.5;
  // gently penalize very large files (likely generated/data)
  if ((entry.size ?? 0) > 40_000) s -= 2;
  // strongly penalize sample/demo code so the real core outranks it
  if (DEMO_LIKE.test(path)) s -= 6;
  return s;
}

/**
 * Choose the files worth reading, ranked by archetype priority, noise excluded,
 * capped. Deterministic: ties broken by path. This keeps the input of the
 * model small.
 */
export function selectFilesForCorpus(
  tree: TreeEntry[],
  fingerprint: RepoFingerprint,
  maxFiles: number,
): TreeEntry[] {
  return tree
    .filter((e) => skipReason(e.path) === null)
    .map((e) => ({ e, s: score(e, fingerprint) }))
    .sort((a, b) => b.s - a.s || a.e.path.localeCompare(b.e.path))
    .slice(0, maxFiles)
    .map(({ e }) => e);
}

const MANIFEST_PATHS = new Set([
  "package.json", "go.mod", "Cargo.toml", "requirements.txt", "pyproject.toml",
  "setup.py", "Gemfile", "composer.json", "pom.xml", "build.gradle",
  "pnpm-workspace.yaml", "lerna.json", "turbo.json",
]);

/** The manifests of a tree, root first: many nested example manifests must not crowd out the root one. */
export function manifestEntries(tree: TreeEntry[], max = 12): TreeEntry[] {
  return tree
    .filter((t) => MANIFEST_PATHS.has(t.path) || (/(^|\/)package\.json$/.test(t.path) && !NOISE.test(t.path)))
    .sort((a, b) => a.path.split("/").length - b.path.split("/").length || a.path.localeCompare(b.path))
    .slice(0, max);
}

/** The README that GitHub shows, or null. */
export function readmeEntry(tree: TreeEntry[]): TreeEntry | null {
  return (
    tree
      .filter((t) => /^(\.github\/|docs\/)?readme(\.[a-z]+)?$/i.test(t.path))
      .sort((a, b) => a.path.split("/").length - b.path.split("/").length || a.path.localeCompare(b.path))[0] ?? null
  );
}

interface TreeAnswer {
  tree?: Array<{ path?: string; type?: string; size?: number; sha?: string }>;
  truncated?: boolean;
}

/** At most 6 reads at a time: quick, and below the abuse limits of GitHub. */
export const BATCH = 6;
/** The memory limit of a tree that is read in parts. */
const MAX_TREE_ENTRIES = 300_000;

/**
 * Every file below `sha`. One recursive call covers almost every repository.
 * GitHub cuts that answer past about 100,000 entries, and our own cap can cut
 * it too. Then each folder is read on its own, up to `maxCalls` calls.
 *
 * `getTree` throws an AppError for a refusal, which stops the walk. Any other
 * error means "too large to read".
 */
export async function walkTree(
  getTree: (sha: string, recursive: boolean) => Promise<TreeAnswer>,
  sha: string,
  maxCalls: number,
): Promise<{ tree: TreeEntry[]; incomplete: boolean }> {
  const tree: TreeEntry[] = [];
  let calls = 0;
  let incomplete = false;
  const call = async (treeSha: string, recursive: boolean): Promise<TreeAnswer | null> => {
    if (calls >= maxCalls || tree.length >= MAX_TREE_ENTRIES) {
      incomplete = true;
      return null;
    }
    calls++;
    try {
      return await getTree(treeSha, recursive);
    } catch (err) {
      if (err instanceof AppError) throw err;
      return null;
    }
  };
  const addFiles = (answer: TreeAnswer, prefix: string): void => {
    for (const t of answer.tree ?? []) {
      if (t.type === "blob" && typeof t.path === "string" && safePath(t.path)) tree.push({ path: prefix + t.path, size: t.size, sha: t.sha });
    }
  };

  const walk = async (treeSha: string, prefix: string): Promise<void> => {
    const all = await call(treeSha, true);
    if (all && !all.truncated) return addFiles(all, prefix);
    const level = await call(treeSha, false);
    if (!level) {
      incomplete = true;
      return;
    }
    addFiles(level, prefix);
    const dirs = (level.tree ?? []).filter((t) => t.type === "tree" && typeof t.path === "string" && typeof t.sha === "string" && safePath(t.path) && !NOISE.test(`${t.path}/`));
    for (let i = 0; i < dirs.length; i += BATCH) {
      await Promise.all(dirs.slice(i, i + BATCH).map((d) => walk(d.sha!, `${prefix}${d.path}/`)));
    }
  };
  await walk(sha, "");
  return { tree, incomplete };
}

/** The tree is untrusted: each path becomes part of a URL. */
const safePath = (p: string) => p.split("/").every((s) => s !== "" && s !== "." && s !== "..");
