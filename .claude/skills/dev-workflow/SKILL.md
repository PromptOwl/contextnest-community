---
name: dev-workflow
description: The development standard for ContextNest Community. Use it for every code change in this repo (feature, bug fix or refactor touching src/, ui/, tests/ or scripts/) and when asked to "build", "implement", "fix" or "add" something here, or to add regression tests, tag tests or run the regression suite locally. Runs a ticket intake, an architect review (architect agent), regression tests written first from the examples (regression-test-writer agent), the implementation, the local regression run against a fresh build (npm run regression:local), adversarial QA (qa-adversary agent), and a PR that passes REVIEW.md. Skip it only for docs-only changes.
---

# Development workflow

This repo follows the Engineering Ops **product-factory-standard**: every user-visible change traces to a ticket's examples (`EX-1`, `EX-2`, …), every example becomes a test that carries its id, the journey e2e stays green, and the roles that design, write tests, implement and review do not share a context. This skill is that standard as steps you run. It does not replace CLAUDE.md or REVIEW.md: when they say more, they win.

Run the stages in order. A stage that does not apply is skipped with one line saying why (for example "Stage 2 e2e: none, no UI change"). Each agent ends with a machine-readable verdict line; read it, do not paraphrase it. Loops between two stages stop after **2 rounds**: then stop and ask the person.

| # | Stage | Who | Exit when |
|---|---|---|---|
| 0 | Intake | you | ticket, examples, branch, engine boundary checked |
| 1 | Architecture | `architect` agent | `ARCHITECT_VERDICT: DESIGN_APPROVED` |
| 2 | Regression tests first | `regression-test-writer` agent | `TESTS_WRITTEN`, tests red for the right reason, tagged |
| 3 | Implement | you | the new tests pass, untouched |
| 4 | Local regression run | you | `npm run regression:local` green |
| 5 | Adversarial QA | `qa-adversary` agent | `PASS` |
| 6 | Pull request | you | REVIEW.md checklist satisfied |

## Stage 0: Intake

1. **Ticket.** Find the Engineering Ops task (a `Task: https://nest.promptowl.ai/nest/…?doc=…` link, or a `PO-1234` id). No ticket: stop and ask for one. Work never starts before its ticket (product-factory-standard §6).
2. **Read the ticket** (with the ContextNest MCP tools when connected, otherwise ask the person to paste it). Copy out, word for word, into your own temp folder (rule 4 below):
   - the **Examples** table (Given / When / Then, ids `EX-n`), including the empty, loading, error and denied rows;
   - the **access table**, if any (every `deny` / `hidden` cell needs a test);
   - **screen-map impact** and **MCP parity**.
   A user-visible story with no Examples table is not ready (Definition of Ready §3): ask for it. For a **bug fix**, write the examples from the bug report yourself and show them to the person: one row for the broken behaviour as it should be, plus a row for each neighbouring case the fix could break.
3. **Branch** from `development` (`git fetch origin development && git switch -c <branch> origin/development`), in your own worktree when other agents share the checkout.
4. **Temp files** go in `<worktree>/.tmp-<agent>-<random>/`, listed in `.git/info/exclude`, never a fixed path like `/tmp/pr-body.md` (§7.3). Delete the folder at the end.
5. **Engine boundary.** If the change touches versioning, hashing, prompt compilation, MCP tool names or schemas, governance vocabulary, selector grammar or wire shapes, follow CLAUDE.md "Engine & CLI Sync Discipline" first: check upstream `PromptOwl/ContextNest`, and `npm view @promptowl/contextnest-engine version` against the pin. Engine logic is built upstream, never here.

## Stage 1: Architecture (architect agent)

Launch the `architect` agent. Give it **the ticket text, the examples and the access table**, not your plan or a guess at the solution: an architect handed a conclusion repeats it. Ask for design mode.

It returns the layers and files to change, what to reuse, the engine-boundary call, access and MCP-parity impact, the **product areas and journeys** the change touches (the regression tags), a **test plan** mapping each `EX-n` to a layer and a test name, and the risks.

- `DESIGN_APPROVED`: go on. Keep the test plan for Stage 2.
- `DESIGN_CHANGES_REQUIRED`: answer its open questions (ask the person when they are product questions) and relaunch, at most twice.
- `UPSTREAM_REQUIRED`: stop. The change belongs in `PromptOwl/ContextNest`; tell the person.

## Stage 2: Regression tests first (regression-test-writer agent)

Launch the `regression-test-writer` agent with: the examples and access table (verbatim), the architect's test plan, the ticket id, and the list of files the implementation will change (so it reads their public contract, not their insides). Do not give it your implementation ideas.

It writes the tests the plan names (vitest in `test/` for REST, MCP and logic; Playwright in `tests/features/<suite>/` for what a person does in the UI), names each with its example id, tags them (`npm run regression:tag -- --ticket PO-1234`), runs them, and records a checksum of the test files. See [references/regression-tests.md](references/regression-tests.md) for the rules it follows.

Exit when it reports `TESTS_WRITTEN: <n>` and every new test **fails for the reason the example states**. A test that passes before the change exists is either a guard for behaviour that already works (fine, if the plan says so) or asserts too little (send it back).

## Stage 3: Implement

1. Write the code that makes the new tests pass, following the architect's design and the repo patterns in CLAUDE.md (app pages under `ui/src/pages/app/<slug>/`, `context_*` vocabulary, no new inline `inputSchema` in `src/mcp/`).
2. **Do not edit the tests.** If one is wrong, stop and send it back to the test writer with the reason (§7.3 rule 4). Before Stage 4, check the checksum the test writer recorded:
   `git hash-object $(cat <tmp>/tests.list) | diff - <tmp>/tests.sha`. A difference is a finding you report, never a quiet fix.
3. Update in the same change: API.md for a route, STEWARDSHIP.md for governance behaviour, CONFIGURATION.md for an env var, `tests/TEST_IDS.md` for a new `data-testid`, and the screen map or access table (a linked nest edit) when the ticket's impact says so.

## Stage 4: Local regression run

The whole app, simulated on your machine: a fresh build on a fresh database with the PR build's accounts and switches, the unit and API tests of every product area you touched, the e2e suites of those areas, and the golden-path journey (`tests/features/journeys/`, every persona end to end).

```bash
npm run regression:plan                       # what would run for this change, and why
npm run regression:local -- --tier smoke      # the quick loop while you work (minutes)
npm run regression:local                      # before the PR: the affected tier
npm run regression:local -- --tier full       # everything the PR build runs
```

- The **affected** tier escalates to **full** by itself when a wide path changed (lockfile or engine bump, `src/db`, `src/app.ts`, auth middleware, the e2e harness). Use `--tier full` yourself for anything that changes behaviour across areas.
- Add a dimension by name: `--area boards-and-tasks`, `--journey reviewer`, `--ticket PO-1234`.
- Every step must be green. A failure is real unless it fails once and passes on one rerun; a second failure is real. Never skip, disable or quarantine a test to get green, and never call a failure "flaky" or "unrelated" without that evidence.
- Keep `tests/test-results/regression-local/summary.md`: it goes in the PR.

## Stage 5: Adversarial QA (qa-adversary agent)

Launch the `qa-adversary` agent with the ticket's guarantees and the branch. It runs the suites itself and attacks the change through every entry point (REST, MCP, UI, bulk, import), at every role. Fix its blocking findings (tests first, through the test writer, when a finding is a missing case) and relaunch until it reports `PASS`, at most twice; then ask the person.

## Stage 6: Pull request

Only when the person asks for a PR. Base `development`.

1. **Screen records, before you open the PR.** Does the diff add, move or remove a page, tab, menu, card or field? Then do both of these in the Engineering Ops nest:
   - append an update to `community-screen-map`: the area, what is on it, who sees it, the PR;
   - append a row to `screen-ownership-registry`: the area, its owner, the ticket. When someone else already owns the area, name them and write "pending <name>'s OK".

   No PR number yet: write the branch name. If you cannot edit the nest, stop and ask the person. "Not edited yet" in the PR body is a 🔴 in the review.
2. **Body.** Copy `.github/pull_request_template.md` and fill in **every** section (`gh pr create --body-file` does not add it for you). Under **Screen-map impact**, name each area with its owner and link both nest edits, or write "None" and one reason.
3. Add one section to the template's: `## Regression`, with the areas, journeys and ticket tag (`@area-…`, `@journey-…`, `@po-1234`) and the contents of `tests/test-results/regression-local/summary.md`.
4. **After `gh pr create`,** replace the branch name with the PR number and link in both nest records from step 1.

Then watch the PR's checks (`e2e (PR build)`, unit shards, `claude-review`) and fix what goes red the same way.

## The tags, in one table

The full reference is [tests/regression/README.md](../../../tests/regression/README.md). The vocabulary is the nest's own: `tests/regression/registry.json`.

| Tag | Where it goes | Who adds it |
|---|---|---|
| `@regression` | every e2e suite's top-level `test.describe` | `npm run regression:tag` |
| `@area-<slug>` | the suite's `suite.json` `tags`, copied onto its describe | the tagger (inferred from your diff for a new suite), or you |
| `@journey-<slug>` | the describe, from the test ids the journey pages list | `npm run regression:tag` |
| `@po-1234` | each test the ticket adds | `npm run regression:tag -- --ticket PO-1234` |
| `@smoke` | the title of one critical-path test, at most 15 in all | you, sparingly |
| `@always` | the always-run teardown only | already there |

`npm run regression:check` (and `test/regression-tags.test.ts` in `npm test`) fails on an untagged suite, an unknown tag, a test title without an id, or tags that are out of date.

## Done means

- [ ] Every `EX-n` and every `deny` / `hidden` cell has a passing test whose name carries the id, or a stated manual check.
- [ ] The tests were written before the code and not edited by the implementation (checksum).
- [ ] `npm run regression:local` is green on the final commit; its summary is in the PR.
- [ ] `qa-adversary` reported `PASS`.
- [ ] Docs, `TEST_IDS.md` and the product records the ticket names are updated in the same PR.
- [ ] No engine logic added here; no new inline MCP schemas; `context_*` names only.
- [ ] The PR body has every section of `.github/pull_request_template.md`, and Screen-map impact links the nest edits or says "None" with a reason.
