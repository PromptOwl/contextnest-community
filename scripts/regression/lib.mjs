// @ts-check

/**
 * Shared code for the regression tooling:
 *   scripts/regression/tag.mjs        writes and checks the e2e tags
 *   scripts/regression/run-local.mjs  picks and runs the tests for a change
 *   test/regression-tags.test.ts      keeps the tags and the registry honest
 *
 * The vocabulary and the selection rules live in tests/regression/registry.json.
 * Nothing here talks to the network: git, the file system and the registry only.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const REGISTRY_PATH = path.join(ROOT, 'tests', 'regression', 'registry.json');
export const FEATURES_DIR = path.join(ROOT, 'tests', 'features');
/** Not a suite: the orphan sweep and the always-run teardown (playwright.config.js). */
export const INFRA_SUITE = 'global-cleanup';
export const SUITE_FILE = 'suite.json';

/** A ticket tag on a single test: `@po-1234`. */
export const TICKET_TAG = /^@po-\d+$/;
/** A test id at the start of a title: CN-STEW-004, RQ-012, CN-GRAPH-REPLAY-001. */
export const TEST_ID = /^([A-Z]+(?:-[A-Z]+)*)-(\d+)/;
/** Tags Playwright reads from a title: an `@word` at the start or after a space. */
const TITLE_TAG = /(?:^|\s)(@[^\s]+)/g;

/** The tags the tagger owns on a top-level describe; anything else is kept as written. */
const MANAGED = (tag) =>
  tag === '@regression' || tag === '@always' || tag.startsWith('@area-') || tag.startsWith('@journey-');

// ── Registry ──────────────────────────────────────────────────────────────────

/**
 * @typedef {{ title: string, paths: string[], unit: string[] }} Area
 * @typedef {{ title: string, specPrefixes: string[] }} Journey
 * @typedef {{ tiers: Record<string, string>, areas: Record<string, Area>, journeys: Record<string, Journey>, wide: string[] }} Registry
 */

/** @returns {Registry} */
export function loadRegistry(file = REGISTRY_PATH) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** Every tag a test may carry, except ticket tags (a pattern, see TICKET_TAG). */
export function knownTags(registry) {
  return new Set([...Object.keys(registry.tiers), ...Object.keys(registry.areas), ...Object.keys(registry.journeys)]);
}

export function isKnownTag(tag, registry) {
  return knownTags(registry).has(tag) || TICKET_TAG.test(tag);
}

/** `boards-and-tasks`, `area-boards-and-tasks` or `@area-boards-and-tasks` → `@area-boards-and-tasks`. */
export function normalizeTag(value, kind) {
  const bare = value.replace(/^@/, '');
  return bare.startsWith(`${kind}-`) ? `@${bare}` : `@${kind}-${bare}`;
}

// ── Globs ─────────────────────────────────────────────────────────────────────

/**
 * A small glob matcher, so the tooling needs no dependency: `**` crosses
 * folders, `*` and `?` stay inside one. Paths use forward slashes.
 * @param {string} glob
 */
export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        i++;
        if (glob[i + 1] === '/') {
          i++;
          re += '(?:.*/)?';
        } else {
          re += '.*';
        }
      } else {
        re += '[^/]*';
      }
    } else if (c === '?') {
      re += '[^/]';
    } else {
      re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${re}$`);
}

/** @param {string} file @param {string[]} globs */
export function matchesAny(file, globs) {
  return globs.some((g) => globToRegExp(g).test(file));
}

// ── Git ───────────────────────────────────────────────────────────────────────

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
}

function lines(text) {
  return text.split('\n').map((l) => l.trim()).filter(Boolean);
}

/** Tracked files plus untracked ones that are not ignored, repo-relative. */
export function repoFiles() {
  return [...new Set([...lines(git(['ls-files'])), ...lines(git(['ls-files', '--others', '--exclude-standard']))])]
    .filter((f) => fs.existsSync(path.join(ROOT, f)));
}

/**
 * The ref a change is compared with. PRs land on `development`
 * (product-factory-standard §3.8), so that comes first.
 */
export function resolveBase(explicit) {
  const candidates = explicit ? [explicit] : ['origin/development', 'development', 'origin/main', 'main'];
  for (const ref of candidates) {
    try {
      git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
      return ref;
    } catch {
      // try the next one
    }
  }
  if (explicit) throw new Error(`Base ref "${explicit}" does not exist. Fetch it (git fetch origin ${explicit}) or pass another --base.`);
  return 'HEAD';
}

/**
 * Files this change touches: commits since the merge base with `base`, plus
 * staged, unstaged and untracked work. Deleted files are included: removing a
 * file can break its area too.
 */
export function changedFiles(base) {
  let mergeBase = base;
  try {
    mergeBase = git(['merge-base', base, 'HEAD']).trim();
  } catch {
    // unrelated histories: compare with the ref itself
  }
  return [
    ...new Set([
      ...lines(git(['diff', '--name-only', `${mergeBase}`, '--'])),
      ...lines(git(['ls-files', '--others', '--exclude-standard'])),
    ]),
  ].sort();
}

/** Lines added to a file since the merge base (the `+` side of the diff). */
export function addedLines(base, file) {
  let mergeBase = base;
  try {
    mergeBase = git(['merge-base', base, 'HEAD']).trim();
  } catch {
    // keep the ref
  }
  let tracked = true;
  try {
    git(['cat-file', '-e', `${mergeBase}:${file}`]);
  } catch {
    tracked = false;
  }
  if (!tracked) return fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n');
  return git(['diff', '-U0', mergeBase, '--', file])
    .split('\n')
    .filter((l) => l.startsWith('+') && !l.startsWith('+++'))
    .map((l) => l.slice(1));
}

// ── Areas, journeys and selection ─────────────────────────────────────────────

/**
 * Which product areas a set of changed files touches, and whether any of them
 * is "wide" (can break anything, so the run escalates to the full suites).
 * Test and tooling paths map to the quality-rails area like any other path.
 */
export function inferAreas(files, registry) {
  const areas = new Set();
  const wide = [];
  const unmatched = [];
  for (const file of files) {
    let hit = false;
    for (const [tag, area] of Object.entries(registry.areas)) {
      if (matchesAny(file, area.paths)) {
        areas.add(tag);
        hit = true;
      }
    }
    if (matchesAny(file, registry.wide)) {
      wide.push(file);
      hit = true;
    }
    if (!hit) unmatched.push(file);
  }
  return { areas: [...areas].sort(), wide, unmatched };
}

/** The journey tags whose steps a set of test-id prefixes covers. */
export function journeysFor(prefixes, registry) {
  const set = new Set(prefixes);
  return Object.entries(registry.journeys)
    .filter(([, j]) => j.specPrefixes.some((p) => set.has(p)))
    .map(([tag]) => tag)
    .sort();
}

/** Vitest files for a set of area tags, repo-relative, sorted. */
export function unitFilesFor(areaTags, registry, files = repoFiles()) {
  const globs = areaTags.flatMap((t) => registry.areas[t]?.unit ?? []);
  return files.filter((f) => isUnitTestFile(f) && matchesAny(f, globs)).sort();
}

/** A vitest file in the default run (not the load test, not a Playwright spec). */
export function isUnitTestFile(file) {
  return /\.test\.tsx?$/.test(file) && !file.startsWith('tests/') && !file.startsWith('test/load/');
}

// ── Suites and specs ──────────────────────────────────────────────────────────

/** Suite folder names under tests/features (with at least one spec), sorted. */
export function suiteNames(featuresDir = FEATURES_DIR) {
  return fs
    .readdirSync(featuresDir, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .filter((name) => specFiles(path.join(featuresDir, name)).length > 0)
    .sort();
}

/** `*.spec.js` files under a folder, absolute, sorted. */
export function specFiles(dir) {
  const found = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...specFiles(full));
    else if (entry.name.endsWith('.spec.js')) found.push(full);
  }
  return found.sort();
}

export function readSuiteJson(dir) {
  const file = path.join(dir, SUITE_FILE);
  if (!fs.existsSync(file)) return {};
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** Writes suite.json keeping its other settings, one line when it fits, like the existing files. */
export function writeSuiteJson(dir, settings) {
  const oneLine = JSON.stringify(settings).replace(/^\{/, '{ ').replace(/\}$/, ' }').replace(/,"/g, ', "').replace(/":/g, '": ');
  const text = oneLine.length <= 100 ? oneLine : JSON.stringify(settings, null, 2);
  fs.writeFileSync(path.join(dir, SUITE_FILE), `${text}\n`);
}

/**
 * The tests a spec declares outside comments: their title, id and line.
 * Commented-out tests (`// test(...)`) are not tests.
 * @param {string} source
 */
export function activeTests(source) {
  const tests = [];
  source.split('\n').forEach((line, index) => {
    const m = line.match(/^\s*test(?:\.(?:only|skip|fixme|fail|slow))?\(\s*(['"`])((?:\\.|(?!\1).)*)\1/);
    if (!m) return;
    const id = m[2].match(TEST_ID);
    tests.push({ line: index + 1, title: m[2], id: id ? `${id[1]}-${id[2]}` : null, prefix: id ? id[1] : null });
  });
  return tests;
}

/** Tags written in a title (`... @smoke`). */
export function titleTags(title) {
  return [...title.matchAll(TITLE_TAG)].map((m) => m[1]);
}

/** The strings inside a `tag:` value: `'@a'` or `['@a', '@b']`. */
function parseTagValue(value) {
  return [...value.matchAll(/(['"`])(@[^'"`]+)\1/g)].map((m) => m[2]);
}

const formatTags = (tags) => `[${tags.map((t) => `'${t}'`).join(', ')}]`;

/** A top-level describe: `test.describe('Title', [{ ...details }, ]() => {` at column 0. */
const DESCRIBE =
  /^(test\.describe(?:\.(?:serial|parallel|only|skip|fixme))?\(\s*(['"`])((?:\\.|(?!\2).)*)\2)\s*,\s*(?:(\{[^\n]*?\})\s*,\s*)?(?=(?:async\s*)?\(\s*\)\s*=>)/gm;
/** A single test declaration (not describe, step or use). */
const TEST_CALL = String.raw`^(\s*test(?:\.(?:only|skip|fixme|fail|slow))?\(\s*(['"\x60])((?:\\.|(?!\2).)*)\2\s*,\s*)`;

/** The top-level describes of a spec, with the tags each one carries. */
export function topLevelDescribes(source) {
  return [...source.matchAll(DESCRIBE)].map((m) => {
    const details = m[4] ?? null;
    const tagValue = details?.match(/\btag\s*:\s*(\[[^\]]*\]|(['"`])[^'"`]*\2)/);
    return { head: m[1], title: m[3], index: m.index, text: m[0], details, tags: tagValue ? parseTagValue(tagValue[1]) : [] };
  });
}

/** Tags in `{ tag: ... }` details on single tests. */
export function testDetailTags(source) {
  const found = [];
  for (const m of source.matchAll(new RegExp(`${TEST_CALL}(\\{[^\\n]*?\\})\\s*,`, 'gm'))) {
    const tagValue = m[4].match(/\btag\s*:\s*(\[[^\]]*\]|(['"`])[^'"`]*\2)/);
    if (tagValue) found.push(...parseTagValue(tagValue[1]));
  }
  return found;
}

/** Put `tags` into a details object literal (or make one). */
function withTags(details, tags) {
  if (!details) return `{ tag: ${formatTags(tags)} }`;
  if (/\btag\s*:/.test(details)) {
    return details.replace(/\btag\s*:\s*(\[[^\]]*\]|(['"`])[^'"`]*\2)/, `tag: ${formatTags(tags)}`);
  }
  return details.replace(/^\{\s*/, `{ tag: ${formatTags(tags)}, `);
}

/**
 * The tags a spec's top-level describe should carry:
 *   1. `@regression` (or `@always` for the always-run teardown),
 *   2. the suite's own tags from suite.json (its product areas),
 *   3. the journeys its test ids cover (registry journeys[].specPrefixes),
 *   4. any other tag already on the describe, as written.
 */
export function desiredDescribeTags({ infra, suiteTags, prefixes, existing, registry }) {
  const base = infra ? ['@always'] : ['@regression'];
  const journeys = infra ? [] : journeysFor(prefixes, registry);
  const areas = suiteTags.filter((t) => t.startsWith('@area-')).sort();
  const otherSuite = suiteTags.filter((t) => !t.startsWith('@area-'));
  const kept = existing.filter((t) => !MANAGED(t));
  return [...new Set([...base, ...areas, ...otherSuite, ...journeys, ...kept])];
}

/**
 * Rewrites the tags of every top-level describe. Returns the new source and
 * whether anything changed. `problems` names what could not be done.
 */
export function rewriteDescribeTags(source, tagsFor) {
  const describes = topLevelDescribes(source);
  if (describes.length === 0) return { source, changed: false, problems: ['no top-level test.describe(...) to carry the tags'] };
  let out = '';
  let last = 0;
  for (const d of describes) {
    const tags = tagsFor(d);
    const replacement = `${d.head}, ${withTags(d.details, tags)}, `;
    out += source.slice(last, d.index) + replacement;
    last = d.index + d.text.length;
  }
  out += source.slice(last);
  return { source: out, changed: out !== source, problems: [] };
}

/**
 * Adds a ticket tag to the named tests. Only a declaration whose title and
 * callback (or details) start on the same line is rewritten; the rest are
 * returned so the caller can say "add it by hand".
 */
export function addTagToTests(source, titles, tag) {
  const wanted = new Set(titles);
  const missed = new Set(titles);
  const out = source
    .split('\n')
    .map((line) => {
      const m = line.match(new RegExp(`${TEST_CALL}(\\{[^\\n]*?\\}\\s*,\\s*)?(?=(?:async\\s*)?\\()`));
      if (!m || !wanted.has(m[3])) return line;
      missed.delete(m[3]);
      const details = m[4]?.replace(/\s*,\s*$/, '') ?? null;
      const current = details?.match(/\btag\s*:\s*(\[[^\]]*\]|(['"`])[^'"`]*\2)/);
      const tags = [...new Set([...(current ? parseTagValue(current[1]) : []), tag])];
      return `${m[1]}${withTags(details, tags)}, ${line.slice(m[0].length)}`;
    })
    .join('\n');
  return { source: out, missed: [...missed] };
}

/** Repo-relative path with forward slashes. */
export function rel(file) {
  return path.relative(ROOT, file).split(path.sep).join('/');
}
