# Memory — questions from the blind test writer (stage 6a)

Each item is an interface the PRD does not name, a row that is ambiguous, or a
row that contradicts the existing server. In every case a test is still
written, against the interface named here; the developer builds to it or the
PRD is amended and the test re-issued.

## Seams the PRD does not name

**Q1. Clock.** The PRD says `now` is passed into the core but names no clock for
the server. Tests fake `Date` with `vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true })`
set to Wed 2026-12-16 10:00 UTC (`setClock` in `fixture.ts`). Server code must read
time through `Date` (not SQLite `CURRENT_TIMESTAMP` defaults) for "today", "this week",
"this month", next run and "Paused by … on Dec 16".

**Q2. Model.** The judge's model call is expected to go through the existing
metacognition seam `createTurn` in `src/metacognition/model.ts`; the test stub counts
every call (`model.calls`) and answers with a JSON `Verdict` as text (what
`parseVerdict` reads). "No model call" rows assert a count of 0. A refresh verdict
needs the edited text, which `Verdict` has no field for: the stub sends
`proposedContent` (EX-3.4 asserts the refresh lines publish new versions). Hootie's
model goes through `src/hootie/model.ts` `streamRound`, as existing Hootie tests do.

**Q3. Scheduler.** Rows where "the scheduler runs" or "the clock passes" call
`tickMemoryScheduler()` exported from `src/memory/scheduler.ts`, which runs every Memory
rule due at the faked now (and applies auto-pause). Expected to be idempotent for a slot.

**Q4. History seam.** Past runs, costs this month, decisions, restores, autopilot
state, open digests, next looks and held verdicts cannot be created after the fact
through public routes (e.g. F1's Dec 14 run: 130 due, 10 judged, 9 lines, $0.21).
The fixture calls `seedMemoryHistory(payload)` exported from `src/memory/testing.ts`:

```ts
{
  nestId: string,
  runs?: { rule, at, trigger?: "schedule"|"run_now", status?, due, judged, lines, reviewer?: userId, cost_usd, model_calls? }[],
  costs?: { rule, at, usd }[],                       // spend not tied to a run (L1 proposals)
  learn_proposals?: { rule, at, proposed, approved }[],
  decisions?: { rule, at, decider: userId, approved, self_approved?, count? }[],   // count = repeat n times
  restores?: { rule, at, by: userId, node_id? }[],
  autopilot?: { rule, on, since }[],
  open_digests?: { rule, reviewer: userId, filed_at, lines: { node_id, verdict, reason, version? }[] }[],  // real document_archive requests
  next_looks?: { rule, node_id, next_look, reason }[],
  held?: { rule, node_id, version, verdict, reason }[],
}
```

A seeded run sets the rule's scheduler state as if it had run then (F2 and F3 ran
today 06:00 in the base fixture, so a tick at 10:00 does not run them again).

**Q5. Path prefix.** The PRD writes `/api/nests/:nest/memory…` and
`/api/control-room/memory`. Every existing server route (and the UI's fetches) is
mounted without `/api` ("under the existing nest API"), so tests call
`/nests/:nest/memory…` and `/control-room/memory` (one constant, `API`, in `fixture.ts`).

**Q6. ForgetRuleConfig.** The PRD names the type, not its fields. Tests send (REST
body `config`, preview `draft`, MCP `config`/`draft`, and the core functions):
`{ scope: { folders: string[], tags: string[] }, due_when: { review_by_passed?, untouched_days?, all_matching? }, prompt, cadence: { unit: "day"|"week"|"quarter", every, weekday?: "mon"…"sun", at: "HH:MM" } }`.
`422 invalid_rule` must name the field (`due_when`, `prompt`, `untouched_days`). PATCH takes a partial config.

**Q7. Agent tools over MCP.** EX-2b.12, EX-3.19–3.21 call `propose_new`, `propose_retire`,
`propose_merge` "with key k-owner". Tests call MCP `tools/call` with that name and fall back
to `context_<name>` when the first is unknown.

**Q8. L2's source nest.** Existing distill schedules accept source kinds github, site, gdrive
and mcp (mcp cannot be scheduled); none is a nest. The fixture creates L2 as Priya's
scheduled site distill into `nw` and sends `source_nest_id: fin`, expecting Memory to know
the source nest (EX-1.20 hides its name from Dana, EX-1.24 shows "Finance Private" to Priya).

**Q9. Core shapes.** Assumed (camelCase like `Verdict`): `NoteMeta = { id, title, path, tags, lastPublishedAt, reviewBy, archived, pendingReview, version }`;
`Candidate = { nodeId, dueSince }`; `MemoryState = { epoch, nextLooks: Record<nodeId, { nextLook, reason }> }`;
`NoteFull = { id, title, path, body, version, lastPublishedAt }`; `DigestLine = { id, nodeId, path, tags, verdict, reason }`;
`Digest = { reviewerId, lines, headline }`; `Decision = { deciderId, approved, selfApproved?, at }`.
`autopilotRecord.rate` may be 0–1 or a percent (tests accept either, floor to 97).
`summarizeControlRoom` returns camelCase keys; the REST strip may use camelCase or snake_case (tests read either).

**Q10. review_by.** EX-2b.12 calls it a custom field. Existing custom fields need a nest
definition and refuse unknown keys, so the fixture defines `review_by` (type date, applies to
every type) and writes `fields: { review_by }`. If Memory ships the field built in, the
definition call 409s and is ignored.

**Q11. Hootie.** Tests script Hootie's model to call `context_memory_rules` (action create)
and `context_update` (`fields.review_by`), or `context_create` for a capture. The server
must render the Confirm card copy (EX-2b.1, 2b.6, 2b.7, 2b.9) and refuse an editor's rule
change with the EX-2b.8 sentence in the stream. Cancel is sent as `/hootie/confirm` with
`approve: []` (the existing route answers 400 to that today). The starter button sends the
chat with `memory_starter: <starter id>`; the starter's `config` comes from `GET …/memory`
`starters[]`.

**Q12. EX-2b.11.** A 500 from the rule-create route cannot be forced blind. The test makes the
batch fail by archiving the note the second change targets before Confirm and asserts the
card error copy and that the rule was not written (all or nothing). The "card stays open" half
is screen behaviour.

## Rows that are ambiguous or contradict the existing server

**Q13. EX-2a.35 contradicts itself.** "Tag stewards in alphabetical order of tag" puts `#acme`
(Priya) before `#contracts` (Alex), yet the Then says Alex is chosen. The test asserts the
stated result (Alex). Either the rule is "alphabetical by steward name" or the expected
reviewer is Priya; please fix the row.

**Q14. EX-1.22.** The existing distill run route answers a non-creator `404 "Schedule not found."`,
not 403 as the row says ("existing ownRow rule"). The test asserts 403 per the row.

**Q15. Anonymous.** Existing nest routes answer no credentials with `404 "Nest not found"` or
`401 missing_credentials`; MCP without a key answers 404. The access table wants
`401 unauthenticated` everywhere (EX-1.25, EX-5.14). Tests follow the PRD.

**Q16. Existing middleware codes.** A nest-scoped key on `/control-room/memory` gets
`403 nest_scoped_key` today (PRD: `superadmin_only`, EX-4.11); a read-only key's write gets an
error sentence, not `read_only_key`; a reader's write gets `403 "You don't have edit access"`
(PRD: `404 not_found`, EX-1.16); a key scoped to another nest gets "API key not authorized for
this nest" (PRD: `404 not_found`, EX-5.3). Tests follow the PRD codes.

**Q17. EX-1.3 vs EX-5.1.** EX-1.3 shows F4's Cost as "–"; EX-5.1 says `cost_this_month_usd`
is null only for L2. The test pins F4's last run, proposals and backlog to null and its
`approved_display`/`backlog_display` to "–", not its cost.

**Q18. EX-2a.19.** F4's rule is "untouched ≥ 120 days" only, and Dana's edit resets "untouched".
The row still makes the note a candidate because "a review_by set after the keep has passed".
The test asserts that, which means a passed review_by makes a note due for any rule whose next
look it overrides. Please confirm.

**Q19. EX-2a.28.** The test arranges $39.98 spent, three small notes judged at zero usage, and a
fourth note of ~48,000 characters whose upper-bound estimate must exceed the $0.02 left while
the small notes' estimates must not. It depends on the price table and max output tokens.

**Q20. EX-3.13.** The judging agent's `search_nest`, `list_nodes`, `read_node` cannot be called
outside a run. The test checks nest search, MCP `context_search`, `context_list` and
`context_get` (archived, no body).

**Q21. Codes not named.** Run now on a paused rule (EX-1.12), on a rule in review (EX-2a.1,
EX-5.5) and at the cap (EX-1.27) is disabled in the UI; tests expect the API to refuse with
409 (and "Runs after approval" / "Monthly cap reached" in the body). No code is asserted.

**Q22. Capability flags.** Only `LearnRow` names `can_pause`/`can_run`. Tests also read
`can_edit`, `can_pause`, `can_run`, `can_set_autopilot` on Forget rows and the rule page, and
`settings.can_change_budget`/`can_change_cap` (EX-1.13, EX-2a.46, EX-1.22), treating absent as false.

**Q23. Shapes read from existing routes.** Digests are read from `GET /nests/:nest/deletion-requests`
(`requests[]`), filtered by `kind: "document_archive"` and `reviewer_id`; lines carry
`id, node_id, verdict, title, path, reason, newer_node_id, survivor_node_id, ticked, can_tick, version`.
My Work items from `GET /me/work` (session). Rule page: `rule.node_id`, `rule.run_state.epoch`,
`stats.restores`, `autopilot_record`. Kept rows: `next_look`, `reason`. Runs rows: `at`, `due`,
`judged`, `lines`, `cost_usd`. MCP results: the error code appears in the tool result text or
`structuredContent`, and `isError` is set.

**Q24. EX-4.4 "23 nests are active".** Not arranged on the server (no definition of an active
nest). The strip's nest counts are tested through `summarizeControlRoom` with 23 active ids.

**Q25. EX-2a.6 "the 5 sample judgments".** Read as exactly 5 model calls for a preview with
17 due.

**Q26. Starter shape and manager flags (asked, from the Playwright harness fix).** The PRD's
public interfaces (12.2) do not define the `GET …/memory` `starters[]` items or any
`settings.can_change_budget` / `can_change_cap` flag; EX-1.5, EX-1.6 and EX-2b.9 only name the
copy. The Playwright stubs send each starter as `{ id, title, match_count, config }` (config is
a ForgetRuleConfig, Q6) and send `can_change_budget: true, can_change_cap: true` for the owner
(manager) case. Please define both in the PRD; the stub follows whatever is decided.
