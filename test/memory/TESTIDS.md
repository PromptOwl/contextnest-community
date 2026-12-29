# Memory — data-testid contract (stage 6a, blind test writer)

The Playwright specs in `tests/features/memory/memory_screen.spec.js` and the
page object `tests/src/page_factory/app/memory_page.js` rely on these ids.
Naming follows `tests/TEST_IDS.md` (kebab-case, `{area}-{component}-{element}`).
Add them to `tests/TEST_IDS.md` when the screen ships.

| data-testid | Where | Used by |
|---|---|---|
| `memory-page` | Root of Nest → Setup → Memory (`/nest/:id/setup/memory`) | all |
| `memory-strip` | The strip above the tables | EX-1.4, EX-1.5 |
| `memory-strip-cost` | Strip cell "AI cost this month $X of $Y cap" | EX-1.4 |
| `memory-strip-budget` | Strip cell "Review budget this week N of M digest lines · K left" | EX-1.4, EX-1.5 |
| `memory-learn-table` | Learn table (with `columnheader` roles) | EX-1.1, EX-1.2 |
| `memory-forget-table` | Forget table (with `columnheader` roles; Backlog only here) | EX-1.1, EX-1.2 |
| `memory-skeleton-row` | One skeleton row while a list loads (3 per table; also in the Control room table) | EX-1.1, EX-4.10 |
| `memory-learn-empty` | Learn empty state ("Nothing is learning into this nest yet", buttons "Add a Learn rule", "Ask Hootie to suggest one") | EX-1.5 |
| `memory-forget-empty` | Forget empty state (copy, two starters with "Set up with Hootie", "Add a Forget rule") | EX-1.5 |
| `memory-error` | Error callout above the tables, contains a `Retry` button | EX-1.7, EX-1.8 |
| `memory-rule-row` | One rule row (Learn or Forget); `data-stale="true"` when shown from a failed refresh; buttons by name: `Pause`, `Resume`, `Run now` | EX-1.2, EX-1.7, EX-1.8 |
| `nest-setup-section-agents` (the 3rd `nest-setup-section-*`) | Setup section 3 (titled "Memory") on `/nest/:id/setup` | EX-1.2 |
| `memory-digest-pane` | The Forget digest pane in My Work (opened from the row "Forget digest · <rule> · N lines") | EX-3.2 |
| `memory-digest-headline` | The pane headline | EX-3.2 |
| `memory-digest-line` | One digest line, contains a `checkbox` role (absent on a withdrawn line) | EX-3.2, EX-3.3, EX-3.25 |
| `memory-digest-approve` | Main button: "Approve N" / "Keep all N"; disabled while loading | EX-3.2, EX-3.3, EX-3.24, EX-3.25 |
| `memory-digest-skeleton` | Pane skeleton while the digest loads | EX-3.24 |
| `memory-digest-skeleton-headline` | Headline placeholder inside the skeleton | EX-3.24 |
| `memory-digest-skeleton-line` | One line placeholder (3) inside the skeleton | EX-3.24 |
| `memory-digest-error` | Error text after a failed decide: "Couldn't approve. Nothing was changed. Try again." | EX-3.25 |
| `control-room-memory-table` | Control room → Memory table | EX-4.10 |
| `control-room-memory-row` | One Control room → Memory row | EX-4.10 |
| `control-room-memory-error` | Control room → Memory error callout with `Retry` | EX-4.10 |

Buttons found by accessible name rather than id: `Retry`, `Untick all`, `Add a Learn rule`,
`Ask Hootie to suggest one`, `Set up with Hootie`, `Add a Forget rule`. Control room tabs are `role="tab"`
(the "Memory" tab comes right after "How it works", EX-4.1). Route stubs: `tests/src/lib/memory_stubs.js`.

The specs carry the existing `@area-agents-hire-metacognition-and-plugins` tag (Memory replaces
Setup section 3 "Metacognition agents"); a dedicated area in `tests/regression/registry.json` is the developer's call.
