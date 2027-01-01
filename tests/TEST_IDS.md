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
| `my-work-tasks-loading` | Tasks tab: shown while the first load runs |
| `my-work-tasks-error` | Tasks tab: the load failed (has Retry) |
| `my-work-access-approve` | Access-request row: Give access (grants the access) |
| `my-work-access-deny` | Access-request row: Decline (opens the note dialog) |

## Server settings: Slack links (`ui/src/pages/app/settings/SlackLinksPanel.tsx`)

| Test ID | Element |
|---|---|
| `slack-links-card` | Surfaces tab: the "Slack links" card (server admins) |
| `slack-link-row-<id>` | One link: person, Slack name, workspace, status |
| `slack-link-status-<id>` | Its badge: Active / Revoked |
| `slack-link-revoke-<id>` | Revoke button (active links only) |
| `slack-link-revoke-confirm` / `slack-link-revoke-cancel` | The confirm dialog's Revoke and Cancel buttons |
| `slack-links-empty` / `slack-links-error` | Shown when no one has connected Slack / when the list fails to load |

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
| `nest-setup-section-agents` | Setup → Agents that keep it current (was Workflows → Agents, PO-1635; the metacognition panel for owners and admins when `/health` says `metacognition_enabled`) — `ui/src/components/nest/NestSetupPage.tsx` |
| `nest-setup-more` | Setup → More settings (team chat, fields and task rules, activity log, delete) — `ui/src/components/nest/NestSetupPage.tsx` |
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
| `review-actions-publish` | Top bar, a reviewer on a document awaiting review: Publish (opens "Publish document"; stored as `approved`) — `governance/ReviewActions.tsx` |
| `review-actions-request-changes` | Top bar, same: Request changes (sends it back to the author) — `governance/ReviewActions.tsx` |
| `review-actions-reject` | Top bar, same: Reject (declines it for good) — `governance/ReviewActions.tsx` |

## Annotations (`ui/src/components/ArtifactViewer.tsx`, `HighlightedTextarea.tsx`)

| Test ID | Element |
|---|---|
| `artifact-preview-frame` | Hosted artifact preview iframe (mounted once, hidden outside Preview) |
| `raw-markdown-highlights` | Mirror layer under the raw markdown textarea; commented spans are `mark[data-thread-id]` |
| `document-editor-comments-toggle` | Document top bar: show or hide the comments rail (`aria-pressed`) — `DocumentEditor.tsx` |
| `document-comments-rail` | The rail beside a document that holds the outline or the comments — `DocumentEditor.tsx` |
| `document-comments-resize` | The rail's left edge while comments are open: drag, arrow keys or double-click to resize — `DocumentEditor.tsx` |
| `annotations-panel` | The comments panel — `AnnotationsPanel.tsx` |
| `annotations-new` | The comment box; absent for someone the panel is read-only for — `AnnotationsPanel.tsx` |

## Reactions (`ui/src/components/chat/Reactions.tsx`)

| Test ID | Element |
|---|---|
| `reaction-add` | Add a reaction button on a chat message, a document comment or a stream post |
| `reaction-picker` | The emoji picker it opens |

## Chat attachments (`ui/src/components/chat/ChatComposer.tsx`, `MessageAttachments.tsx`)

| Test ID | Element |
|---|---|
| `chat-attach` | The composer's paperclip button |
| `chat-attach-input` | The hidden file input it opens |
| `chat-attach-chip` | One chosen file, before the message is sent |
| `chat-attach-remove` | The chip's Remove button |
| `chat-attach-error` | Why a file was refused (`role="alert"`) |
| `message-attachments` | The files under a sent message |
| `message-attachment` | One file in it, with its "Preview <file name>" button |
| `attachment-preview` | The dialog that shows a sent file over the chat |
| `attachment-download` | The dialog's Download link |

## Definitions (`ui/src/components/DefinitionsPage.tsx`)

| Test ID | Element |
|---|---|
| `definitions-row` | One term's row |
| `definitions-delete` | The row's trash icon |
| `definitions-delete-dialog` | The confirmation before a term is deleted |
| `definitions-delete-confirm` | The dialog's Delete button |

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

## Distill (`ui/src/pages/app/distill/page.tsx`, `ui/src/components/distill/`, `ui/src/components/connections/`)

| Test ID | Element |
|---|---|
| `distill-page` | The Distill page |
| `distill-nest-select` | Nest picker |
| `distill-new-nest-name` | Name of the new nest, when the picker is on "Create a new nest"; empty uses the name of the source |
| `distill-tab-{kind}` | Source tab (`github`, `site`, `gdrive`, `mcp`) |
| `distill-form` | The shared distill form: the Repeat box, the tabs, the progress |
| `distill-form-card` | Distill tab card: Nest, When and Source |
| `distill-repeat` | The When part: Run once now or Repeat on a schedule (name, how often, time and day); not shown on the MCP tab |
| `distill-when-once` / `distill-when-repeat` | The two choices of When |
| `distill-mcp-endpoint` | MCP tab: the server MCP endpoint, the Claude Code command and example asks |
| `distill-gdrive-off` | Google Drive tab when the server has no Google client |
| `distill-gdrive-files` | List of the Drive folders and files that match the search: the first 5 |
| `distill-gdrive-files-more` | "Show all N" button when there are more than 5 |
| `distill-gdrive-files-all` | All the matches, in the dialog |
| `distill-gdrive-files-search` / `distill-gdrive-files-sort` | Search and Sort by in the dialog |
| `distill-gdrive-files-filter-{id}` | Quick filter chips in the dialog (`all`, and per list: `private`, `public`; `mine`, `shared`, `folders`) |
| `distill-gdrive-picked` | The Drive folder or file to distill, with Change |
| `distill-job` | The job on show: its source, progress and drafts |
| `distill-view-{view}` | Page tab: `distill` (the form and the recent runs) or `schedules` |
| `distill-schedules-tab` | Schedules tab: the filter and the list |
| `distill-schedules-filter` | Filter chips: Active, Inactive, Deleted, All (each with its count) |
| `distill-schedules-filter-{value}` | One filter chip (`active`, `inactive`, `deleted`, `all`) |
| `distill-schedules-new` | New schedule: opens the Distill tab with Repeat on |
| `distill-schedule-toggle` | The head of a schedule card: opens and closes its run history |
| `distill-schedule-runs` | The run history of a schedule (the last 20 runs) |
| `distill-schedule-run` | One run in the history, with Open |
| `distill-schedule-edit` | Edit button of a schedule card |
| `distill-schedule-edit-dialog` / `distill-schedule-edit-save` | The Edit dialog (name and timing) and its Save |
| `distill-schedules` | The schedules that the filter shows |
| `distill-schedule-{status}` | One schedule row: `active` and `inactive` (Run now, Pause or Resume, Delete), `deleted` (Restore, Delete for good) |
| `distill-schedule-delete-dialog` / `distill-schedule-delete-confirm` | The dialog that Delete for good opens, and its confirm button |
| `distill-schedules-empty` | Text when the filter shows no schedule |
| `distill-schedule-nest` | The nest of a schedule card, as a link that opens the nest |
| `nest-distill-schedules` | Nest header badge: "Scheduled (n)" or "Schedules paused"; shown to editors when schedules write into the nest |
| `nest-distill-schedule-list` | The badge's list of those schedules, with a link to the Schedules tab |
| `connection-card-{provider}` | Connection card (`github`, `google`); not shown without the server's app or client |
| `connection-connect-{provider}` | Connect, Refresh or Reconnect link |
| `distill-github-repos` | List of the connected repositories: the first 5 |
| `distill-github-repos-more` | "Show all N" button when there are more than 5 repositories |
| `distill-github-repos-all` | All the repositories, in the dialog |
| `distill-github-repos-search` / `distill-github-repos-sort` | Search and Sort by in the dialog |
| `distill-github-repos-filter-{id}` | Quick filter chips in the dialog (`all`, and per list: `private`, `public`; `mine`, `shared`, `folders`) |
| `distill-private-notice` | Notice for a private repository |
| `distill-error` | Refusal of the last start |
| `distill-next-step` | Next step for a refusal (connect, refresh or reconnect) |
| `distill-progress` | Progress of the job (also on the welcome screen) |
| `distill-result` | Links to the drafts |
| `distill-agent-prompt` | Prompt for the person's own agent |
| `distill-agent-connect` | MCP URL of the nest and the Connect dialog, next to the agent prompt |
| `distill-recent-runs` | The last 10 runs |

## Welcome screen (`ui/src/components/WelcomeScreen.tsx`)

| testid | Element |
|---|---|
| `welcome-screen` / `welcome-skip` / `welcome-done` | The screen, its Skip and its Done |
| `setup-checklist` | The setup checklist, once the nest exists |
| `checklist-{item}` | One checklist item (`website`, `sources`, `connected`, `asked`); `data-done` says whether it is done |
| `welcome-step-{step}` | One step (`website`, `learn`, `check`, `ask`, `recipe`, `sources`, `connect`, `invite`); `data-state` is `open`, `done` or `closed` |
| `welcome-website` / `welcome-build` | The website box and Build my nest (Read my website once the nest exists) |
| `welcome-role-{role}` | A role chip (`developer`, `marketer`, `product`, `strategy`, `operations`, `service`) |
| `welcome-learn-next` | Check the facts, once the site has been read |
| `welcome-learn-idle` | Watch it learn when no website is being read in this tab: one line, Read my website (opens step 1) and Skip |
| `fact-{nodeId}` / `fact-approve-{nodeId}` / `fact-remove-{nodeId}` | One fact card, its Looks right and its Remove; `data-verdict` is `approved` or `removed` once decided |
| `welcome-check-next` | Continue after the facts |
| `welcome-ask` | Ask Hootie about the nest |
| `welcome-recipe-{id}` / `welcome-recipe-next` | A recipe card (`product-factory`, `gtm-factory`, `operations`, `ideation`, `blank`) and the step's button: Set up my nest, or Continue once a recipe is set up or the step has nothing to set up |
| `welcome-recipe-elsewhere` | Pick what this nest is for, when the screen's nest is not the one Create my nest made: one line and Continue, no cards |
| `recipe-applied` | What the recipe added, or why it was not set up (the cards then stay usable for another try) |
| `welcome-source-upload` / `welcome-upload-input` / `welcome-uploaded` | Upload files, its file input, and the count of files added |
| `welcome-source-{github,gdrive}` | GitHub repo and Google Drive; shown only when the server switches them on |
| `welcome-connect-claude` / `welcome-connect-fallback` | The Claude card and its custom connector fallback |
| `welcome-tool-{id}` / `other-tool-{id}` | Another AI tool's button and its steps (`chatgpt`, `gemini-cli`, `cursor`) |
| `welcome-connect-advanced` | Advanced: the MCP URL, API keys and every agent tile (`tile-{id}`, `connection-{id}`) |
| `welcome-reviewer` / `welcome-invite` / `welcome-invited` | The reviewer's email, Invite, and the line once invited |
| `welcome-later` | Keep it up to date from Slack, once the nest is a few days old |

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

## Memory (`ui/src/pages/nest/memory/`, `ui/src/pages/app/control-room/Memory.tsx`)

| ID | Element |
|---|---|
| `memory-page` | Root of Nest → Setup → Memory (`/nest/:id/setup/memory`), inside Setup section 3 |
| `nest-setup-section-<n>` | A Setup section by its number (beside `nest-setup-section-<id>`); 3 is Memory for an owner |
| `memory-strip` / `memory-strip-cost` / `memory-strip-budget` | The strip; "AI cost this month $X of $Y cap"; "Review budget this week N of M digest lines · K left" |
| `memory-learn-table` / `memory-forget-table` | The two tables (`columnheader` roles; Backlog only on Forget) |
| `memory-skeleton-row` | One of 3 skeleton rows while a list loads (also in the Control room table) |
| `memory-learn-empty` / `memory-forget-empty` | Empty states (starters with "Set up with Hootie", "Add a Learn rule", "Add a Forget rule") |
| `memory-error` | Error callout above the tables, with `Retry` |
| `memory-rule-row` | One rule row; `data-stale="true"` when shown from a failed refresh; buttons `Pause`, `Resume`, `Run now` |
| `memory-rule-page` | One rule's page (Runs, Kept, Retired tabs) |
| `memory-forget-editor` / `memory-forget-samples` | Add a Forget rule; its "Show 3 sample verdicts" result |
| `memory-digest-pane` / `memory-digest-headline` | My Work → a Forget digest's pane and headline |
| `memory-digest-line` | One digest line (a `checkbox` unless withdrawn) |
| `memory-digest-approve` | "Approve N" / "Keep all N"; disabled while loading |
| `memory-digest-skeleton` / `memory-digest-skeleton-headline` / `memory-digest-skeleton-line` | The pane skeleton |
| `memory-digest-error` | "Couldn't approve. Nothing was changed. Try again." |
| `control-room-memory` / `control-room-memory-table` / `control-room-memory-row` / `control-room-memory-error` / `control-room-memory-strip` | Control room → Memory |

## Link embeds (PO-1855; `ui/src/components/DocumentViewer.tsx`, `MarkdownEditor/extensions/WikiLink.ts`, the embed component)

To be added with the feature. The suites `link-embeds` and `make-tasks` use them.

| Test ID | Element |
|---|---|
| `wiki-embed-toggle` | The + / − right after a `[[link]]` (read view and editor). Carries `data-wiki-target="<node id>"` and `aria-expanded` (`"true"` while its embed is open). Absent for a node the person can't open, a deleted node, at the third level and on a link to a node already open above |
| `wiki-embed` | The embed under the line. Carries `data-wiki-target="<node id>"` |
| `wiki-embed-header` | Its header: collapse chevron, title, type ("Task" / "Document"), a task's status, assignee and due chips, and Open |
| `wiki-embed-collapse` | The header's chevron (closes the embed) |
| `wiki-embed-body` | The node's text (contenteditable, or holding the editor, when the person may edit the node) |
| `wiki-embed-status` | The line under the body ("Saved to the task", …) |

The selection menu's "Make N tasks" / "Make document" buttons, the toasts and the embed's messages ("Opening…", "Couldn't open this item", "1 item you can't open", "Read only · you can view this task", "Your draft · In review", "Published · version N", "This item was deleted") are found by their words, as the tickets give them.
