# Writing regression tests in this repo

The rules the `regression-test-writer` agent follows, and anyone writing tests by hand. They come from product-factory-standard §2 to §4 and from the patterns the suites already use.

## 1. One example, one test, same words

- Each `EX-n` row of the ticket becomes one test. The test name starts with the example id and repeats the row's Then in plain words.
- A test for a bug fix also carries the ticket: name it `EX-n …` and tag it `@po-1234` (or, in vitest, put `PO-1234` in the `describe` name).
- Include the empty, loading, error and denied rows. Every `deny` and `hidden` cell of an access table gets a test that proves the refusal, through every entry point that serves the data (REST and MCP at least).
- A row that cannot be automated says why in the PR's Examples covered table and names the manual check.

## 2. Pick the cheapest layer that can prove the row

| The row is about | Layer | Where |
|---|---|---|
| A rule, a calculation, a parser | unit (vitest) | `test/<area-word>-<topic>.test.ts`, or next to a UI module as `*.test.ts(x)` |
| A REST route, a permission, stored state | API (vitest, in-process app) | `test/<area-word>-<topic>.test.ts` |
| What an agent can do | MCP (vitest, the MCP route) | `test/mcp-<topic>.test.ts` |
| What a person sees and does in the browser | e2e (Playwright) | `tests/features/<suite>/<suite>.spec.js` |
| A hand-off between personas | the journey e2e | `tests/features/journeys/` |

Start the file name with the area's word (`board-`, `review-`, `mcp-`, `nest-`, …): `tests/regression/registry.json` `unit` globs pick unit tests for a change by file name, so a well-named file is run by `npm run regression:local` whenever its area changes. Check with `npm run regression:plan -- --area <slug>`.

## 3. vitest (unit, API, MCP)

```typescript
import { setupTestEnv, createTestApp, registerUser, jsonRequest } from './helpers';

beforeEach(() => setupTestEnv());          // isolated data dir, no licence, no telemetry

describe('PO-1234 board column limits', () => {
  it('EX-1 an editor cannot move a card into a full column', async () => {
    const app = await createTestApp('key');
    const owner = await registerUser(app, 'owner@example.com');
    const { data: nest } = await jsonRequest(app, 'POST', '/nests', { name: 'Board' }, owner.apiKey);
    // Given … When … Then, in the row's words.
  });
});
```

- Arrange through the same routes a client uses. Assert on the response **and** on what was stored (read it back).
- Writes return before their seal: call `settleSeals()` from `./helpers` before reading the index or a checkpoint.
- A suite that registers more than three users from one IP calls `resetAuthRateLimit()`.
- Never hit the network. Never depend on test order; the CI shards the files.

## 4. Playwright (e2e)

- **Suite.** A folder under `tests/features/<suite>/` with its spec is all it takes (discovery, `tests/README.md`). Give it a `suite.json` with its product areas: `{ "tags": ["@area-boards-and-tasks"] }`, or let `npm run regression:tag` infer them from your diff.
- **One top-level `test.describe`** per spec. The tagger writes the suite's tags onto it; every test inside inherits them.
- **Ids.** Every test title starts with an id: `CN-<AREA>-<NNN>` (continue the suite's numbering), followed by the example id when the test maps to one: `test('CN-BOARD-014 EX-2 a full column refuses the card', …)`.
- **Roles.** `primary_user` is the server admin and usually the owner; `secondary_user` is an ordinary member. Call `await role.initialize()` first.
- **Arrange through REST, act through the UI.** Preconditions go through the REST helpers in `tests/src/lib/` (`role.readerModeApi` reaches nearly all of them); the step under test goes through the page objects in `tests/src/page_factory/`. Add locators to the page object, never raw selectors in the spec. Prefer `data-testid`, and add a new one to `tests/TEST_IDS.md`.
- **Data.** Name every entity with `commonFunction.generateEntityName(<suffix>)` (an `AUTO_` name), register it (`registerEntity('nests', …)` or a helper that does), and delete it in an `afterEach` cleanup list that runs newest first. Settle the notifications your test raised, for that nest only, never "all".
- **A feature the deployed server may not have yet:** ask the server, skip with a reason, and fail instead when its `CN_EXPECT_*` is `1` (the PR build and the local run set every one). Add the new variable to `.github/workflows/e2e-pr-build.yml` and `tests/env.template`.
- **Waits.** Wait on what the user waits on (`expect(locator).toBeVisible()`, `expect.poll` on a REST read), with the suite's `WRITE` timeout for writes. No fixed sleeps.
- **`@smoke`** goes on at most one test of a new suite, and only for a critical path. The total stays at 15 or fewer (the guard test counts).

## 5. Tag, run, prove red

```bash
npm run regression:tag -- --ticket PO-1234     # areas, journeys, @regression, @po-1234 on the new tests
npm run regression:check                       # what CI checks

npx vitest run test/<new>.test.ts                                   # unit / API: red now
npm run regression:local -- --tier smoke --ticket PO-1234 --skip-static   # e2e: red now
```

A new test must fail before the implementation, with a message that names the example's Then. A test that passes already is a guard for existing behaviour (say so) or asserts too little (fix it).

## 6. Freeze the tests for the implementer

```bash
git ls-files --others --modified --exclude-standard -- test tests 'ui/src/**/*.test.ts' 'ui/src/**/*.test.tsx' > <tmp>/tests.list
git hash-object $(cat <tmp>/tests.list) > <tmp>/tests.sha
```

The implementer checks the same command against `tests.sha` before the local run. A changed test after this point goes back to the test writer with a reason.
