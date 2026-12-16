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
