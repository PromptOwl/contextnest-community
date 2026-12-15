#!/usr/bin/env node
// @ts-check

/**
 * Adds and checks the regression tags on the e2e suites.
 *
 *   npm run regression:tag                       write the tags
 *   npm run regression:tag -- --check            check only (CI guard, exit 1 on a problem)
 *   npm run regression:tag -- --ticket PO-1234   also tag the tests this branch adds with @po-1234
 *   npm run regression:tag -- --suite boards --area boards-and-tasks
 *                                                set a suite's product area by hand
 *
 * What it writes
 *   - tests/features/<suite>/suite.json "tags": the suite's product areas
 *     (@area-*). A new suite without them gets the areas of the source files
 *     this branch changes (tests/regression/registry.json "paths").
 *   - The `{ tag: [...] }` of each spec's top-level test.describe: @regression,
 *     the suite's areas, and the journeys its test ids cover (registry
 *     "journeys"). Every test in the describe inherits them, so
 *     `npx playwright test --grep @area-boards-and-tasks` selects the suite and
 *     the HTML report can filter on them. global-cleanup gets @always.
 *   - With --ticket: `{ tag: ['@po-1234'] }` on each test added since --base.
 *
 * What it checks: every tag is in the registry, every suite has a product
 * area, every active test title starts with an id (CN-AREA-001), every spec
 * has a top-level describe, and the written tags are up to date.
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  FEATURES_DIR,
  ROOT,
  INFRA_SUITE,
  activeTests,
  addTagToTests,
  addedLines,
  changedFiles,
  desiredDescribeTags,
  globToRegExp,
  inferAreas,
  isKnownTag,
  loadRegistry,
  normalizeTag,
  readSuiteJson,
  rel,
  repoFiles,
  resolveBase,
  rewriteDescribeTags,
  specFiles,
  suiteNames,
  testDetailTags,
  titleTags,
  topLevelDescribes,
  writeSuiteJson,
} from './lib.mjs';

/** Paths that say nothing about a suite's product area when inferring one. */
const NOT_PRODUCT = [/^tests\//, /^\.claude\//, /^\.github\//, /^docs\//, /^scripts\//, /\.md$/];

/**
 * Problems with the registry itself: a glob that matches no file is a stale
 * rule, and a journey with no spec prefix selects nothing.
 * @param {ReturnType<typeof loadRegistry>} registry
 */
export function checkRegistry(registry, files = repoFiles()) {
  const problems = [];
  const matchesSome = (glob) => {
    const re = globToRegExp(glob);
    return files.some((f) => re.test(f));
  };
  for (const [tag, area] of Object.entries(registry.areas)) {
    if (!/^@area-[a-z0-9-]+$/.test(tag)) problems.push(`registry: "${tag}" is not an @area-<slug> tag`);
    if (!area.title) problems.push(`registry: ${tag} has no title`);
    for (const key of ['paths', 'unit']) {
      if (!Array.isArray(area[key]) || area[key].length === 0) problems.push(`registry: ${tag} has no ${key}`);
      for (const glob of area[key] ?? []) {
        if (!matchesSome(glob)) problems.push(`registry: ${tag} ${key} glob "${glob}" matches no file`);
      }
    }
  }
  for (const [tag, journey] of Object.entries(registry.journeys)) {
    if (!/^@journey-[a-z0-9-]+$/.test(tag)) problems.push(`registry: "${tag}" is not a @journey-<slug> tag`);
    if (!journey.specPrefixes?.length) problems.push(`registry: ${tag} has no specPrefixes`);
  }
  for (const glob of registry.wide) {
    if (!matchesSome(glob)) problems.push(`registry: wide glob "${glob}" matches no file`);
  }
  return problems;
}

/**
 * Walk the suites; check, and with `write`, fix their tags.
 * @param {{ write?: boolean, ticket?: string | null, base?: string | null,
 *           setAreas?: Record<string, string[]>, featuresDir?: string, log?: (msg: string) => void }} [options]
 */
export function analyze(options = {}) {
  const { write = false, ticket = null, setAreas = {}, featuresDir = FEATURES_DIR, log = () => {} } = options;
  const registry = loadRegistry();
  const problems = [];
  const written = [];
  const notes = [];

  /** Changed source files, computed once and only when a suite needs inferring. */
  let inferred = null;
  const inferFromBranch = () => {
    if (inferred) return inferred;
    const base = resolveBase(options.base ?? undefined);
    const files = changedFiles(base).filter((f) => !NOT_PRODUCT.some((re) => re.test(f)));
    inferred = { base, areas: inferAreas(files, registry).areas.filter((a) => a !== '@area-quality-rails-e2e-and-ci') };
    return inferred;
  };

  for (const suite of suiteNames(featuresDir)) {
    const dir = path.join(featuresDir, suite);
    const infra = suite === INFRA_SUITE;
    const settings = readSuiteJson(dir);
    let suiteTags = Array.isArray(settings.tags) ? [...settings.tags] : [];

    if (setAreas[suite]) {
      suiteTags = [...new Set([...setAreas[suite], ...suiteTags.filter((t) => !t.startsWith('@area-'))])];
    }
    if (!infra && !suiteTags.some((t) => t.startsWith('@area-'))) {
      const { base, areas } = write ? inferFromBranch() : { base: '', areas: [] };
      if (areas.length) {
        suiteTags = [...areas, ...suiteTags];
        notes.push(`${suite}: product area inferred from the files changed since ${base}: ${areas.join(', ')}. Trim it in tests/features/${suite}/suite.json if it is too wide.`);
      } else {
        problems.push(
          `${suite}: no product area. Add "tags": ["@area-…"] to tests/features/${suite}/suite.json, ` +
            `or run: npm run regression:tag -- --suite ${suite} --area <slug>. Areas: ${Object.keys(registry.areas).join(', ')}`,
        );
      }
    }
    for (const tag of suiteTags) {
      if (!isKnownTag(tag, registry)) problems.push(`${suite}/suite.json: unknown tag ${tag} (not in tests/regression/registry.json)`);
      if (tag === '@always' && !infra) problems.push(`${suite}/suite.json: @always is only for ${INFRA_SUITE}`);
    }
    if (JSON.stringify(suiteTags) !== JSON.stringify(settings.tags ?? []) && suiteTags.length) {
      if (write) {
        writeSuiteJson(dir, { ...settings, tags: suiteTags });
        written.push(rel(path.join(dir, 'suite.json')));
      } else {
        problems.push(`${suite}/suite.json: tags out of date. Run: npm run regression:tag`);
      }
    }

    for (const file of specFiles(dir)) {
      const name = rel(file);
      const source = fs.readFileSync(file, 'utf8');
      const tests = activeTests(source);

      for (const t of tests) {
        if (!t.id && !infra) problems.push(`${name}:${t.line}: test title must start with an id (CN-AREA-001 …): "${t.title.slice(0, 70)}"`);
        for (const tag of titleTags(t.title)) {
          if (!isKnownTag(tag, registry)) problems.push(`${name}:${t.line}: unknown tag ${tag} in the title`);
        }
      }
      for (const tag of testDetailTags(source)) {
        if (!isKnownTag(tag, registry)) problems.push(`${name}: unknown tag ${tag} on a test`);
      }
      for (const d of topLevelDescribes(source)) {
        for (const tag of d.tags) {
          if (!isKnownTag(tag, registry)) problems.push(`${name}: unknown tag ${tag} on test.describe('${d.title}')`);
        }
      }

      const prefixes = [...new Set(tests.map((t) => t.prefix).filter(Boolean))];
      const result = rewriteDescribeTags(source, (d) =>
        desiredDescribeTags({ infra, suiteTags, prefixes, existing: d.tags, registry }),
      );
      problems.push(...result.problems.map((p) => `${name}: ${p}`));
      if (result.changed) {
        if (write) {
          fs.writeFileSync(file, result.source);
          written.push(name);
        } else {
          problems.push(`${name}: describe tags out of date. Run: npm run regression:tag`);
        }
      }
    }
  }

  if (ticket && write) {
    const tag = normalizeTicket(ticket);
    const base = resolveBase(options.base ?? undefined);
    const specs = changedFiles(base).filter((f) => /^tests\/features\/.+\.spec\.js$/.test(f) && fs.existsSync(path.join(ROOT, f)));
    for (const name of specs) {
      const titles = activeTests(addedLines(base, name).join('\n')).map((t) => t.title);
      if (!titles.length) continue;
      const source = fs.readFileSync(path.join(ROOT, name), 'utf8');
      const { source: next, missed } = addTagToTests(source, titles, tag);
      if (next !== source) {
        fs.writeFileSync(path.join(ROOT, name), next);
        written.push(name);
      }
      for (const title of missed) notes.push(`${name}: add ${tag} by hand to "${title.slice(0, 70)}" (its declaration spans lines)`);
    }
    log(`ticket ${tag}: tagged the tests added since ${base}`);
  }

  return { problems, written: [...new Set(written)], notes };
}

/** `PO-1234`, `po-1234`, `#ticket:po-1234` or `@po-1234` → `@po-1234`. */
export function normalizeTicket(value) {
  const m = String(value).match(/po-?(\d+)/i);
  if (!m) throw new Error(`--ticket wants a PromptOwl ticket id like PO-1234, got "${value}"`);
  return `@po-${m[1]}`;
}

function parseArgs(argv) {
  const args = { check: false, ticket: null, base: null, suite: null, areas: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (argv[i + 1] === undefined) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    if (a === '--check') args.check = true;
    else if (a === '--ticket') args.ticket = next();
    else if (a === '--base') args.base = next();
    else if (a === '--suite') args.suite = next();
    else if (a === '--area') args.areas.push(next());
    else if (a === '--help' || a === '-h') args.help = true;
    else throw new Error(`Unknown option ${a}. See --help.`);
  }
  return args;
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`[regression:tag] ${err.message}`);
    process.exit(2);
  }
  if (args.help) {
    console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('*/')[0].replace(/^[\s\S]*?\/\*\*/, ''));
    return;
  }
  const registry = loadRegistry();
  const setAreas = {};
  if (args.suite || args.areas.length) {
    if (!args.suite || !args.areas.length) {
      console.error('[regression:tag] --suite and --area go together');
      process.exit(2);
    }
    const tags = args.areas.map((a) => normalizeTag(a, 'area'));
    const unknown = tags.filter((t) => !registry.areas[t]);
    if (unknown.length) {
      console.error(`[regression:tag] unknown area ${unknown.join(', ')}. Areas: ${Object.keys(registry.areas).join(', ')}`);
      process.exit(2);
    }
    setAreas[args.suite] = tags;
  }

  const registryProblems = checkRegistry(registry);
  const { problems, written, notes } = analyze({
    write: !args.check,
    ticket: args.ticket,
    base: args.base,
    setAreas,
    log: (m) => console.log(`[regression:tag] ${m}`),
  });
  for (const f of written) console.log(`[regression:tag] wrote ${f}`);
  for (const n of notes) console.log(`[regression:tag] note: ${n}`);
  const all = [...registryProblems, ...problems];
  if (all.length) {
    console.error(`[regression:tag] ${all.length} problem(s):`);
    for (const p of all) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log(`[regression:tag] ${args.check ? 'tags are up to date' : `done (${written.length} file(s) written)`}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
