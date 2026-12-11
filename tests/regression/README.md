# Regression tags and the local regression run

Every e2e test carries tags that say which part of the product it guards, so a run can pick the tests a change could break. The tags are written by a script from one registry, checked in CI, and used by a local runner that tests your checkout end to end on a fresh server.

The development workflow that uses all this is the `dev-workflow` skill (`.claude/skills/dev-workflow/SKILL.md`); the rules for writing the tests themselves are in its `references/regression-tests.md`.

## The tags

| Tag | On | Comes from |
|---|---|---|
| `@regression` | every e2e suite | the tagger, always |
| `@area-<slug>` | every e2e suite | the suite's `suite.json` `tags`: the product areas it covers |
| `@journey-<slug>` | suites whose test ids are journey steps | the tagger, from the ids (`CN-KEYS-…` is a step of the agent journey) |
| `@smoke` | a handful of critical-path tests (at most 15) | written by hand on the test, after review |
| `@always` | `global-cleanup` only | the tagger: it keeps the teardown in every filtered run |
| `@po-<n>` | the tests a ticket added | `npm run regression:tag -- --ticket PO-n` |

The areas and journeys are the Engineering Ops nest's vocabulary: the 15 `#area-*` product areas and the 5 `#journey-*` personas. Do not add a parallel name. Add one to the registry only when the nest has it, and `test/regression-tags.test.ts` will tell you to update its list too.

The tags sit on the top-level `test.describe` of each spec, so every test inside inherits them:

```js
test.describe('API keys', { tag: ['@regression', '@area-keys-connect-and-headless', '@journey-agent'] }, () => {
  test('CN-KEYS-004 a revoked key stops working', { tag: ['@po-1801'] }, async ({ primary_user }) => {
```

Filter on them with `npx playwright test --project=test-suite --grep @area-keys-connect-and-headless`, or in the HTML report's search box.

## The registry

[`registry.json`](registry.json) holds:

- `tiers`: the meaning of `@smoke`, `@regression` and `@always`.
- `areas`: per area, its `paths` (source globs: a change under them selects the area) and its `unit` globs (the vitest files that cover it).
- `journeys`: per persona, the test-id prefixes of its steps (`specPrefixes`).
- `wide`: paths a change to which can break anything (`package.json`, `src/app.ts`, `src/db/**`, auth, the e2e framework, …). A change there makes the local run go full.

When you add a source folder, add it to its area's `paths`. When you add a unit test, name it with the area's word first (`board-column-limits.test.ts`) so an existing `unit` glob picks it up; otherwise add a glob. `npm run regression:check` fails on a glob that matches no file, so a rename that strands a glob is caught.

## The tagger

```bash
npm run regression:tag                         # write the tags
npm run regression:check                       # check only; exit 1 on a problem
npm run regression:tag -- --ticket PO-1801     # also tag the tests this branch adds with @po-1801
npm run regression:tag -- --suite fields --area boards-and-tasks   # set a suite's area by hand
```

It writes each suite's `suite.json` `tags` (a new suite gets the areas of the source files your branch changes, with a note to check them) and each spec's describe tags. It refuses an unknown tag, a suite with no area, `@always` outside `global-cleanup`, a spec with no top-level `test.describe`, and an active test whose title does not start with its id. Run it after you add a suite, a spec or a test; never hand-edit the managed tags (`@regression`, `@area-*`, `@journey-*`, `@always`). Other tags you add to a describe are kept.

`test/regression-tags.test.ts` runs the same check inside `npm test`, so a PR with stale tags fails the unit tests in CI.

## The local run

```bash
npm run regression:plan                        # what would run, and why; runs nothing
npm run regression:local                       # the default tier, "affected"
```

| Tier | Static gates | Unit tests | E2E (fresh server) |
|---|---|---|---|
| `smoke` | yes | the unit test files you changed | `@smoke` |
| `affected` (default) | yes | the files you changed, plus the `unit` globs of the areas you touched | `@smoke` plus the suites of the areas you touched |
| `full` | yes | `npm test` | the whole suite |

"The areas you touched" are found from the files your branch changes compared with `origin/development` (`--base` to change it): source files by the registry `paths`, and e2e specs, `suite.json` files and page objects by the suites that use them. A `wide` path escalates `affected` to `full`.

Add to any tier with `--area <slug>`, `--journey <slug>`, `--ticket PO-n` and `--grep <regex>`. Skip steps with `--skip-static`, `--skip-unit`, `--skip-build` (reuses `dist/`) and `--skip-e2e`. `--headed` shows the browser, `--repeat <n>` runs each selected e2e test n times (setup, sweep and teardown run once), and `--keep-server` leaves the server up afterwards.

The steps, in order:

1. **Static gates**: `regression:check`, `lint:mcp-schemas`, `typecheck`.
2. **Unit tests**: vitest on the selected files.
3. **Build**: `npm run build`.
4. **E2E**: `tests/e2e-server/start.mjs` starts the build on free local ports with a fresh SQLite database, a license stub and a mail sink. The run uses the PR build's settings, read from `.github/workflows/e2e-pr-build.yml`: throwaway `@example.com` accounts and every `CN_EXPECT_*` set to 1, so a feature the build should ship fails instead of skipping. It sets `ENV=regression-local` so your own `tests/.env` is not read. Saved sessions are cleared first, and the server is stopped at the end.

The summary is written to `tests/test-results/regression-local/summary.md` (and `summary.json`). Paste the markdown into the PR as the regression evidence. The HTML report is in `tests/test-results/html/`.

### Why unit tests are picked by area

`vitest --changed` selects about 380 of the 476 test files for a one-line change here, because `createTestApp` imports the whole app. So the runner selects by file name instead: the tests you edited, plus the `unit` globs of the areas you touched. The `full` tier, and CI, still run everything.

## The journeys suite

`tests/features/journeys/` holds the whole-app journeys: specs that cross several areas the way a person and an agent really use the product. `golden_path.spec.js` (`CN-JRNY-001`, `@smoke`) has an owner create and govern a nest, invite a member, the member connect an agent over MCP with an API key, the agent propose a change, the owner approve it in My Work, the agent read the approved version, a stranger read it on a public link, and the activity trace record the agent's calls. Every local run includes it, because it is `@smoke`.

Add a journey spec when a ticket's outcome only shows across areas. Keep each one to a story a person would tell, set up with the REST helpers, and act through the UI and MCP.

## Filtered runs and the teardown

Playwright's `--grep` filters the whole `test-suite` chain: every suite project, and the teardown project too, which would drop the teardown from a filtered run. The `global-cleanup` describes carry `@always`, and the runner always adds `|@always` to its grep, so the teardown is kept.

The teardown is attached to the `orphan-sweep` project (`playwright.config.js`), not to the last suite. Playwright runs a project's teardown after every project that depends on it, directly or not, has finished. Every suite depends on the sweep, so the teardown runs last whichever suites a filter keeps. When it hung off the last suite, a filter that emptied that suite made the teardown run first, and even in a full run the teardown could start while an earlier, independent suite was still running.

## Adding to the pack

1. Write the test in the suite of the area it guards. Title: `CN-<AREA>-NNN EX-n <what the user sees>`.
2. `npm run regression:tag -- --ticket PO-n`, then `npm run regression:check`.
3. `npm run regression:local -- --tier smoke --ticket PO-n --repeat 3` to see it pass three times in a row.
4. Propose `@smoke` in the PR only for a critical-path test, and take another off if there are already 15.
