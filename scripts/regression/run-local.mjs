#!/usr/bin/env node
// @ts-check

/**
 * Runs the regression checks for the change in this checkout, on this machine,
 * against a fresh build: the same server, accounts and switches as the
 * "e2e (PR build)" check, without pushing.
 *
 *   npm run regression:local                    tier "affected" (the default)
 *   npm run regression:local -- --plan          print what would run, run nothing
 *   npm run regression:local -- --tier smoke    the quick loop while you work
 *   npm run regression:local -- --tier full     everything the PR build runs
 *
 * Tiers
 *   smoke     static gates · the unit tests this change edits · e2e @smoke
 *   affected  static gates · unit tests of the product areas this change
 *             touches · e2e @smoke + those areas' suites. A change to a "wide"
 *             path (registry.json) escalates to full.
 *   full      static gates · `npm test` · the whole e2e suite
 *
 * Selection (adds to the tier)
 *   --base <ref>        compare with this ref (default origin/development)
 *   --area <slug>       add a product area, e.g. boards-and-tasks (repeatable)
 *   --journey <slug>    add a journey, e.g. reviewer (repeatable)
 *   --ticket <PO-1234>  add the tests tagged @po-1234
 *   --grep <regex>      add any Playwright grep
 *
 * Steps
 *   --skip-static --skip-unit --skip-build --skip-e2e
 *   --headed            show the browser
 *   --repeat <n>        run each selected e2e test n times (flakiness check)
 *   --keep-server       leave the server up at the end and print its URL
 *
 * Every e2e run is on a new server with a fresh database, so the run never
 * touches nest-dev or your own data. The summary is written to
 * tests/test-results/regression-local/summary.md (gitignored): paste it into
 * the PR as evidence.
 */

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import yaml from 'js-yaml';
import {
  ROOT,
  changedFiles,
  inferAreas,
  isUnitTestFile,
  loadRegistry,
  normalizeTag,
  readSuiteJson,
  rel,
  resolveBase,
  specFiles,
  suiteNames,
  FEATURES_DIR,
  INFRA_SUITE,
  unitFilesFor,
} from './lib.mjs';
import { normalizeTicket } from './tag.mjs';

const OUT_DIR = path.join(ROOT, 'tests', 'test-results', 'regression-local');
const PR_BUILD_WORKFLOW = path.join(ROOT, '.github', 'workflows', 'e2e-pr-build.yml');
const TIERS = ['smoke', 'affected', 'full'];
const log = (msg = '') => console.log(`[regression] ${msg}`);

// ── Plan ──────────────────────────────────────────────────────────────────────

/**
 * Suites whose specs import a changed e2e helper (page object or REST helper),
 * found by the helper's file name in the spec source.
 */
function suitesUsingHelpers(changed) {
  const helpers = changed
    .filter((f) => /^tests\/src\/(lib|page_factory)\//.test(f))
    .map((f) => path.basename(f));
  if (!helpers.length) return [];
  return suiteNames().filter((suite) =>
    specFiles(path.join(FEATURES_DIR, suite)).some((spec) => {
      const source = fs.readFileSync(spec, 'utf8');
      return helpers.some((h) => source.includes(`/${h}'`) || source.includes(`/${h}"`));
    }),
  );
}

/** CI and tooling: its unit tests run when it changes, but no e2e suite carries its tag. */
const QUALITY_RAILS = '@area-quality-rails-e2e-and-ci';

/**
 * What to run for this change. Pure apart from reading git and the files.
 * @param {{ tier?: string, base?: string | null, areas?: string[], journeys?: string[],
 *           ticket?: string | null, grep?: string | null, changed?: string[] }} options
 */
export function plan(options = {}) {
  const registry = loadRegistry();
  const requested = options.tier ?? 'affected';
  if (!TIERS.includes(requested)) throw new Error(`--tier must be one of ${TIERS.join(', ')}`);
  const base = options.changed ? options.base ?? 'given' : resolveBase(options.base ?? undefined);
  const changed = options.changed ?? changedFiles(base);
  const inferred = inferAreas(changed, registry);

  const extraAreas = (options.areas ?? []).map((a) => normalizeTag(a, 'area'));
  const journeys = (options.journeys ?? []).map((j) => normalizeTag(j, 'journey'));
  for (const t of extraAreas) if (!registry.areas[t]) throw new Error(`unknown area ${t}. Areas: ${Object.keys(registry.areas).join(', ')}`);
  for (const t of journeys) if (!registry.journeys[t]) throw new Error(`unknown journey ${t}. Journeys: ${Object.keys(registry.journeys).join(', ')}`);
  const ticket = options.ticket ? normalizeTicket(options.ticket) : null;

  const tier = requested === 'affected' && inferred.wide.length ? 'full' : requested;
  const escalatedBy = tier !== requested ? inferred.wide : [];

  // Suites this change edits directly (a spec or suite.json) or through a helper.
  const touchedSuites = new Set([
    ...changed.map((f) => f.match(/^tests\/features\/([^/]+)\//)?.[1]).filter((s) => s && s !== INFRA_SUITE),
    ...suitesUsingHelpers(changed),
  ]);
  const suiteAreas = [...touchedSuites].flatMap((s) =>
    fs.existsSync(path.join(FEATURES_DIR, s)) ? (readSuiteJson(path.join(FEATURES_DIR, s)).tags ?? []).filter((t) => t.startsWith('@area-')) : [],
  );
  const areas = [...new Set([...inferred.areas, ...extraAreas, ...suiteAreas])].sort();
  // Quality rails owns the e2e harness and CI. No e2e suite carries its tag, so it
  // selects unit tests (its `unit` globs) and nothing in the e2e grep.
  const e2eAreas = areas.filter((a) => a !== QUALITY_RAILS);

  const changedUnit = changed.filter((f) => isUnitTestFile(f) && fs.existsSync(path.join(ROOT, f)));
  /** @type {{ mode: 'all' } | { mode: 'files', files: string[] }} */
  let unit;
  if (tier === 'full') unit = { mode: 'all' };
  else if (tier === 'smoke') unit = { mode: 'files', files: changedUnit };
  else unit = { mode: 'files', files: [...new Set([...changedUnit, ...unitFilesFor(areas, registry)])].sort() };

  /** @type {string[] | null} null: the whole suite */
  let grep = null;
  if (tier !== 'full') {
    const selectors = ['@smoke', ...(tier === 'affected' ? e2eAreas : extraAreas.filter((a) => a !== QUALITY_RAILS)), ...journeys];
    if (ticket) selectors.push(ticket);
    if (options.grep) selectors.push(options.grep);
    grep = [...new Set(selectors)];
  }

  return {
    requestedTier: requested,
    tier,
    base,
    changed,
    escalatedBy,
    areas,
    journeys,
    ticket,
    unmatched: inferred.unmatched,
    touchedSuites: [...touchedSuites].sort(),
    unit,
    grep,
    /** The Playwright --grep: the selection plus @always, which keeps the teardown. */
    grepPattern: grep ? [...grep, '@always'].map((s) => `(?:${s})`).join('|') : null,
  };
}

// ── Environment: the PR build's, on free ports ────────────────────────────────

/**
 * The e2e environment of the "e2e (PR build)" workflow: its throwaway
 * accounts and every CN_EXPECT_* switch, read from the workflow so a local
 * run can never drift from CI.
 */
export function prBuildEnv(workflowFile = PR_BUILD_WORKFLOW) {
  const workflow = /** @type {any} */ (yaml.load(fs.readFileSync(workflowFile, 'utf8')));
  const job = Object.values(workflow.jobs).find((j) => j?.env?.TEST_ACCOUNT1_USER);
  if (!job) throw new Error(`${rel(workflowFile)} has no job with TEST_ACCOUNT1_USER in its env`);
  return Object.fromEntries(Object.entries(job.env).map(([k, v]) => [k, String(v)]));
}

function portFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    // No host: bind like the server does (:: and 0.0.0.0). A 127.0.0.1 check
    // passes on Windows while another process holds the port on ::.
    srv.listen(port);
  });
}

async function freePort(preferred, taken = new Set()) {
  if (!taken.has(preferred) && (await portFree(preferred))) return preferred;
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = /** @type {net.AddressInfo} */ (srv.address());
      srv.close(() => resolve(port));
    });
  });
}

async function e2eEnv() {
  const env = prBuildEnv();
  const taken = new Set();
  const port = await freePort(3838, taken);
  taken.add(port);
  const licensePort = await freePort(4010, taken);
  taken.add(licensePort);
  const smtpPort = await freePort(4025, taken);
  return {
    ...process.env,
    ...env,
    BASE_URL: `http://localhost:${port}`,
    E2E_SERVER_PORT: String(port),
    E2E_LICENSE_PORT: String(licensePort),
    E2E_SMTP_PORT: String(smtpPort),
    // A personal tests/.env file (nest-dev accounts, PromptOwl sign-in) must not leak in.
    ENV: 'regression-local',
    TEST_ACCOUNT1_METHOD: 'manual',
    TEST_ACCOUNT2_METHOD: 'manual',
  };
}

// ── Steps ─────────────────────────────────────────────────────────────────────

function run(cmd, args, opts = {}) {
  const started = Date.now();
  const res = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', ...opts });
  if (res.error) log(`${cmd} did not start: ${res.error.message}`);
  return { ok: res.status === 0, seconds: Math.round((Date.now() - started) / 1000), code: res.status };
}

// Windows refuses to spawn npm.cmd without a shell (CVE-2024-27980), and a shell
// would split grep patterns such as a|b, so run npm's own CLI with node there.
const NPM = process.platform === 'win32'
  ? [process.execPath, [process.env.npm_execpath || path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js')]]
  : ['npm', []];

function npm(args, opts) {
  return run(NPM[0], [...NPM[1], ...args], opts);
}

function npx(args, opts) {
  return npm(['exec', '--', ...args], opts);
}

/** Stop a process and its children; on Windows a signal skips the launcher's cleanup. */
function killTree(child, signal) {
  if (process.platform === 'win32') spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore' });
  else child.kill(signal);
}

/** Start the PR-build launcher, wait for it, run `body`, always stop it. */
async function withServer(env, keep, body) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const logFile = path.join(OUT_DIR, 'e2e-server.log');
  const out = fs.openSync(logFile, 'w');
  const server = spawn(process.execPath, ['tests/e2e-server/start.mjs'], { cwd: ROOT, env, stdio: ['ignore', out, out] });
  const stop = () =>
    new Promise((resolve) => {
      if (server.exitCode !== null) return resolve(undefined);
      const timer = setTimeout(() => killTree(server, 'SIGKILL'), 10_000);
      server.once('exit', () => {
        clearTimeout(timer);
        resolve(undefined);
      });
      killTree(server, 'SIGTERM');
    });
  const onSignal = async () => {
    await stop();
    process.exit(130);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    const ready = run(process.execPath, ['tests/e2e-server/start.mjs', 'wait'], { env });
    if (!ready.ok) {
      log(`the server did not start. Its log: ${rel(logFile)}`);
      return { ok: false, seconds: ready.seconds };
    }
    log(`server under test: ${env.BASE_URL} (fresh database, log ${rel(logFile)})`);
    return await body();
  } finally {
    if (keep) {
      log(`--keep-server: ${env.BASE_URL} stays up (pid ${server.pid}). Stop it with: ${process.platform === 'win32' ? 'taskkill /T /F /PID' : 'kill'} ${server.pid}`);
      server.unref();
    } else {
      await stop();
    }
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
  }
}

/** Sessions saved against an earlier server are invalid on a fresh one (tests/README.md). */
function clearSavedSessions() {
  const dir = path.join(ROOT, 'tests', 'src', 'cookies_storage');
  if (!fs.existsSync(dir)) return;
  for (const f of fs.readdirSync(dir)) if (f.endsWith('.json')) fs.rmSync(path.join(dir, f));
}

/** How many e2e tests a grep selects (setup, sweep and teardown included). */
function countE2e(env, grepPattern) {
  const args = ['playwright', 'test', '--project=test-suite', '--list', '--reporter=list'];
  if (grepPattern) args.push('--grep', grepPattern);
  const res = spawnSync(NPM[0], [...NPM[1], 'exec', '--', ...args], { cwd: ROOT, env, encoding: 'utf8' });
  return res.stdout?.match(/Total: (\d+) tests? in (\d+) files?/)?.[1] ?? '?';
}

// ── Report ────────────────────────────────────────────────────────────────────

function describePlan(p, e2eCount) {
  const unitLine =
    p.unit.mode === 'all' ? 'all (npm test)' : p.unit.files.length ? `${p.unit.files.length} file(s)` : 'none selected';
  const linesOut = [
    `base:      ${p.base} (${p.changed.length} changed file(s))`,
    `tier:      ${p.tier}${p.escalatedBy.length ? ` (escalated from ${p.requestedTier}: wide path ${p.escalatedBy.slice(0, 3).join(', ')}${p.escalatedBy.length > 3 ? ', …' : ''})` : ''}`,
    `areas:     ${p.areas.join(', ') || 'none'}${p.tier === 'smoke' && p.areas.length ? ' (touched; the smoke tier runs only @smoke and any --area other than the quality rails)' : ''}`,
    p.journeys.length ? `journeys:  ${p.journeys.join(', ')}` : null,
    p.ticket ? `ticket:    ${p.ticket}` : null,
    `unit:      ${unitLine}`,
    `e2e:       ${p.grep ? `--grep "${p.grepPattern}"` : 'the whole suite'}${e2eCount ? ` (${e2eCount} tests incl. setup and teardown)` : ''}`,
  ];
  return linesOut.filter(Boolean);
}

function writeSummary(p, steps, planLines) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const icon = { passed: '✅', failed: '❌', skipped: '⚪' };
  const head = (() => {
    try {
      return spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).stdout.trim();
    } catch {
      return '?';
    }
  })();
  const md = [
    `## Local regression run`,
    ``,
    `Head \`${head}\` · \`npm run regression:local -- --tier ${p.requestedTier}\``,
    ``,
    '```',
    ...planLines,
    '```',
    ``,
    `| Step | Result | Time |`,
    `|---|---|---|`,
    ...steps.map((s) => `| ${s.name} | ${icon[s.status]} ${s.status}${s.detail ? ` (${s.detail})` : ''} | ${s.seconds ?? 0}s |`),
    ``,
  ].join('\n');
  fs.writeFileSync(path.join(OUT_DIR, 'summary.md'), md);
  fs.writeFileSync(path.join(OUT_DIR, 'summary.json'), JSON.stringify({ plan: p, steps }, null, 2));
  return md;
}

// ── CLI ───────────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const args = { tier: 'affected', base: null, areas: [], journeys: [], ticket: null, grep: null, plan: false, skip: new Set(), headed: false, keepServer: false, repeat: 1 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (argv[i + 1] === undefined) throw new Error(`${a} needs a value`);
      return argv[++i];
    };
    if (a === '--tier') args.tier = next();
    else if (a === '--base') args.base = next();
    else if (a === '--area') args.areas.push(next());
    else if (a === '--journey') args.journeys.push(next());
    else if (a === '--ticket') args.ticket = next();
    else if (a === '--grep') args.grep = next();
    else if (a === '--plan') args.plan = true;
    else if (/^--skip-(static|unit|build|e2e)$/.test(a)) args.skip.add(a.slice(7));
    else if (a === '--headed') args.headed = true;
    else if (a === '--keep-server') args.keepServer = true;
    else if (a === '--repeat') {
      args.repeat = Number(next());
      if (!Number.isInteger(args.repeat) || args.repeat < 1 || args.repeat > 20) throw new Error('--repeat takes a whole number from 1 to 20');
    }
    else if (a === '--help' || a === '-h') args.help = true;
    else throw new Error(`Unknown option ${a}. See --help.`);
  }
  return args;
}

async function main() {
  let args;
  let p;
  try {
    args = parseArgs(process.argv.slice(2));
    if (args.help) {
      console.log(fs.readFileSync(new URL(import.meta.url), 'utf8').split('*/')[0].replace(/^[\s\S]*?\/\*\*/, ''));
      return;
    }
    p = plan(args);
  } catch (err) {
    console.error(`[regression] ${err.message}`);
    process.exit(2);
  }

  const env = await e2eEnv();
  const e2eCount = args.skip.has('e2e') ? null : countE2e(env, p.grepPattern);
  const planLines = describePlan(p, e2eCount);
  log('plan');
  for (const l of planLines) log(`  ${l}`);
  if (args.plan) return;

  /** @type {Array<{ name: string, status: 'passed' | 'failed' | 'skipped', seconds?: number, detail?: string }>} */
  const steps = [];
  const step = (name, result, detail) => {
    steps.push({ name, status: result.ok ? 'passed' : 'failed', seconds: result.seconds, detail });
    log(`${result.ok ? 'PASS' : 'FAIL'} ${name} (${result.seconds}s)`);
  };
  const skip = (name, detail) => steps.push({ name, status: 'skipped', detail });

  // 1. Static gates: cheap, and they fail fast.
  if (args.skip.has('static')) skip('static gates', '--skip-static');
  else {
    log('static: regression tags, MCP schema guard, typecheck');
    step('regression tags', run(process.execPath, ['scripts/regression/tag.mjs', '--check']));
    step('MCP schema guard', npm(['run', '--silent', 'lint:mcp-schemas']));
    step('typecheck', npm(['run', '--silent', 'typecheck']));
  }

  // 2. Unit and API tests (vitest).
  if (args.skip.has('unit')) skip('unit tests', '--skip-unit');
  else if (p.unit.mode === 'all') step('unit tests (all)', npm(['test']));
  else if (p.unit.files.length === 0) skip('unit tests', 'none selected for this change');
  else step(`unit tests (${p.unit.files.length} files)`, npx(['vitest', 'run', ...p.unit.files]));

  // 3. Build, then the e2e simulation on a fresh server.
  if (args.skip.has('e2e')) skip('e2e', '--skip-e2e');
  else {
    if (args.skip.has('build')) {
      if (!fs.existsSync(path.join(ROOT, 'dist', 'index.js'))) {
        console.error('[regression] --skip-build, but dist/index.js does not exist. Run npm run build first.');
        process.exit(2);
      }
      skip('build', '--skip-build');
    } else {
      step('build', npm(['run', '--silent', 'build']));
    }
    if (steps.some((s) => s.name === 'build' && s.status === 'failed')) skip('e2e', 'the build failed');
    else {
      clearSavedSessions();
      const result = await withServer(env, args.keepServer, async () => {
        const pwArgs = ['playwright', 'test', '--project=test-suite'];
        if (p.grepPattern) pwArgs.push('--grep', p.grepPattern);
        if (args.headed) pwArgs.push('--headed');
        if (args.repeat > 1) pwArgs.push('--repeat-each', String(args.repeat));
        return npx(pwArgs, { env });
      });
      step(`e2e (${p.grep ? `${e2eCount} tests` : 'whole suite'}${args.repeat > 1 ? `, each feature test × ${args.repeat}` : ''})`, result, result.ok ? undefined : 'report: tests/test-results/html/index.html');
    }
  }

  const md = writeSummary(p, steps, planLines);
  console.log(`\n${md}`);
  log(`summary: ${rel(path.join(OUT_DIR, 'summary.md'))}`);
  process.exit(steps.some((s) => s.status === 'failed') ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
