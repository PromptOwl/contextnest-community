/**
 * Stage 0 of a repository distill, ported from promptOwl (lib/distill/repoScan.ts).
 * Pure: no model, no network. From the file list and the text of a few
 * manifests it makes a small fingerprint and an archetype. The archetype ranks
 * the files in github-select.ts.
 */

export type RepoArchetype =
  | "webapp"
  | "library"
  | "cli"
  | "data-pipeline"
  | "monorepo"
  | "unknown";

export interface RepoFile {
  /** Repo-relative POSIX path, e.g. "app/api/users/route.ts". */
  path: string;
  /** Optional byte size; used only to break language-histogram ties. */
  size?: number;
}

export interface RepoManifest {
  /** Repo-relative path of the manifest, e.g. "package.json". */
  path: string;
  /** Raw file contents. */
  content: string;
}

export interface RepoScanInput {
  files: RepoFile[];
  /** Contents of dependency/build manifests worth reading at Stage 0. */
  manifests?: RepoManifest[];
}

export interface LanguageStat {
  language: string;
  files: number;
  /** Fraction of classified files, 0..1. */
  share: number;
}

export interface RepoFingerprint {
  fileCount: number;
  /** Descending by file count; ties broken by name for determinism. */
  languages: LanguageStat[];
  /** Detected framework/library ids (lowercase), e.g. "next", "commander". */
  frameworks: string[];
  /** Likely program entry points. */
  entryPoints: string[];
  /** High-value config/route files to prioritize in Stage 2 traversal. */
  configFiles: string[];
  /** Detected package managers / ecosystems, e.g. "npm", "go", "pip". */
  packageManagers: string[];
  archetype: RepoArchetype;
  /** 0..1 confidence in the archetype call. */
  archetypeConfidence: number;
  /** Ontology node id to `nest_retrieve` next (empty when unknown). */
  archetypeOntology: string;
  /** Human-readable reasons behind the classification (for narration/audit). */
  signals: string[];
  isMonorepo: boolean;
  /** Workspace package directories, when isMonorepo. */
  packages?: string[];
}

// --- language mapping -------------------------------------------------------

const EXT_LANGUAGE: Record<string, string> = {
  ts: "TypeScript",
  tsx: "TypeScript",
  js: "JavaScript",
  jsx: "JavaScript",
  mjs: "JavaScript",
  cjs: "JavaScript",
  py: "Python",
  rb: "Ruby",
  go: "Go",
  rs: "Rust",
  java: "Java",
  kt: "Kotlin",
  php: "PHP",
  cs: "C#",
  swift: "Swift",
  scala: "Scala",
  ex: "Elixir",
  exs: "Elixir",
  c: "C",
  h: "C",
  cpp: "C++",
  cc: "C++",
  hpp: "C++",
  css: "CSS",
  scss: "CSS",
  sql: "SQL",
  sh: "Shell",
  md: "Markdown",
  json: "JSON",
  yml: "YAML",
  yaml: "YAML",
};

/** Files/dirs that are noise for archetype + language signal. */
const NOISE = /(^|\/)(node_modules|vendor|dist|build|out|\.next|\.git|coverage|__snapshots__)(\/|$)/;
const TEST_LIKE = /(^|\/)(tests?|__tests__|spec)(\/|$)|\.(test|spec)\.[a-z]+$/i;

function ext(path: string): string {
  const base = path.slice(path.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
}

function languageHistogram(files: RepoFile[]): LanguageStat[] {
  const counts = new Map<string, number>();
  let classified = 0;
  for (const f of files) {
    if (NOISE.test(f.path)) continue;
    const lang = EXT_LANGUAGE[ext(f.path)];
    if (!lang) continue;
    counts.set(lang, (counts.get(lang) ?? 0) + 1);
    classified += 1;
  }
  if (classified === 0) return [];
  return [...counts.entries()]
    .map(([language, n]) => ({ language, files: n, share: n / classified }))
    .sort((a, b) => b.files - a.files || a.language.localeCompare(b.language));
}

// --- manifest parsing -------------------------------------------------------

interface ParsedPkg {
  /** All deps (prod + dev + peer) — used for display/detection breadth. */
  deps: Set<string>;
  /** Runtime deps only (dependencies + peer) — used for ARCHETYPE classification.
   *  A web/CLI framework in devDependencies (e.g. express used only to test an
   *  HTTP client library) must NOT make the repo a webapp. */
  prodDeps: Set<string>;
  hasBin: boolean;
  hasExports: boolean;
  workspaces: string[];
}

/** Directories that hold sample/demo/doc code, not the product itself. Their
 *  presence must not drive archetype, and their files rank low. */
const EXAMPLE_LIKE = /(^|\/)(examples?|samples?|demos?|fixtures?|docs?|website|playground|benchmark|benchmarks)(\/|$)/i;

function parsePackageJson(content: string): ParsedPkg | null {
  try {
    const j = JSON.parse(content) as Record<string, unknown>;
    const prodDeps = new Set<string>([
      ...Object.keys((j.dependencies as object) ?? {}),
      ...Object.keys((j.peerDependencies as object) ?? {}),
    ]);
    const deps = new Set<string>([
      ...prodDeps,
      ...Object.keys((j.devDependencies as object) ?? {}),
    ]);
    const ws = Array.isArray(j.workspaces)
      ? (j.workspaces as string[])
      : Array.isArray((j.workspaces as { packages?: string[] })?.packages)
        ? ((j.workspaces as { packages: string[] }).packages)
        : [];
    return {
      deps,
      prodDeps,
      hasBin: j.bin != null,
      hasExports: j.exports != null || typeof j.main === "string" || typeof j.module === "string",
      // The manifest is untrusted: an entry that is not text is dropped.
      workspaces: ws.filter((w) => typeof w === "string"),
    };
  } catch {
    return null;
  }
}

// Framework signatures keyed by the npm dep (or ecosystem token) that implies them.
const WEB_FRAMEWORKS = ["next", "react-dom", "vue", "@angular/core", "svelte", "express", "@nestjs/core", "koa", "fastify", "@remix-run/react", "gatsby"];
const CLI_FRAMEWORKS = ["commander", "oclif", "yargs", "cac", "clipanion", "@oclif/core"];
const DATA_FRAMEWORKS = ["dbt-core", "apache-airflow", "dagster", "prefect", "luigi", "pyspark", "kedro"];

function detectFrameworks(pkg: ParsedPkg | null, files: RepoFile[], manifests: RepoManifest[]): string[] {
  const found = new Set<string>();
  // Classification-driving frameworks come from RUNTIME deps only — a framework
  // in devDependencies (test-only) must not define the archetype.
  const has = (name: string) => pkg?.prodDeps.has(name);
  for (const fw of [...WEB_FRAMEWORKS, ...CLI_FRAMEWORKS, ...DATA_FRAMEWORKS]) {
    if (has(fw)) found.add(fw.replace(/^@[^/]+\//, "").replace(/-core$/, "").replace("apache-", ""));
  }
  // non-JS ecosystem signatures from manifest presence/content
  const manifestPaths = manifests.map((m) => m.path);
  const text = (p: string) => manifests.find((m) => m.path === p)?.content ?? "";
  if (manifestPaths.some((p) => p.endsWith("Gemfile")) && /rails/.test(text("Gemfile"))) found.add("rails");
  if (manifestPaths.some((p) => p.endsWith("requirements.txt") || p.endsWith("pyproject.toml"))) {
    const py = text("requirements.txt") + text("pyproject.toml");
    if (/\bdjango\b/i.test(py)) found.add("django");
    if (/\bflask\b/i.test(py)) found.add("flask");
    if (/\bfastapi\b/i.test(py)) found.add("fastapi");
    if (/\bclick\b/i.test(py)) found.add("click");
  }
  if (files.some((f) => f.path === "next.config.js" || f.path === "next.config.mjs" || f.path === "next.config.ts")) found.add("next");
  if (files.some((f) => f.path === "artisan")) found.add("laravel");
  if (files.some((f) => f.path === "manage.py")) found.add("django");
  return [...found].sort();
}

function detectPackageManagers(files: RepoFile[], manifests: RepoManifest[]): string[] {
  const pm = new Set<string>();
  const paths = new Set([...files.map((f) => f.path), ...manifests.map((m) => m.path)]);
  if ([...paths].some((p) => p === "package.json" || p.endsWith("/package.json"))) pm.add("npm");
  if (paths.has("go.mod")) pm.add("go");
  if (paths.has("Cargo.toml")) pm.add("cargo");
  if (paths.has("requirements.txt") || paths.has("pyproject.toml") || paths.has("setup.py")) pm.add("pip");
  if (paths.has("Gemfile")) pm.add("bundler");
  if (paths.has("composer.json")) pm.add("composer");
  if (paths.has("pom.xml") || paths.has("build.gradle")) pm.add("maven");
  return [...pm].sort();
}

const ENTRY_BASENAMES = new Set([
  "index.ts", "index.tsx", "index.js", "index.mjs",
  "main.ts", "main.js", "main.py", "main.go", "main.rs",
  "app.ts", "app.js", "app.py", "server.ts", "server.js",
  "cli.ts", "cli.js", "manage.py", "artisan",
]);

function detectEntryPoints(files: RepoFile[]): string[] {
  const out: string[] = [];
  for (const f of files) {
    if (NOISE.test(f.path) || TEST_LIKE.test(f.path)) continue;
    const base = f.path.slice(f.path.lastIndexOf("/") + 1);
    const depth = f.path.split("/").length;
    // entry points live shallow (repo root, src/, app/, bin/)
    if (ENTRY_BASENAMES.has(base) && depth <= 3) out.push(f.path);
    else if (/(^|\/)bin\//.test(f.path) && depth <= 3) out.push(f.path);
  }
  return [...new Set(out)].sort();
}

const CONFIG_FILES = new Set([
  "next.config.js", "next.config.mjs", "next.config.ts",
  "vite.config.ts", "vite.config.js", "nuxt.config.ts",
  "config/routes.rb", "urls.py", "nest-cli.json", "angular.json",
  "serverless.yml", "vercel.json", "wrangler.toml", "Dockerfile",
]);

function detectConfigFiles(files: RepoFile[]): string[] {
  const out = files
    .map((f) => f.path)
    .filter((p) => CONFIG_FILES.has(p) || /(^|\/)(routes?|config)\.[a-z]+$/i.test(p));
  return [...new Set(out)].sort();
}

// --- archetype classification ----------------------------------------------

function workspacePackages(files: RepoFile[], globs: string[]): string[] {
  // Resolve simple "<dir>/*" workspace globs to the concrete package dirs that
  // actually contain a package.json in the listing.
  // A set and the parents of each folder, not each glob against each folder:
  // the manifest and the tree are untrusted, and both can be large.
  const roots = new Set(globs.map((g) => g.replace(/\/\*{1,2}$/, "").replace(/\/$/, "")).filter(Boolean));
  const inRoots = (dir: string) => {
    for (let end = dir.length; end > 0; end = dir.lastIndexOf("/", end - 1)) if (roots.has(dir.slice(0, end))) return true;
    return false;
  };
  const pkgDirs = new Set<string>();
  for (const f of files) {
    if (!/(^|\/)package\.json$/.test(f.path)) continue;
    const dir = f.path.slice(0, f.path.lastIndexOf("/"));
    if (!dir) continue;
    if (roots.size === 0 || inRoots(dir)) {
      pkgDirs.add(dir);
    }
  }
  return [...pkgDirs].sort();
}

interface Classification {
  archetype: RepoArchetype;
  confidence: number;
  signals: string[];
}

function classify(
  pkg: ParsedPkg | null,
  frameworks: string[],
  files: RepoFile[],
): Classification {
  const signals: string[] = [];
  const fw = new Set(frameworks);
  const hasWeb = ["next", "react-dom", "vue", "express", "nestjs", "koa", "fastify", "rails", "django", "flask", "fastapi", "laravel", "gatsby", "remix", "svelte", "angular"].some((f) => fw.has(f));
  const hasCli = ["commander", "oclif", "yargs", "cac", "clipanion", "click"].some((f) => fw.has(f));
  const hasData = ["dbt", "airflow", "dagster", "prefect", "luigi", "pyspark", "kedro"].some((f) => fw.has(f));
  const hasRouteDir = files.some((f) => /(^|\/)(app|pages|routes|controllers)\//.test(f.path) && !NOISE.test(f.path) && !EXAMPLE_LIKE.test(f.path));
  const hasBinDir = files.some((f) => /(^|\/)bin\//.test(f.path)) || pkg?.hasBin === true;

  // CLI wins over library when a bin/command surface is present.
  if (hasCli || (hasBinDir && !hasWeb)) {
    if (hasCli) signals.push(`CLI framework detected (${frameworks.filter((f) => ["commander", "oclif", "yargs", "cac", "clipanion", "click"].includes(f)).join(", ")})`);
    if (hasBinDir) signals.push("has a bin/ entry or package.json bin field");
    return { archetype: "cli", confidence: hasCli && hasBinDir ? 0.9 : 0.7, signals };
  }

  if (hasWeb || hasRouteDir) {
    if (hasWeb) signals.push(`web framework detected (${frameworks.filter((f) => !["commander", "oclif", "yargs", "click"].includes(f)).join(", ")})`);
    if (hasRouteDir) signals.push("has route/controller directories");
    return { archetype: "webapp", confidence: hasWeb && hasRouteDir ? 0.9 : 0.65, signals };
  }

  if (hasData) {
    signals.push("data-pipeline framework detected");
    return { archetype: "data-pipeline", confidence: 0.7, signals };
  }

  // Library: an npm/package repo with no app/cli/web surface publishes code for
  // import. Prefer an explicit exports/main/module; else INFER from an index/lib
  // entry — express itself declares neither `main` nor `exports` yet is a library.
  if (pkg && !hasBinDir) {
    if (pkg.hasExports) {
      signals.push("package manifest exposes exports/main/module with no app or bin surface");
      return { archetype: "library", confidence: 0.8, signals };
    }
    const hasLibEntry =
      files.some((f) => /(^|\/)(src\/)?index\.[jt]sx?$/.test(f.path) && !NOISE.test(f.path) && !EXAMPLE_LIKE.test(f.path)) ||
      files.some((f) => /(^|\/)lib\//.test(f.path) && !NOISE.test(f.path) && !EXAMPLE_LIKE.test(f.path));
    if (hasLibEntry) {
      signals.push("npm package with an index/lib surface and no app/cli/web signal");
      return { archetype: "library", confidence: 0.65, signals };
    }
    signals.push("npm package with no app/cli/web signal — defaulting to library");
    return { archetype: "library", confidence: 0.5, signals };
  }

  signals.push("no decisive archetype signal");
  return { archetype: "unknown", confidence: 0.2, signals };
}

const ONTOLOGY_BY_ARCHETYPE: Partial<Record<RepoArchetype, string>> = {
  webapp: "archetype-codebase-webapp",
  library: "archetype-codebase-library",
  cli: "archetype-codebase-cli",
};

// --- public API -------------------------------------------------------------

export function repoScan(input: RepoScanInput): RepoFingerprint {
  const files = Array.isArray(input.files) ? input.files.filter((f) => f && typeof f.path === "string") : [];
  const manifests = Array.isArray(input.manifests) ? input.manifests : [];

  const rootPkgManifest = manifests.find((m) => m.path === "package.json");
  const pkg = rootPkgManifest ? parsePackageJson(rootPkgManifest.content) : null;

  const languages = languageHistogram(files);
  const frameworks = detectFrameworks(pkg, files, manifests);
  const entryPoints = detectEntryPoints(files);
  const configFiles = detectConfigFiles(files);
  const packageManagers = detectPackageManagers(files, manifests);

  const workspaceGlobs = pkg?.workspaces ?? [];
  const hasWorkspaceFile = files.some((f) => ["pnpm-workspace.yaml", "lerna.json", "turbo.json"].includes(f.path));
  const isMonorepo = workspaceGlobs.length > 0 || hasWorkspaceFile;
  const packages = isMonorepo ? workspacePackages(files, workspaceGlobs) : undefined;

  const { archetype, confidence, signals } = classify(pkg, frameworks, files);

  return {
    fileCount: files.length,
    languages,
    frameworks,
    entryPoints,
    configFiles,
    packageManagers,
    archetype,
    archetypeConfidence: confidence,
    archetypeOntology: ONTOLOGY_BY_ARCHETYPE[archetype] ?? "",
    signals: isMonorepo ? [...signals, "workspace manifest present — classify per package"] : signals,
    isMonorepo,
    ...(packages && packages.length > 0 ? { packages } : {}),
  };
}
