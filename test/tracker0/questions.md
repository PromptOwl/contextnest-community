# Tracker 0: test-writer questions

These are rows or fixture lines that are ambiguous, can't be tested as written, or need a seam the public interfaces don't name. Each entry gives the row id, what the tests assume, and where that assumption lives. The engine-side questions are at the end.

## Blocking: the fixture can't be built as written

**Q1. T3: "only `o` and `ad` can read it" (EX-8, 9, 15, 36, 37, 43, 44, 78)**

- The public interfaces name no route that limits one document to some nest members. `ed` (write) and `rd` (read) are nest-wide collaborators.
  - Grants only add readers.
  - A folder grant would break EX-14, because folder grantees don't reach boards.
- The fixture's `restrictToOwnerAndAdmin()` is the one call site, and it is empty for now. Every row that needs T3 hidden first asserts `expectHidden()` (a 404 for `GET T3` as that user). Until the PRD names the mechanism, those rows fail on that precondition.
- The pure-core tests (EX-15, EX-37: `visibleRank`, `mergeRank`) cover the same rules without the fixture.

**Q5. EX-50: "`rd` has an open review on T1"**

- A reader can't submit a review (a viewer gets 403).
- Fallback in the test: `rd` tries first. If that is refused, `o` edits T1 (prime, so the edit is a draft) and submits it.
- The draft moves T1's head past 4, so the update's `base_version:4` meets both the lock and a stale version. The test expects 423, as the row says, which means the lock is checked before compare-and-set.
- Please confirm the order, or change the row so the reviewer is someone who can submit.

## Seams the interfaces don't name

**Q2. The clock (EX-2, 5, 18)**

- `updated_at` and time-in-status are read from `Date`. Only `Date` is faked, with `vi.useFakeTimers({ toFake: ["Date"] })`, while the fixture writes and while EX-5 loads the frame.
- So the implementation must take "now" from `Date` and not from SQL `CURRENT_TIMESTAMP`. The fixture probe showed that today's task writes already do.

**Q3. Bridge globals**

- The bridge harness runs `WRITE_BRIDGE_JS` with `new Function("window","document","fetch","Date","navigator","top","location","parent", src)`.
- The gesture is `navigator.userActivation.isActive`, reachable as a global and as `window.navigator`.
- Navigation is `top.location.assign(url)` or `top.location.href = url`, reachable as `window.top` and as `top`. A `replace()` is recorded as `replace:<url>`, and EX-77 refuses it because Back must return to the view.
- Frames are found with `document.querySelectorAll("iframe[data-cn-block]")`, as today.
- If the bridge navigates some other way, such as posting to the SPA, the PRD should name it.

**Q4. Field `age` (fixture)**

- `POST /fields {key:"age", type:"time_in_status", applies_to:["task"]}` is accepted today (2xx). The tests rely on that key, not on the `time_in_status` preset key.

## Ambiguous rows (what the tests assume)

**Q6. EX-62: "artifact A's approval is then withdrawn"**

- Taken as the owner `PATCH`ing A to `{status:"draft"}`. The setup asserts a 200.
- If withdrawal is a different act, such as a reject, a new unapproved version or a revoke route, the PRD should say which.

**Q7. EX-40: the second step of the drag**

- After `move {stage:"doing"}`, the rank move uses `key:"tag:stage::doing"`, the column the card is now in. So the bridge must take T1's new `rank_key` from the first result's `row`, or the move would be `not_writable` as in EX-38 and never reach the server's 409.
- The 409 comes from the stale `base_version:4`.

**Q8. EX-34: where `base_version` travels on the rank route**

- The bridge's rank body is checked with `toMatchObject({key, order})`, so `base_version` may ride in the body or in a header.
- EX-47 shows that an `X-Base-Version` header exists. EX-55 says "only the bridge's headers", and the interfaces list exactly `Content-Type` and `X-CN-Via-View`. EX-55 checks those two on an update.

**Q9. Playwright EX-77, EX-24, EX-23: the signed-in role**

- Only `primary_user` is signed in. It owns the nest and plays `ed`, since an owner has write.
- The Playwright nest has fewer versions than the fixture, so EX-23 there uses T1's current version as `base_version`, not 4.
- Test titles start with `EX-n`, as the brief asks. `npm run regression:tag` and `regression:check` may want suite ids such as `CN-…`; the registry was not edited.

**Q10. EX-2: the `updated_at` format**

- The examples write `"2026-12-15T10:00:00Z"`, and the server stores `"2026-12-15T10:00:00.000Z"`. The test compares instants.
- If the row means the exact string, the projection must normalize it.

**Q11. EX-19: list items without `id`**

- The row gives T1's item as exactly `{title, assignee, due}` and D's as `{title:"Notes"}`, and the test matches those objects exactly.
- Today a list block's items carry `id` by default, so the row implies that explicit `fields` drop `id`. Please confirm, or add `id` to the row.

**Q12. EX-28 and EX-42: where `via_view` is read back**

- From `GET …/nodes/T1/versions` (the version 5 entry) and from `GET …/nodes/T1/comments` (the comment with the returned id).
- The tests accept the key `via_view` or `viaView`.

**Q13. EX-83: the conflict detail**

- The tests accept `{conflict:true, current_version:5}` at the top of `structuredContent` or under `structuredContent.details`.

**Q14. EX-82: `TASK_APP_RECIPE`**

- The interfaces don't say where it is exported. The test imports it from `src/mcp/tools.js`, next to `TOOL_DEFINITIONS`, and checks:
  - it is at most 400 characters;
  - the `context_create` description contains it;
  - it matches `data.select`, `/gesture/`, `/two[- ]step/` and `/no rollback|not rolled back/`.

**Q15. Fixture: `ana@t.test`**

- T1 is assigned to `ana@t.test`, but EX-20 lists the assignees as o, ad, ed and rd only.
- The fixture adds ana as a member, assigns T1, then removes her, so the roster matches EX-20 and T1 keeps its assignee.

**Q16. Fixture: default visibility**

- n1 is private by default. The rows that use `or` set `org` (EX-10, 11, 13, 51, 52), and EX-12 sets `public`.
- Under `org`, every signed-in account reads the nest. That would contradict EX-22 ("the same as for a non-member", a 404) and EX-69.

**Q17. Fixture: "b-1"**

- Boards get server ids, so the layout names the real id, and EX-14's `board.id` is that id.

**Q18. Fixture: artifact A "approved v1, written by ed"**

- In a governed nest, an approval adds a version, so approving ed's draft gives v2.
- The fixture has ed create A before stewardship is turned on, which publishes v1. The `via` header then reads `app@1`.
- For the same reason, a prime T1 (EX-50..52) reaches v4 as: a prime draft at v3, then the approval at v4.

**Q19. `default_stage_tag`**

- The fixture sets `stage:todo`. This is not in the examples, but it lets `stageOf` find the namespace, and it puts X (EX-37) and "Add SSO" (EX-29) in todo.

**Q20. Fixture: field definition shapes**

- The `required`, `unit` and `options` keys are expected on every `field_defs` entry (EX-1), as the interface lists them.

## Engine (PromptOwl/contextnest, `view-task-binding.test.ts`)

**QE1. Test names**

- Rules from the public interfaces that have no example row are named `IF-n`. Examples' engine halves are named `EX-n engine:`.

**QE2. `VIEW_TASK_FIELDS` in the engine**

- The tests don't import the list from the engine. They inline it from the interfaces.
- If the engine exports it, Community `core.VIEW_TASK_FIELDS` (core.test.ts EX-1) should be the same list.

**QE3. The 16-field cap (IF-3b)**

- `VIEW_TASK_FIELDS` has 17 names and `fields` is capped at 16, so the test expects 16 distinct names to pass and all 17 to fail.

**QE4. "`excerpt` brings `excerpt_truncated` with it"**

- This is a projection rule, not a schema rule. It is tested in Community: core EX-3 and serving EX-3.

**QE5. Install**

- `packages/engine/package-lock.json` is stale (v0.4.1, with pnpm paths), and `npm ci --ignore-scripts` fails on it with `Cannot read properties of null (reading 'edgesOut')`.
- The red run used `pnpm@9 install --frozen-lockfile --ignore-scripts --config.node-linker=hoisted` at the repo root, into the `t0-engine-nm` volume.

## Answers applied (PRD v3.1, 2026-12-17)

- Q1: T3 is readable by every member; `gr`/`gw` folder grants (`withGrant` in fixture.ts) cover EX-8, EX-9, EX-15, EX-44, each asserting the grantee's 404 on T3 first and deleting the grant after. T4 `nodes/ops/rotate-keys` covers EX-36, EX-37, EX-43; EX-78 uses `nodes/tracker/ghost`. `restrictToOwnerAndAdmin()` is gone. EX-22 also asserts that `GET T1` as `sa` answers 200 today (negative space). Pure-core `mergeRank` now covers absent+readable, absent+unreadable, an unreadable id in `incoming` (dropped), and a full-column order.
- Q5 (EX-50), Q6 (EX-62), Q7 (EX-40), Q8 (EX-34, exact body), Q12 (EX-28 `client.via_view` as `ed`; EX-42 `viaView`), Q13 (EX-83 top level only), Q14 (EX-82 from `src/views/app-recipe.js`, literal substrings), Q16 (n1 set private explicitly), Q19 (see R2-1): rows rewritten to the new text.
- QE2: `core.test.ts` checks that `core.VIEW_TASK_FIELDS` is the engine's exported list (same reference).
- EX-87..EX-90 adopted; missing-examples.md emptied.

## Round 2

**R2-1. Q19: the `task_rules` route (fixture)**

- `PATCH /nests/n1 {task_rules:{…, ticket_prefix:"TRK"}}` answers 2xx today but the prefix is not applied: T1 gets `#ticket:t1-1` (from the nest name), not `#ticket:trk-1`.
- The same whole object sent to `PATCH /nests/n1/settings` gives `#ticket:trk-1`. The fixture (and the Playwright helper) use `/settings`, and the fixture asserts T1 has `#ticket:trk-1` before any row runs.
- Please confirm `/settings` is the intended route, or say that `PATCH /nests/:id` is meant to apply `task_rules` (then it's a bug outside this PRD).

**R2-2. EX-50: "`ad`'s review stays open"**

- The public interfaces name no read-back for an open review. The test checks that T1's head stays v5 with `ad`'s draft (`priority:"medium"`), and that `base_version:4` then gives 409. Which route or field shows the review is still open (e.g. node `status:"pending_review"`, a reviews list)?

**R2-3. Folder write grantee `gw` writing with `X-CN-Via-View`**

- The new access row says "no bridge" for grantees, and the answers say the via-view write guard checks membership. No row says what `gw` gets if it sends the header itself (e.g. `PATCH T1 {due, base_version:4}` with `X-CN-Via-View: <via>`): 404 as a non-member (like EX-89), or 403 `view_write_refused`? No test was written.

**R2-4. Fixture line: grants "for EX-8, EX-9, EX-15, EX-44, EX-87"**

- EX-87 is the removed member `rm` and names no grantee. The EX-87 tests use no grant. Assumed a typo.

**R2-5. EX-62: reading back "A v2 approved"**

- The setup asserts an entry with `version ≥ 2` whose `status` matches `approved` or `published` in `GET …/app/versions`. If the versions list names approval differently, please give the key.

**R2-6. Running Community against the engine change (not a row; run steps)**

- Community resolves `@promptowl/contextnest-engine` from npm (`^3.7.0`). Until an engine with the `data {select}` arm is installed in Community's `node_modules`, 92 Community tests stay red at the fixture's "create V" (400 `blocks.0.data.binding: Required`). That is missing behaviour, but it hides each row's own result. How will the developer's PR link the engine branch (published version bump, `file:`/link, or a vendored build)? The run steps need it.

## Round 2 answers applied (2026-12-17)

- R2-1 confirmed: `PATCH /nests/n1/settings` stays (fixture and Playwright helper).
- R2-2 confirmed: EX-50's comment names head-stays-v5 plus the 409 on `base_version:4` as the stand-in for "review stays open".
- R2-3 rule (the header only restricts, never grants): new tests in rest.test.ts, `IF-R2-3 header never grants: gw PATCH T1 with X-CN-Via-View` (same status as without the header) and `IF-R2-3 gw PATCH T3 with the header` (404, T3 unchanged).
- R2-4 confirmed typo: EX-87 uses no grant.
- R2-5: EX-62 asserts top-level `approvedVersion === 2` from `GET …/app/versions`.
- R2-6: not a test question; red.txt notes the 92 "create V" reds are blocked on the engine arm until the built engine is installed in `t0-community-nm`.
