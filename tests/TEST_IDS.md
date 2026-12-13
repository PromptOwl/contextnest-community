# Test IDs Reference

All interactive UI elements used by Playwright tests carry `data-testid` attributes. Naming convention: kebab-case, hierarchical — `{area}-{component}-{element}` (e.g. `login-email-input`).

Add a row here whenever you add a `data-testid` to the UI.

## Login (`ui/src/components/Login.tsx`)

| Test ID | Element |
|---|---|
| `login-email-input` | Email text input |
| `login-password-input` | Password input |
| `login-submit-button` | Login / Create Account submit button |
| `login-name-input` | Name input (register mode) |
| `login-register-toggle` | Register / Login mode toggle link |
| `login-promptowl-button` | "Login with PromptOwl" device-auth button |
| `login-error` | Login error message |

## App Shell (`ui/src/App.tsx`)

| Test ID | Element |
|---|---|
| `header-breadcrumb` | Header breadcrumb nav |
| `global-search-trigger` | Global search button |
| `nest-sidebar-expand` | Sidebar expand control |
| `user-menu-trigger` | User menu button (post-login landmark) |
| `user-menu-account` | User menu → Account item |
| `user-menu-logout` | User menu → Logout item |
| `user-menu-switch-account` | User menu → Switch account (signs out, no confirm, lands on sign-in) |

## Nests Dashboard (`ui/src/pages/app/nests/page.tsx`)

| Test ID | Element |
|---|---|
| `nest-filter-input` | Nest name filter input |
| `nest-scope-select` | Scope select (My nests / shared / …) |
| `nest-sort-select` | Sort select |
| `nest-clear-filters` | Clear filters button |
| `nest-archived-switch` | Show archived toggle |
| `archived-nests` | Archived nests section |
| `archived-filter-input` | Archived section filter input |
| `archived-sort-select` | Archived section sort select |
| `archived-clear-filter` | Archived section clear filter |
| `restore-nest` | Restore archived nest button |
| `nest-browse-discovered` | Browse discovered nests link |
| `pin-nest` | Pin nest button |
| `nest-show-more` | Show more nests button |

## My Work (`ui/src/pages/app/my-work/page.tsx`)

| Test ID | Element |
|---|---|
| `document-sidebar-dashboard-my-work` | Rail entry for My Work (carries the pending-count badge) — `ui/src/components/DocumentSidebar.tsx` |
| `work-select-all` | Batch bar: select every review checkbox |
| `work-bulk-approve` | Batch bar: Approve N |
| `work-bulk-reject` | Batch bar: Reject N |
| `reason-dialog-input` | ReasonDialog reason textarea — `ui/src/components/governance/ReasonDialog.tsx` |
| `reason-dialog-confirm` | ReasonDialog confirm button |
| `reason-dialog-prior-decline` | ReasonDialog: the earlier "no" (who, when, note) above the input |
| `my-work-access-approve` | Access-request row: Approve (grants the access) |
| `my-work-access-deny` | Access-request row: Deny (opens the note dialog) |

## Request access (`ui/src/components/RequestAccessDialog.tsx`)

| Test ID | Element |
|---|---|
| `document-editor-request-access` | Document top bar: "Request edit access" for a viewer — `ui/src/components/DocumentEditor.tsx` |
| `document-editor-share-link` | Document ⋮ menu: "Share public link" — copies the document's public link, or asks and then publishes (`ui/src/lib/share-link.ts`) |
| `publish-link-invite-<publishId>` | Publish dialog → Links: switch for the "Make your own nest" strip on that link — `ui/src/components/PublishDialog.tsx` |
| `doc-share-link-<nodeId>` | Documents list row ⋯ menu: "Share public link" — `ui/src/components/nest/DocumentsTab.tsx` |
| `share-link-confirm-dialog` | "Make “…” public?" — asked before Share public link makes a document public (PO-1631, `ui/src/components/SharePublicLinkConfirm.tsx`) |
| `share-link-confirm` | That dialog's "Make public" button |
| `share-link-cancel` | That dialog's Cancel button |
| `nest-request-access` | Nest header: "Request edit access" for a viewer — `ui/src/components/NestView.tsx` |
| `request-access-pending` | Dialog shown when the caller's request is already pending |
| `request-access-denied` | Dialog shown inside the hour after a denial: who, why, when asking reopens |
| `request-access-loading` | Dialog while the caller's latest request is looked up |

## Metacognition agents (`ui/src/components/MetacognitionPanel.tsx`)

| Test ID | Element |
|---|---|
| `workflows-agents-tab` | Workflows → Agents tab (shown when `/health` says `metacognition_enabled` and the caller owns or administers the nest) — `ui/src/components/WorkflowsView.tsx` |
| `metacognition-panel` | The Agents panel |
| `metacognition-agent-row` | One configured agent: persona, scope, last run |
| `metacognition-run-now` | Run now button on a row |
| `metacognition-run-cost` | Last run's proposals · tokens · est. cost · who pays |
| `metacognition-run-summary` | Last run's closing summary |
| `metacognition-add` | Make an agent document a metacognition agent |
| `metacognition-form` | The configure form |
| `metacognition-name` | Persona name input |
| `metacognition-read` | Read folders input |
| `metacognition-propose` | Propose folders input |
| `metacognition-save` | Save button |
| `run-trace-metacognition` | Persona, cost and summary atop a run's trace — `WorkflowsView.tsx` |

Many more test IDs already exist across `ui/src/` (governance dialogs, document editor, nest tabs, …) — grep for `data-testid` and document them here as page objects start using them.

## Document reader and Rich editor (`ui/src/components/DocumentEditor.tsx`, `MarkdownEditor/MarkdownEditor.tsx`)

| Test ID | Element |
|---|---|
| `document-editor-title` | The document's title: an `h1` in view mode ("Loading…" until the document loads), the Title input in edit mode |
| `document-view-surface` | View mode: the rendered body (reader) |
| `document-editor-start-edit` | View mode: Edit (switches to the Rich editor) |
| `markdown-editor-content` | Edit mode: the Rich editor's content (TipTap) |
| `document-editor-markdown-toggle` | Edit mode: Rich editor → raw markdown, at the toolbar's end |

## Annotations (`ui/src/components/ArtifactViewer.tsx`, `HighlightedTextarea.tsx`)

| Test ID | Element |
|---|---|
| `artifact-preview-frame` | Hosted artifact preview iframe (mounted once, hidden outside Preview) |
| `raw-markdown-highlights` | Mirror layer under the raw markdown textarea; commented spans are `mark[data-thread-id]` |

## Graph — context pull replay (`ui/src/components/OntologyGraphView.tsx`, `PullLog.tsx`)

| Test ID | Element |
|---|---|
| `graph-pull-list` | The Pulls tab's list of context pulls |
| `graph-pull-item` | One pull in the list (click → replay) |
| `graph-pull-trace` | The selected pull's compiled context panel |
| `graph-pull-step` | One step of the compiled context; `data-lit="true"` once replayed |
| `graph-pull-replay-button` | Replay the selected pull |
| `graph-pull-hud` | Step readout over the canvas during a replay |
| `graph-pull-edges` | The edges the replayed pull walked |
| `graph-node` | A document node on the canvas (`data-node-id`, `data-pulled="true"` when lit) |

## Table documents (`ui/src/components/TableViewer.tsx`, `TableSourceEditor.tsx`)

| Test ID | Element |
|---|---|
| `table-view-switch` | The Table / CSV switch (read and edit) |
| `table-view-table` / `table-view-csv` | Its two buttons (`aria-pressed="true"` on the chosen one) |
| `table-view` | The grid with its search, column filters and count |
| `table-grid` / `table-grid-editor` | The read-only grid / the editable grid; each body row has `data-source-row` (its CSV data-row index) |
| `table-search` | Search across all columns |
| `table-filters-toggle` | Shows the column filter row (`table-filter-row`) |
| `table-filter-<col>` | Contains filter of a text or date column |
| `table-filter-min-<col>` / `table-filter-max-<col>` | Range filter of a `:number` column |
| `table-sort-<col>` | Header sort: ascending, descending, off |
| `table-view-clear` | Clears sort and filters |
| `table-row-count` | "N rows", or "N of M rows" while filtered |
| `table-csv-source` | The raw CSV in the read view |
| `table-source-textarea` | The CSV source box in the editor |
| `table-source-issues` | The type-mismatch warning (both views) |
| `table-source-upload` | Replace from CSV / TSV |
| `table-query-input` | The table-query box in the read view |
