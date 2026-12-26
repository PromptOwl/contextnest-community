# ContextNest Community — Playwright E2E Tests

End-to-end browser tests for the ContextNest Community server, built on the same automation framework as PromptOwl (TheOwl): role-based stored sessions, page-object model, a file-backed entity registry with orphan sweeping, and an ordered test-suite chain with an always-run teardown.

## Layout

```
playwright.config.js          Projects, reporters (suites are discovered)
tests/
├── env.template              Copy into tests/.env/.local (or .dev) and fill in
├── .env/                     Environment files (gitignored)
├── TEST_IDS.md               data-testid reference
├── fixtures/                 Static test files (uploads etc.)
├── features/                 Spec files, one folder per functional area
│   ├── auth/                 (optional suite.json per folder, see below)
│   ├── journeys/             Whole-app journeys across areas (golden path)
│   └── global-cleanup/       Orphan sweeper + always-run teardown
├── regression/               Regression tag registry (areas, journeys)
└── src/
    ├── lib/                  base_test (fixtures), roles, entity_registry,
    │                         cleanup_manager
    ├── helper/
    │   ├── logger/           Winston logger
    │   ├── utility/          CommonFunction helpers (AUTO_ name generator, …)
    │   └── setup/            environment_setup (auth), global_teardown
    ├── page_factory/         Page object model, one folder per area
    │   ├── auth/             login_page
    │   └── app/              app_shell_page, nests_page
    ├── reporter/             clean-reporter (compact console output)
    └── cookies_storage/      Stored sessions + entity registry (gitignored)
```

## Setup

1. Install dependencies and the browser:

   ```bash
   npm install
   npx playwright install chromium
   ```

2. Create an environment file:

   ```bash
   mkdir -p tests/.env
   cp tests/env.template tests/.env/.local
   # edit tests/.env/.local — BASE_URL + TEST_ACCOUNT1_* credentials
   ```

   The server under test must run in KEY auth mode with the test account registered (self-register on an open server, or an admin invite).

3. Start the server (for local runs): `npm run dev` or `npm start`.

## Running

The quickest way to run what your change could break, against a fresh build of your checkout, is the local regression run (see [Regression tags](#regression-tags-and-the-local-run)):

```bash
npm run regression:local             # static gates, unit tests and e2e for the areas you touched
npm run regression:local -- --tier full
```

The commands below run the suite against the server in your `tests/.env` file.

```bash
# Full ordered suite (auth setup → orphan sweep → tests → teardown)
npm run test:playwright

# Same, explicit
npx playwright test --project=test-suite

# One suite standalone (auth setup still runs first)
npx playwright test --project=auth

# Different environment file
ENV=dev npx playwright test --project=test-suite

# Headed / debug
npx playwright test --project=test-suite --headed
PLAYWRIGHT_SLOW_MO=500 npx playwright test --project=auth --headed
```

Reports land in `tests/test-results/` (HTML report at `tests/test-results/html/index.html`).

## How it works

- **setup-auth** logs each configured role in through the UI once and stores the session (`cnst_session` cookie) in `tests/src/cookies_storage/<alias>.json`. Later runs reuse the stored session while the cookie is valid.
- **Role fixtures** (`primary_user`, `secondary_user`) from `tests/src/lib/base_test.js` open a pre-authenticated context lazily: `await primary_user.initialize()` then `primary_user.page` / `primary_user.nestsPage` etc.
- **Entity registry**: every entity a test creates must be named with `commonFunction.generateEntityName()` (AUTO_ prefix) and registered via `registerEntity('nests', { id, name })`. The teardown deletes registered entities through the REST API; the pre-run **orphan sweeper** deletes stale registry entries and any AUTO_ nests left by crashed runs.
- **Test chain**: the suites are discovered from `tests/features/` (`tests/src/helper/setup/suite_discovery.js`). Every folder is a suite and every `*.spec.js` in it is one entry in the run.

## Adding a suite

Add a folder under `tests/features/<area>/` with its spec. That is all: the spec joins the full run, and `npx playwright test --project=<area>` runs it alone. Do not edit `playwright.config.js`.

A suite runs serial and independent of the other suites. If yours differs, put a `suite.json` next to the spec:

| Setting | Default | Meaning |
|---|---|---|
| `"mode": "parallel"` | `"serial"` | The tests in each file run at the same time. |
| `"independent": false` | `true` | Wait for the previous suite and stop if it failed. |
| `"enabled": false` | `true` | Leave the suite out of the full run. |
| `"standalone": false` | `true` | No `--project=<area>` shortcut. |
| `"baseURL": "https://…"` | the run's | Run against another server. |
| `"accounts": "own"` | the shared ones | `primary_user` and `secondary_user` are two new people, for a suite about something the server keeps or counts per person (what is unread, a read limit). On the launcher's server only. |
| `"tags": ["@area-…"]` | none | The suite's product areas, for the regression run. Required: `npm run regression:tag` fills it in. It does not change how the suite runs. |

`global-cleanup/` is not a suite: it holds the orphan sweep and the teardown, which the config wires up by hand.

## Writing tests

- Use the page-object model: locators and interactions live in `tests/src/page_factory/`, specs stay declarative.
- Prefer `data-testid` selectors; add missing test IDs to the UI (kebab-case, `{area}-{component}-{element}`) and document them in `tests/TEST_IDS.md`.
- Start every test title with its id, `CN-<AREA>-NNN` (the next free number in the suite), then the example id when the test proves one (`CN-FIELD-019 EX-3 a full column shows its limit`), and keep titles behavior-focused. `npm run regression:check` refuses a title without an id.
- Tag the suite, do not hand-edit tags: run `npm run regression:tag` after adding a suite or a spec (below).
- Never hardcode credentials — everything comes from `tests/.env/`.

## Running against your own build

`tests/e2e-server/start.mjs` starts this checkout's build on localhost with a fresh database, so the suite tests your code and not a deployed server. It needs no secrets.

```bash
npm run build

# The two accounts are created on the fresh server. Pick any values.
export TEST_ACCOUNT1_ALIAS=primary_user  TEST_ACCOUNT1_USER=e2e-admin@example.com   TEST_ACCOUNT1_PW='E2e-local-Admin-1!'
export TEST_ACCOUNT2_ALIAS=secondary_user TEST_ACCOUNT2_USER=e2e-member@example.com TEST_ACCOUNT2_PW='E2e-local-Member-1!'

node tests/e2e-server/start.mjs &          # server on http://localhost:3838
node tests/e2e-server/start.mjs wait       # returns once it is seeded

BASE_URL=http://localhost:3838 npx playwright test --project=test-suite
```

What the launcher sets up:

- The built server (`node dist/index.js`) on a fresh SQLite data folder in the system temp folder, in key auth mode, with the feature switches on (`tests/e2e-server/lib.mjs`).
- The first account as the server admin and the second as an ordinary member, plus three `qa-…@example.com` people in the directory for the collaborator and steward suites.
- The welcome screen closed for both accounts. Someone who owns no nest gets it in place of the nest list, and the second account owns none on a fresh server.
- Idle connections kept open for two minutes (`tests/e2e-server/keep-alive.mjs`). Node's default is five seconds, and an API call that reuses a connection just as the server closes it fails with `ECONNRESET`.
- A license answer served on `127.0.0.1:4010`, so the server runs as a licensed enterprise server without calling PromptOwl. This is for tests only.
- Hootie on the scripted model (`HOOTIE_SCRIPTED_MODEL=true`, `src/hootie/scripted-model.ts`), never a real one, and no key. A server admin stores a message's turns with `POST /hootie/script {"message": "...", "rounds": [{"calls": [{"name": "context_update", "input": {...}}]}, {"text": "Proposed."}]}`. When anyone asks that exact message, each round plays in turn: its tool calls go through the real tool loop, access checks, Confirm card and citations. A round's text may say `{{tool_results}}` to repeat on screen what the tools gave the model, which makes a leak visible. A message with no script gets one plain answer. `tests/features/hootie/` uses it. `E2E_SCRIPTED_MODEL=false` starts the server with no model at all (Hootie's "isn't set up yet" screens). A server with `NODE_ENV=production`, which the Docker image sets, refuses to start with the switch on.

Every launch is a new server, so a session saved by an earlier run is no longer valid and every API call answers 401 "Your session has expired". Delete `tests/src/cookies_storage/*.json` before the next run.

Set `E2E_SERVER_CMD="node --import tsx src/index.ts"` to run from source without building the server (the UI still needs `npm run build:ui`). `E2E_SERVER_PORT`, `E2E_LICENSE_PORT` and `E2E_DATA_ROOT` override the ports and the data folder.

## Regression tags and the local run

Every spec carries Playwright tags, so a run can pick the tests for one part of the product:

```js
test.describe('API keys', { tag: ['@regression', '@area-keys-connect-and-headless', '@journey-agent'] }, () => {
```

- `@area-*`: the product areas the suite covers, from its `suite.json` `tags`.
- `@journey-*`: the personas whose journey crosses the suite, derived from its test ids (`CN-KEYS-…` is the agent's journey).
- `@regression` on every suite; `@smoke` on a handful of critical-path tests; `@always` only on `global-cleanup`, so the teardown runs in every filtered run.
- `@po-<n>` on the tests a ticket added (`npm run regression:tag -- --ticket PO-n`).

`tests/regression/registry.json` holds the tags, the source paths of each area and the test-id prefixes of each journey. `npm run regression:tag` writes the describe tags from it, and `npm run regression:check` (in CI through `test/regression-tags.test.ts`) fails when they are out of date. The full rules are in [`tests/regression/README.md`](regression/README.md).

`npm run regression:local` reads your changes, maps them to areas, and runs the static gates, the matching unit tests, the build, and the matching e2e tests on a fresh server (the launcher above), with the PR build's settings. `npm run regression:plan` shows what it would run without running it.

```bash
npm run regression:plan
npm run regression:local -- --tier smoke                  # @smoke + the unit tests you changed
npm run regression:local -- --area boards-and-tasks       # add an area
npm run regression:local -- --journey reviewer            # add a journey
npm run regression:local -- --grep CN-JRNY --repeat 3     # one test, three times
```

The report is `tests/test-results/regression-local/summary.md`.

## CI

Two workflows run the suite, against two different servers:

- `.github/workflows/e2e-pr-build.yml` ("e2e (PR build)") runs on every pull request. It builds the PR, starts it with `tests/e2e-server/start.mjs` and runs the suite against it. It tests the PR's own code, needs no secrets, and runs for every PR at once. A docs-only PR skips it (`scripts/ci/docs-only.mjs`), and the check reports as passed. Every `CN_EXPECT_*` is set to 1 there, so a spec that skips when "the server under test does not ship this yet" fails instead.
- `.github/workflows/contextnest-community-tests.yml` ("e2e") runs the same suite against the deployed dev server (nest-dev, or `vars.TEST_URL`), with credentials from repository secrets (`TEST_ACCOUNT1_USER`, `TEST_ACCOUNT1_PW`, …). It does not run on pull requests: it tests what is deployed, so a failure there says nothing about a PR. It runs on a push to `development` or `main`, after the dev deploy workflow ("Deploy dev (Cloud Run)") succeeds, and by hand from the Actions tab. One run uses the server at a time (`tests/scripts/e2e-turnstile.mjs`); the others wait their turn.

Both upload the HTML report and traces as a workflow artifact.

### Specs and the deployed server

The deployed server is long-lived, shared, and often behind `development`. A spec has to hold on both servers:

- **A feature the server may not have yet:** ask the server, skip with a reason when it is missing, and fail instead when the feature's `CN_EXPECT_*` is 1 (the PR build). Ask for something only that feature answers. `/health` carrying a flag is not enough when the feature shipped in parts: the Control room dashboard specs ask for the dashboard's own read (`GET /rollups?by=reason`).
- **A page that differs by deployment kind:** nest-dev is a shared deployment with teams on (`/health`: `shared_deployment`), the PR build is a single-organization server. Read `/health` and expect the layout of the server under test, as the collaborators suite does for the add control and the visibility options.
- **Stubbed navigation:** answer a stubbed navigation with a page, not a `302`. Chromium does not finish the request that follows a stubbed redirect on an https server, so it works on localhost and hangs on the deployed one.
