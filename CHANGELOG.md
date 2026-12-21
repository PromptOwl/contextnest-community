# @promptowl/contextnest-community

## 4.5.0

### Minor Changes

- Naming someone on a document who cannot edit it now offers, right after the save, to add them (PO-1788). An @mention in a document or a comment on it, or a new task assignee, who cannot edit the document brings up one popup: Add to this document (a document share at edit level, for the owner or a nest admin), Add to the nest (the ordinary nest share at edit level: a new collaborator for any sharer, or a reader's level change for the owner or an admin), or Not now (nothing granted; the popup does not come back for that person on that document this session). Someone who may do neither sees Ask an owner: an invite ask for someone outside the nest, or, new, a request that someone in the nest may edit that document. Several people named at once share one popup with Apply to all. This now covers readers and people who cannot open the document, not only people outside the nest. A naming still grants nothing, and every choice is the existing share route with its billing confirm, notification and cap. The write's report is now `needs_access: [{ name, email, display_name, in_nest, can_add }]` with `node_id` and `nest_level`; `not_in_nest` and `invite_action` stay beside it for people outside the nest; MCP `context_create`, `context_update` and `context_comment` carry it and name `context_grant`, `context_share_nest` or `context_request_access` (now with `invite` and `id` for someone in the nest). `POST /nests/:id/access-requests` takes `node_id` with `invite_email` for the same ask.
- The Agents room shows agents handing off to each other in chat. A person can stop the agents working in a thread and invite an agent into a channel (PO-1655).
- A view's app opens full screen with Hootie beside it (With Hootie, or ?app=hootie). Hootie takes "this app" to mean the open app, every change goes on the one Confirm card, and the app reloads after a confirmed change.
- Approve always, on a short leash. A person who may approve can let the nest agent's new documents in one public channel be saved under their name without asking: from the suggestion card ("Approve always here") or the agent's panel, signed in to the app only. Never edits, never prime, always-included or governed documents, never private channels, at most `CHANNEL_APPROVE_ALWAYS_PER_HOUR` (default 5) an hour. Each save is checked by the server just before it happens, with the person's own approve rights at that moment; a failed check leaves the card for a person and says why. Each save is posted in the channel with Undo (archives it, history kept) and noted in My Work. It ends after 90 days, when the person leaves the channel or loses approve rights, or when two saves in a row are undone. Owners and admins see every one in nest settings, with Off. REST `/nests/:id/channels/:name/approve-always` and `/nests/:id/approve-always`; card decisions `approve_always` and `undo`; MCP `context_channel_watch` actions `approve_always`, `approve_always_off`. Turning it off needs no post right, so an owner or admin can end it in an archived channel. The hourly limit holds when two cards save at once, and a refused turn-on (409) no longer adds the person to the channel.
- Cold start in channels, story 5 (PO-1553): behind `CHANNEL_TURN_CHECK` (off by default), a small model checks every few messages whether a channel's talk holds something settled, and only a yes starts the nest agent's full run. Joined to one check a minute per channel, a daily limit per nest shown in the channel header, one check across server processes, and a ledger row per check with counts and cost, never text.
- Chat replies sit inline under the post (PO-1790). Reply opens the thread in the timeline, with no side pane and no hover icon. A link to a reply opens it in place.
- The control room in chat lists the nest's keep-current agents and their health. Owners and admins can read and set an agent's schedule with the context_metacognition_schedule MCP tool, when the workflow plane is on (PO-1666).
- Distill on a schedule, from Google Drive, and from your own agent over MCP. The welcome screen now shows the same distill form as the Distill page. A new Google Drive tab distills a Drive folder (its 20 last-changed Docs, text and Markdown files) or one file, with the person's Google Drive connection (`GOOGLE_DRIVE_CLIENT_ID` / `GOOGLE_DRIVE_CLIENT_SECRET`, also under Settings → Features). The MCP tab no longer makes an agent prompt: it shows the server MCP endpoint (`/mcp`), the Claude Code command and example asks. The agent calls `context_distill` with a site, GitHub or Google Drive URL, and the server runs the same job as the page; `context_distill` and `POST /onboarding/distill` now also take a Google Drive folder or file link. "Repeat on a schedule" saves a distill with a name and a time: every N hours, each day or one day each week, in the person's time zone. Each run reads only content that is new since the last run, writes its drafts into `distilled/<name>/<date-time>`, and with nothing new makes no model call. The Distill page has a Schedules tab: it shows the active schedules, with a filter for inactive (paused) and deleted ones. Active and inactive ones have Run now, Pause or Resume, and Delete; the third failed run in a row pauses a schedule. Delete moves a schedule to Deleted, where Restore brings it back paused and "Delete for good" removes it (migration 113: `deleted_at`). With "Create a new nest", the Distill page asks for the name of the new nest (empty: the name of the source). Each schedule card names its nest as a link, and a nest's header shows a "Scheduled" badge to its editors with the schedules that write into it (`GET /nests/:nestId/distill-schedules`; another person's source is not shown). A schedule can be edited (name and timing), and a click on its card shows its last 20 runs (migration 114: `distill_jobs.schedule_id`; `GET /distill/schedules/:id/runs`). The GitHub and Drive lists show 5 items, and "Show all" opens a dialog with search, sort and quick filters (Drive: folders first, Mine, Shared with me, Folders). New: `/distill/schedules` routes (with `POST /:id/restore`), `GET /connections/google/files`, migration 112. A schedule can read a private GitHub repository: the GitHub connection now keeps the person's refresh token (encrypted), and the server renews the 24-hour access check with it when a private read needs it, so neither a schedule nor a manual distill needs a browser refresh. A connection made before this change must connect again once. A schedule cannot use the agent prompt.
- New **Distill** page (`/distill`): turn a GitHub repository or a site into draft documents in any nest that you can edit. It shows the progress, links to the drafts, and lists your last 10 runs. When you may create nests, the nest picker starts on **Create a new nest**: the distill creates a nest with the name of the source. The Getting started screen links to it.

  Connect GitHub to distill a private repository. A server admin registers one GitHub App (Server settings → Features → GitHub App for Distill) and a person connects an account on the page. The server stores the list of repositories that the person can read and no token. A private read needs a check that is younger than 24 hours; Refresh makes a new check. New routes: `/distill/jobs` and `/connections`. New settings: `GITHUB_APP_ID`, `GITHUB_APP_SLUG`, `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET` and `GITHUB_APP_PRIVATE_KEY`.

  A GitHub distill now reads more: a scan of the repository and at most 30 ranked files, all at one commit, in at most 10 model chunks (it was 6). Secrets and email addresses are removed from repository text before a model call, and from every distilled draft, so a draft of a site shows `[email-redacted]` in place of an address.

  The distill no longer uses PromptOwl credits. It uses the nest's own model key, then the server's model gateway (Server settings → Hootie → Model gateway), on every plan. Without either, it gives a prompt for your own agent. The Model gateway card now shows on every plan; without `byok`, only the distill uses it. New setting `DISTILL_SERVER_KEY_ONLY` for the PromptOwl-hosted server: the distill uses only the server's model gateway. Set it to `true` on nest.promptowl.ai before this version goes there. Without it, the hosted server takes a nest's own key first.

  A third source on the Distill page, **MCP**: describe content outside ContextNest (a Notion page, a Slack channel, a folder), and the page gives a prompt for your own agent. The agent reads the content with its own MCP servers and writes the drafts into the nest. The server never connects to those servers. MCP `context_create` has a new `publish` field: `publish: false` always writes a draft, and every agent prompt of the distill asks for it.

  `POST /onboarding/distill` and `context_distill` take the same input as before. Jobs have two new fields, `source_kind` and `error_code`. Migrations 102 and 103 on SQLite and Postgres.

- Editors are paid seats (po-1807). A seat is anyone who writes or approves: nest owners, admins, reviewers, editors, server admins and the license owner. Viewers, agents and access keys stay free. The separate editor count is gone: an editor takes a seat from the plan's seat limit, on licensed servers and in the unlicensed Free tier (10 seats). Nobody loses access when existing editors take a server over its limit; only new seats are refused. Settings → License shows one Seats row, the billing confirm reads "Viewer → Seat", and the plan-limit message says "seats (people who author or approve)". `GET /admin/license` no longer returns `subscribers`; the 402 `limit` is `users` or `account_owners`; the 409 classes are `viewer` / `user`; the license check-in sends editors in `users` and `subscribers: 0`. The license setup page now says new keys are Free for up to 10 users.

  The `stewards.yaml` sync (`POST /nests/:id/stewards/sync`) now checks seats like every other grant: a new editor, reviewer or admin asks for the billing confirm and is refused past the plan limit, and a refused sync changes nothing.

- Every nest starts ready (PO-1853). A new nest has a public #general, and everyone added to the nest is in it; migration `122_general_channels` gives existing nests one (`GENERAL_CHANNEL`, on with team chat). A nest with chat turned off gets #general when chat is turned on. Being added to a nest needs no Accept: the invite is a notice in My Work, and a shared nest card has Leave nest. A channel's Members list offers to add someone who is not in the nest. An admin can make a team from the nest's people (REST and MCP `context_nest_teams` create). Empty pages share one empty state with a next step that fits the role.
- Hootie on Home builds, changes and launches apps (a table, a page and a view) behind one Confirm card (PO-1653).
- Hootie on Home answers across every nest you can read. No nest picker: Hootie chooses the nest(s) from the question, every source says which nest it is from, and picking a nest with `/` still narrows it as before. "What's on my plate?" answers with the Home rail's own tasks and decisions as a card. Hootie's reads on Home are the product's own MCP tools, generated from the MCP registry and run as you. Server: `POST /hootie/chat` (session only).
- Hootie leads on Home: a briefing of what changed and what waits for you, event cards, and next-step chips that open the document they name. A line can be snoozed. It is on by default. HOOTIE_PROACTIVE=false (or the superadmin setting) makes Hootie wait to be asked, and each person can turn it off from the briefing card (PO-1654).
- Hootie on Home makes the changes you ask for after one Confirm. Any write the product has (create, update, assign, comment, delete, …) and messages to people (a DM, a channel post, a thread reply) are proposed on one card that shows what runs, where, for whom and the exact text; Confirm runs it as you, Edit changes the text, Cancel drops it. Removals ask twice. Read-only members are told who can make the change. Server: `POST /hootie/confirm`.
- Hootie on Home can use the outside tools a nest connected for its agents (MCP servers with their allowed tools and token), for the nest's owner and admins. Every outside tool waits on the confirm card unless the owner marked it as a read (`read_tools`); what the outside server says about its own tools decides nothing.
- Hootie on Home follows the nests' own skills (published `skill` documents in nests you can read, cited when used) and shows a nest's views and apps inline in its answer. An owner or admin can let the nest's editors or readers use a connected MCP server's read tools from Hootie (`hootie_use` and `read_tools` in the agent's MCP server config; admins only by default, and nobody below admin gets a tool that changes something). Skill names and descriptions reach Hootie as fenced data.
- Hootie takes governed instructions in layers: the organization's (a server admin drafts, tries and publishes them, with history), each nest's always-include documents, and each person's own layer (live at once, changes only that person's answers). Read and save them in Account and Server settings, at /hootie/instructions, or with the context_hootie_instructions MCP tool (PO-1656).
- Mentions (PO-1650): @hootie is found and offered in the picker, the box shows names instead of emails, and the first key after a pick stays in place.
- @hootie in a channel (PO-1661) answers at once: a working reply appears in the post's thread and the answer streams into it. A since-reader gets the settled answer. An answer whose server stopped is settled after the longest turn, and an answer that opens a thread stays its first message.
- Hootie's prompts, tool definitions and helper documents live in one system nest on each server, read by one loader. Nobody can delete, archive or share the system nest, and nobody can hire an agent into it: it holds every person's own instructions (PO-1667).
- Every Hootie answer can show what shaped it: the instructions, the skill, the sources, the tools and the access it used (PO-1657).
- My Work fast and live (rollup 3: PO-1685, PO-1684, PO-1687, PO-1680, PO-1681). New `GET /me/events`: a per-person live stream that says `work.changed` and `chat.changed` (they carry no ids, titles or nests) and carries the nest's live chat as `chat.event` frames, only to people who may hear them. A browser holds one live stream in all, shared by its tabs, so any number of Chat tabs works over HTTP/1.1. My Work, My Drafts (Sent back), the nest's Stream and review queue, the review pane and Home's Stream update within about a second of a review, a send-back, a withdrawal, a mention or a DM, without a reload; their 30 s polls are gone. Review lists and notifications read titles from the index, the inbox access check is one batch per nest, and migration 116 adds the inbox, approve clear-out and stream indexes (built `CONCURRENTLY` on Postgres under an advisory lock). `DB_POOL_MAX` below 2 is refused at startup. The nest chat stream (`/nests/:id/chat/events`) stays for API clients: at the per-person cap the oldest stream ends and the newest wins. Live streams assume one server instance.
- PostHog analytics in the nest app no longer sends nest content. A server with `POSTHOG_KEY` set now sends less: no autocapture, session recordings, heatmaps, surveys, web vitals or exception capture, and no page titles. Every same-origin URL is cut to its route shape (`/nest/:id`). A signed-in person is identified by a hash of the server's origin and their email, and signing out forgets them. The app records funnel events (account created, nest created, document created, teammate invited, collaborator added, connect opened) with kinds only, never names or titles.
- One nest shape, story 3 (PO-1635): one Setup page per nest. The header's Setup button opens a single page with five numbered sections in order: Template (the recipe the nest started from), Sources (Slack conversations bound to the nest and distills of a site or repo, with Add a source and Distill again), Agents that keep it current (the metacognition panel, moved here from Workflows → Agents), Who can read it and how changes are reviewed (visibility, people, review; Collaborators, Instructions and review settings open in place), and Where it opens. Team chat, fields and task rules, the activity log and delete sit under More settings. An editor gets Sources, Agents and a read-only Who can read it; a read-only member gets no Setup. New read `GET /nests/:id/setup` and MCP tool `context_nest_setup`. Old links keep working: `?tab=collaborators`, `instructions`, `settings`, `fields`, `stewards` and Workflows `?tab=agents` land on the matching part of Setup. Red-team fix (2026-12-07): who gets Setup is the server's answer. `GET /nests/:id` carries `setup` (`{ role, sections }` or `null`) from the rule `GET /nests/:id/setup` refuses by, the app shows the Setup entry and draws the sections from it, and a refused or failed read says why instead of a spinner. A read-only member who reviews drafts no longer sees a Setup entry.
- One nest shape, story 2 (PO-1629): the nest's Stream holds what the Activity, Review queue and External edits tabs used to. Filters: Needs your decision (with a count of what you may decide), Everything, Documents, Apps and tables, Agents, Made outside the app, People. A draft in review shows its changed lines with Publish / Edit / Reject; an edit made outside the app is labelled so, with Accept / Reject; both use the existing endpoints, and what was decided moves under "Earlier, already decided" with who decided. The count on the Stream switch is what waits on you. New: `GET /nests/:id/stream` (`?filter=`, `?count=1`), MCP `context_nest_stream` and `context_external_edit_decide`. Only documents the caller can read are listed or counted. Old `?tab=review` links open Needs your decision, `?tab=external-edits` Made outside the app; `?review=<node>` opens that document. The nest Stream works whether or not `EXPERIMENTAL_DOC_STREAM` is set (the cross-nest `/me/stream` still follows it). The Views menu no longer lists Review queue and External edits. Stream lists documents only: creating a direct message, a group conversation or a channel is not an item. Fixed: the document stream (the nest Stream and `/me/stream`) listed a nest's DMs, group conversations and private channels to every member who reads the whole nest, not only to their members. Red-team fixes (2026-12-07): what waits on a person in a nest has one answer (`waitingOn`), read by the Stream badge, the Needs your decision filter, the Home rail and MCP; it now includes the deletion and access requests that person decides, which show in Stream as items. The count and the list are no longer cut at 50: the count runs over the review scan window and both lists page (`pending_limit` / `pending_offset`, `limit` / `offset` with `activity_next_offset`). Filters are applied before the page is cut, and Needs your decision returns no ordinary activity. `GET /nests/:id/stream` sits behind the licence gate like `/review-queue` and `/feed`. A share-grant-only reader no longer gets a Stream tab. On a phone the filters are one scrolling row. Removed the unused Review and External edits tab components and the per-open external-edit count request. Home's Needs your decision reads a new My Work section, `decisions` (REST `?sections=decisions`, MCP `context_my_work`), built from the same function; it replaces the `external` section added in PO-1628, and a click on a decision opens its nest's Stream on every server (no longer depends on `EXPERIMENTAL_DOC_STREAM`).

  Fixed (PO-1629, found on the red-team recording): the Documents header said "50 waiting on your review" while the Stream, its tab and Home said 56; it counted the review queue the page fetched, cut at 50. It now shows the Stream's own count, "56 waiting on your decision". Home's Needs your decision count, its "N more" line and each pinned nest's "N to decide" read the new `decisions_total` / `decisions_by_nest` of `GET /me/work?sections=decisions` instead of the length of the rows (at most 100). What waits is listed in one order on the Stream, Home and MCP: newest first, and a batch submitted in the same second by title, descending (it read Office note 45, 46, 47 …).

- One nest shape, story 1 (PO-1627): a nest has three views, Chat, Documents and Stream, behind one switch in its header, on the nest page and on its Chat page. Each nest opens on the view its owner picks: a new `opens_on` setting (`chat`, `documents` (default) or `stream`) on `GET/PATCH /nests/:id/settings`, carried as `nest.opens_on` on `GET /nests/:id`, and the MCP tool `context_opens_on` (migration 107 adds `nests.opens_on`). Instructions, Collaborators, Settings and the activity log are no longer tabs: the header's Setup button opens them as sections, with Where it opens first; a read-only member gets the three views and no Setup. Old links keep working: `?tab=activity`, `review` and `external-edits` open Stream; `?tab=settings`, `collaborators`, `instructions`, `fields` and `stewards` open Setup on that section.
- Pin anything you open (One nest shape, story 5). Boards, views, tables and artifacts (dashboards) now pin as tiles beside apps: on Home's Apps with their nest's name, and in the nest's Apps row with what they are. Documents pin as a list under Pinned, in the nest and on Home. A Pin action is on the board header and the artifact header too. Unpin shows without hover on a touch screen. A pinned item you lost access to disappears without a trace. Server: `kind` and `tile` on each pin, board pins as `board:<id>`, `documents` on `GET /me/apps`; MCP: `context_app_pins` and `context_app_pin` cover every kind.
- **Behaviour change: telemetry is now off by default on a self-hosted server.** A server that never set `TELEMETRY_ENABLED` stops sending usage counts to PromptOwl after this upgrade; set `TELEMETRY_ENABLED=true` (or turn on Usage telemetry in Server settings → Features) to keep sending them. Product analytics works wherever telemetry is on. `TELEMETRY_ENABLED` now defaults to off, and PromptOwl's own Cloud Run deploys (dev and prod) set it to `true`; a self-hosted server sends no usage counts and no product analytics unless its operator sets `TELEMETRY_ENABLED=true` or turns on Usage telemetry in Server settings → Features, which now takes effect without a restart. The license check is separate and unchanged. PostHog was silent everywhere because `POSTHOG_KEY` defaulted to empty, which meant off; it now defaults to PromptOwl's PostHog project, and an operator can still set their own `POSTHOG_KEY`. Every app page, nest tab, nest and document now counts as its own page view (the 18 app pages used to share one, and switching documents sent none), with the app page or tab in a `tab` property; the sign-in and license setup screens report as `login` and `license_setup` instead of the page behind them. Events are tagged `site: contextnest_app`, and PostHog's Conversations chat widget is pinned off so it can't appear inside the app. Nest content is still never sent: no session recording, autocapture, page titles or URL queries.
- A private channel's own nest (PO-1555) is listed under its parent nest in the rail, All nests and the sidebar, and Getting started skips it.
- Approvals in Slack ([Engineering Ops task](https://nest.promptowl.ai/nest/0918c6ae-07a2-4ba2-b0b8-cd8f254b23a2?doc=nodes%2Fprojects%2Ftasks%2Fcommunity-nest-reviewers-get-approval-requests-as-slack-dms-and-decide-them-there-after-they-connect)). A document submitted for review now reaches each reviewer who is linked to Slack as a DM from the Nest app, with Approve, Request changes and Reject (the last two ask for a note) and Open in ContextNest. A click counts only from that person, in their own DM, on the version the DM was sent for; an edit that lands first moves the DM to the new version instead. Every copy is updated in place when the review is decided anywhere, the submitter gets the verdict, bursts become one summary, SLA escalations reply "Overdue", and disconnecting marks open DMs "No longer connected". Admins can turn it off with `approvals_dm` in Surfaces settings; each person can turn theirs off on the Account page. Email is unchanged.
- Connect Slack ([Engineering Ops task](https://nest.promptowl.ai/nest/0918c6ae-07a2-4ba2-b0b8-cd8f254b23a2?doc=nodes%2Fprojects%2Ftasks%2Fcommunity-nest-reviewers-get-approval-requests-as-slack-dms-and-decide-them-there-after-they-connect)): the Account page has a Slack card where each person connects their own Slack account with Sign in with Slack, as the Google Drive plugin connects a Google account. The emails don't have to match. The card shows "Connected as @name in Workspace", a switch for Slack notifications, and Disconnect; a link an administrator revoked shows Reconnect. Guests, bots, deactivated users and people outside the organization are refused, and no Slack token is kept: the person's token is revoked right after sign-in. New: `GET`, `PATCH` and `DELETE /surfaces/slack/connection`, `GET /surfaces/slack/connect/start` and the `/surfaces/slack/oauth/callback/connect` return. Migration 117 adds the `oauth` link method and the per-person switch.

  No change to the Slack app is needed. The manifest still declares no user scopes: Slack accepts Sign in with Slack's `openid`, `email` and `profile` without them, so an existing app works with Connect Slack as it is.

- Slack linking gives nest access only as the owner chooses. A nest setting, `slack_link_access`, decides what happens when someone links their Slack account from a card in a nest they cannot open: `ask_owner` (the default for new nests) files an access request that the owner and admins approve or deny, `automatic` makes them a viewer at once as before, and `off` gives nothing. Set it in the nest's Settings ("Slack account links") or over REST (`PATCH /nests/:id/settings`). A private DM nest or a channel's own nest never gives access this way. On upgrade, nests already bound to a Slack channel keep `automatic`; all others ask the owner.
- A view app can know who is signed in (PO-1770). Tag a view `view:viewer` and each of its app frames gets the person viewing as `<script type="application/json" id="nest-viewer">{"id","email","name"}</script>`, next to `nest-data`, so the app can assign work to them. Opt-in per view, read from the approved version; only the viewer's own identity, only for members, only when the frame gets data. Without the tag nothing changes; `/p` never carries it.

### Patch Changes

- A person who loses a nest is told in an account-level notice (migration `121_account_notices`, nullable `nest_id` on notifications), shown in My Work, the inbox and MCP `context_my_work`.
- The All nests page is headed with the community's name (Settings → Community name), or the licence organization when no name is set, instead of always "Your Community Server", which stays as the fallback. `/health` carries `community_name` (null when unset).
- The billing confirmation no longer tells one organization about another's people. Sharing a nest, a document, a team or a steward role as an editor or user asks first whether or not the person already holds that seat somewhere else on the server, and the answer (REST `409 billing_confirm`, MCP `BILLING_CONFIRMATION_REQUIRED`) is the same whether or not the address has an account: no user id, and `from` is this grant's own starting level. Billing is unchanged: each person is still billed once. The plan limit is now checked after the confirmation.
- Dollar amounts in a document read as written. "Client dinners up to $100 per person (was $80)" no longer turns into italic math in the read view, the editor's Preview, version history or the public reader. A single-dollar span is read as money when there is a space just inside either dollar or a digit right after the closing one; otherwise it is math, so `$x^2$`, `$2x + 3$`, `$1/2$`and`$$…$$` blocks still typeset.
- Edit & publish publishes the reviewer's edit and nothing newer: if the author saves in between, it answers 409 and the submission stays in review.
- Live chat no longer re-checks every connected reader's nest and channel access on every message: the cached answer is dropped only when the person is added to or removed from the nest.
- Hootie in a channel answers only from what every person who reads the channel can read. One turn builder now prepares every Hootie turn (PO-1756, PO-1757).
- Channel Hootie proposes its writes on the same Confirm card as Home. Only the person who asked sees the card and can confirm it (PO-1670).
- Hootie's Confirm asks the second time when an edit on the card turns the action into a removal or an access change, for example a status edited from draft to archived. Before, only the action as first drawn decided it.
- Hootie's Confirm runs an action named more than once in one request with the first entry's edits, not the last one's (PO-1730).
- Hootie reads its tool, prompt and helper documents when they have Windows line endings (CRLF). Before, a Windows checkout lost every document's settings, so Hootie had no MCP tools.
- A Hootie turn that context_ask_nest starts from a nest-scoped or agent key no longer acts with an org contributor's full credential. A turn that a signed-in person starts is unchanged.
- One runner serves every Hootie turn. A nest's Hootie panel and its channels use Home's providers, scoped to that nest (PO-1668, PO-1669).
- A document with an image whose alt text or title is only a number, such as `![390](…)`, opens in the editor again. It used to crash with "t.replace is not a function", because the editor reads a number-like alt text as a number. The image now saves back exactly as written.
- A nest imported from a zip made on macOS keeps its CONTEXT.md as the nest's instructions (PO-1022). The import now skips the `__MACOSX` folder that macOS Compress adds. Before, that folder stopped the import from removing the zip's wrapper folder, so CONTEXT.md went into a subfolder and the `._` files from macOS became documents.
- Fix: an MCP connection (a metacognition agent's, or Hootie's outside tools) closed while the outside server was still sending no longer crashes the server process; the request is hung up instead.
- Skill and agent pages no longer show the "Orchestrator fetch" box with a raw `GET …/nests/<id>/runnables` URL. The `/runnables` API is unchanged and documented in API.md.
- A browser tab that cannot open the live My Work stream (a plain-HTTP LAN host without Web Locks, or nobody signed in) re-reads its counts every 30 seconds, as before the stream, instead of every 90.
- The eye button on a secret field in Server settings (Surfaces buffer key, Slack client secret and signing secret, and the other write-only keys) is disabled while the box is empty, with a tooltip that says saved values stay hidden. A saved secret is never sent back to the browser, so before this change the button did nothing (PO-1525).
- The New Task dialog gives the Description more room: the field starts taller (20rem, from 16rem) and still resizes. The editor's Outline toggle and its popover, which opened over the description, are not shown in this dialog. The document page keeps Outline (PO-1563).
- A public channel's Members panel now says that posting does not join the channel, and that only the people who joined keep access if it is made private. The Make private menu item says the same (PO-1565).
- A view-only member of a governed nest no longer reads unpublished drafts. A `read` collaborator, a team viewer, a nest-scope viewer steward or a `read` share grantee now gets the approved version of each document in the reader, search, lists, the census, version history, `/context`, bundle exports, PDFs, tables, the graph, Hootie and MCP. A document that was never approved is hidden from them. They still see a draft that they can edit or that is their own. `POST /table-query` now accepts read permission, as API.md documents.

  `GET /nests/:nestId/nodes/:nodeId` now answers every miss with the same body, `{"error":"Node not found"}`, without the id. Before, the error named the id (`Node not found: <id>`). A client that read the id from this error must take it from the request instead.

- In a board's List view the Tags column is wider. A long tag now ends in "…" and shows its full name on hover, and the "+N" count stays visible, where before the tags were cut off (PO-1574).
- A comment's Edit and Delete are now small buttons with a pencil and a trash icon and a hover background, and Delete is red, so they no longer look like grey comment text (PO-1575).
- Typing an invalid value in Server settings → Basic → Navigation color → Custom hex still shows the error, but the swatch, the color picker and the preview now keep the last valid color (the saved one, at first) instead of falling back to the default navy (PO-1587).
- Chat's list under All nests no longer shows a nest that has no channel. Pick that nest in the nest selector to see it with its empty state (PO-1588).
- In Chat's list, hovering a row shows the full person or channel name and, for a direct message, its nest. When space is short, the nest name gets shorter before the person's name does (PO-1589).
- When Hootie asks which nest to answer about, a Find a nest box above the list filters the nests as you type. Enter picks the first match (PO-1590).
- Chat's All nests selector now opens the app's own dropdown, as wide as the selector. A long nest name wraps inside it, where before the browser's list grew as wide as the longest name (PO-1591).
- A bullet list pasted into a comment or a chat message no longer shows large gaps between its items. Blank lines between two list items (`-`, `*`, `1.` or a pasted `•`) are dropped when the comment is shown, so the list renders compact. Fenced code is not changed (PO-1606).
- Fixed (PO-1636): the document stream (`GET /me/stream`, MCP `context_stream`) listed a nest's direct messages, group conversations and private channels to every member who reads the whole nest, not only to their members. A DM or private channel now shows only to its members, in items, `total` and the facet counts alike; its members still see it on the stream.

  Fixed (PO-1636, follow-up): the same member could still learn of a direct message or private channel they are not in from four whole-nest reads: `GET /nests/:id/comment-counts` (its id and message counts), `GET /nests/:id/export?format=bundle` (its file, its version history, and the nest's checkpoint chain, which lists every document), `GET /nests/:id/folders` (folder counts), and the structure compliance report (`GET /nests/:id/structure?report=1`, `POST /nests/:id/structure/check`, and the count a save returns). MCP `context_overview` also counted them in "N node(s) not visible to you". All of them now leave those chats out; their members are unaffected. A bundle exported by a member who is not in every chat no longer carries the nest's checkpoint chain; the importer starts a new one.

  Fixed (PO-1636, found on the red-team recording): a member in no DM still got an empty `conversations` folder in the Documents tree and in `GET /nests/:id/folders` (with or without `recursive`), present only because a DM existed. A chat folder (`conversations/`, `channels/`) is now listed only when it holds a chat the caller can read; its members still see it.

- A private channel shows its lock, not a "#", on Home and /chat, in Mentions and in the composer. `GET /me/chat/unread` channel rows carry `private`; mention rows carry `channel_private` (PO-1639). The same holds for message search, saved messages, the pins and members panels, chat toasts and titles, browser alerts and the agents list: search hits, saved rows and `GET /me/chat/agents` threads carry `channel_private` too.
- Review requests name people by display name, not email: `GET /me/work` rows carry `requested_by_name`, the review queue sets `requestedByName` for people too, and My Work and the review pane use them (PO-1640).
- Sending back, rejecting or withdrawing a review can no longer leave the document saying "in review" with no review open: the file is updated first, then the review and its version close together. Bulk approve keeps going when one document's version history fails to update, as single approve does.
- Rollup 4 review fixes. Write answers keep the old `not_in_nest` and `invite_action` fields beside `needs_access` for anyone outside the nest, so existing clients keep working. A database that ran the Slack link migration under its first id (`109_nest_slack_link_access`) no longer runs it again. Clearing leftover chat rows keeps a document or tag steward's DMs and private channels. The Slack link setting is set in nest Settings or `PATCH /nests/:id/settings`; the two extra MCP tools are removed.
- Cold start in channels, story 6 (PO-1554): Slack matches the in-app channel agent where it fell short. A person who joins a connected channel is told once, privately, that Nest listens and how to stop it; a draft approved from Slack names who said it ("From what … said."), as the in-app card does; and a Slack Connect channel is refused, or paused when it becomes shared, with the real reason. A Slack display name also loses control characters.
- Stopping the agents in a thread checks every run first. When the person may not stop one of them, none is stopped.
- A team roster no longer tells a team owner whether a member has an account on the server. The `registered` flag on team members is sent to server admins only, so adding an address to a team answers the same whether or not it has an account. The Teams page shows the signed-up tick to server admins only.
- Saving a nest as a template now leaves out documents that hold a Stripe-style key, a PEM private key, a JWT, a Google API key, a password in a connection string, or a `password: …` / `API_KEY=…` line. The outbound message log and the judge-failure log redact the same shapes.

## 4.4.0

### Minor Changes

- Add an agent (PO-1557): Chat > My agents, the chat @-list and a nest's Collaborators tab now add an agent by hiring it. "I already have one" gives the agent its own key, shown once with the setup for Claude Code or another MCP client, then waits for its first contact ("Connected" with the time, or what to check after 10 minutes with none). "One of ours" lists Hootie and the watcher, with the reason when one is unavailable. The Collaborators tab lists the nest's agents with their state, who added them and Let go. Writers may add an agent they run, as the hire rule already allowed; Control room > Agents keeps the ledger register form. `GET /nests/:id/hire` now returns `last_used_at` for a key agent.
- A channel's header now says who is listening: "<name> is listening", "is off" or "cannot run", as a button with the state in words. Its panel shows the agent's name, what it does, its last check and whose model it runs on. Any member can turn it off (proposed decision D4); only the nest's owner or an admin can turn it on. Turning it on reads only what is said after. A run that was talking to the model when it was turned off files nothing, even if it was turned on again meanwhile. Where it is turned off, an @mention of the nest agent gets no answer. While it is off, the channel says who turned it off and when. A person is told once, before writing, that an agent reads the channel. The nest's owner or an admin can name the nest agent (`PUT /nests/:id/nest-agent`, MCP `context_channel_watch` action `rename`); old @mentions still point to it. The metacognition settings cannot rename it or drop that history. New server setting `CHANNEL_AGENT_DEFAULT_ON` (proposed decision D3, off by default): new public channels start with the agent on, in asks mode.
- A new channel starts with something to say (PO-1549). Its first message comes from the nest agent, called "<nest name> agent". It names up to three documents that match the channel's name and purpose, says what is open about each (no owner named, in review), and offers two questions a person can tap into the composer. It names a document only when every member of the channel can read it. If nothing matches, it says so and offers three ways to start. If the search fails, the channel still works and the message offers Try again, which updates the message on every open screen. No model is called. Existing channels and direct messages get no first message. `CHANNEL_OPENER=false` turns it off.
- The nest agent now suggests in the channel. When it is listening and a run files a draft, it posts one card in the channel: a new document (folder, text, tags, who said it and when) or an edit (minus and plus lines). A person decides on the card: Approve (a reviewer publishes it; someone who cannot approve sends it to the review queue and the card says so), Edit first (it starts from the draft's full text; their text is saved, then approved), or Not worth saving (withdrawn, not suggested again, nobody told). A viewer or an agent sees the card and cannot decide it. An outdated card, a second approval and a failed save are refused with the reason; a failed save offers Retry, which works after Edit first too. Two people deciding at once never overwrite each other, and the same person's second Approve is not an error. What was dismissed survives an agent settings save. Deleting a message the card came from withdraws it. Sensitive talk (passwords, ID or card numbers, health details) never becomes a card. REST `POST /nests/:id/channels/:name/messages/:messageId/card`; MCP `context_channel_watch` action `decide`.
- The silent mention invite is now an explicit one. Mentioning someone outside the nest (with the people directory on) used to make them a reader with no sharing step; PO-1597 stopped that. Now the writer sees, right after posting, "Sal isn't in this nest. Invite Sal?". Someone who can share the nest invites through the ordinary share (Viewer by default, or Editor), with its notification and billing confirm. Someone who cannot share gets "Ask an owner to invite Sal", which files an access request the owners approve or deny in My Work. Nothing is granted until a person with sharing rights acts. Works in channel posts, document comments, document text and message edits. Agents see `not_in_nest` on `context_comment`, `context_create` and `context_update`, invite with `context_share_nest`, or ask with `context_request_access` and `invite` (PO-1625). The ask returns the same response body whether or not the address has an account here. The asker's cap and response time can still hint, and the ask needs the people directory on, which lists every account anyway.
- Monthly cost limit for a metacognition agent (PO-1558 EX-8). The agent settings take `cost_limit_usd`: the most it may cost in a calendar month (UTC), from more than 0 up to 10000 dollars, or null for no limit. When the runs it finished this month (test runs included) reach the limit, every further run is stopped before it calls the model. The run is cancelled with the reason and `reason_code: "cost_limit"`. The person who set the agent up is told once a month, in the app and by email. A settings save that leaves `cost_limit_usd` out keeps the stored limit, so MCP configure and the full form never clear it by accident. "Keep this nest current" asks for the limit when you set an agent up and lets you change it on the agent's screen.
- Test run for a metacognition agent (PO-1558 EX-3). `POST /nests/:id/metacognition/:node/run` takes `dry_run: true`. The agent reads and drafts as usual, but it files nothing. Proposals, comments, notifications and access requests are recorded in the run trace as `would` (with the text it would have filed), and `mcp_call` is not made, so a test run has no side effects. It also does not withdraw its own rejected drafts. The trace adds `dry_run`, `read` (the documents it opened) and `would`, and the run is billed like any other. A test run is marked `triggered_by: "test:<email>"`, and it never becomes the agent's memory or the baseline for "nothing changed since the last run". Before the first approval, a test run may use the owner's latest instructions, but never a hidden Surfaces edit. "Keep this nest current" gains a Test run button that shows what it read, what it would suggest and what it cost.
- New channel can be private from the start: the form asks who can see it (Everyone in the nest, or Private), and a private channel takes its members in the same form. The channel is created private, then each picked person or agent is invited; an invite that fails keeps the channel and a toast names who was not added and why.
- Pin an app to Home or to a nest. A view that is an app (it has an html block) can be pinned as an icon tile: "Pin to my Home" puts it in a "Your apps" row on Home, and "Pin to nest front" (nest owner, admin or nest-wide reviewer steward) puts it in an "Apps" row on the nest's front for everyone who can read it. A tile opens the view as the app, full screen. Uses the existing document pins and their switch. Server: `app` on each pin, `GET /me/apps`; MCP: `context_app_pins`, `context_app_pin`.
- Register an agent where people meet agents (PO-1557). A nest owner or admin can now register an agent from Chat > My agents ("Register an agent") and from a chat message box: typing @ and a name that matches no one offers "Register an agent" with the name filled in. Both open the same form as Control room > Agents. The offer works from the keyboard (Tab to it, Enter to open, Escape to dismiss) and does not show for a bare @. When the name is taken, `POST /nests/:id/agents` and `context_agent_register` now also return the existing agent's `owner`, and the form names who registered it. Who may register is unchanged: owner or admin.
- Schedules at a time of day (PO-1558 EX-1, EX-9). A schedule can now run at a time of day in a time zone, every day or on one weekday: `at_time` ("HH:MM"), `weekday` (0 = Sunday … 6, or null for every day) and `time_zone` (IANA) on `POST` and `PATCH /nests/:id/schedules`. The next run is the next local match, so "Mondays 8:00" stays 8:00 local when the clocks change. A new or edited timed schedule waits for its time instead of firing at once. Without `at_time` a schedule repeats every N minutes as before. In "Keep this nest current", daily and weekly runs ask for the time (and the day for weekly), in the owner's time zone, with Monday 8:00 as the default. Migration 108 adds the three nullable columns.
- Templates can carry tables, dashboards and apps (PO-1618). A template manifest takes `tables`, `views` and `artifacts` lists. On apply, a dashboard that names the template's own table or page is rewired to the new nest's copy, so it shows the new nest's rows. Validation is all-or-nothing (422 before any write). Re-apply, human-edit, upgrade, draft and dry-run rules are the same as for documents. When tables or artifacts are off on the server, those items are skipped with a note, and a dashboard that names one says so. The recipe card and its detail show the tables, dashboards, apps and pages a template gives. Migration `110_seed_item_carried_kinds` widens the seed item kinds.
- A view with an app (an html block) opens as the app: a Page | App switch and a Full screen button in the document top bar. App shows only the app, edge to edge; full screen shows it with nothing around it, and the link (`app=1`) opens straight into it. The reader's choice is remembered per view; the author makes App the default with the tag `view:app`. Server: `…/view/hosted?mode=app`, and `view_app` on the node read.

### Patch Changes

- PO-1556: a direct message between two people can keep a shared nest, only when both say yes. One asks, the other answers (a signed-in person only, never a key or agent), either stops. Nothing said before the yes is saved; a no blocks the asker for 30 days; deleting a saved note tells the other person.
- Keep this nest current (PO-1558): a set-up that fails after the agent document exists no longer leaves the screen on the new-agent form. It opens the agent and says what did not finish, and Save never makes a second document. More settings then opens the full form to finish it. A taken name gets a clear message instead of a raw server error. The status line tells an unsent draft and rejected instructions apart from instructions waiting for approval, and a draft can be sent for review from the screen. Only a missing approved version disables Run now; any other load error is shown.
- The decision ledger now hides a metacognition agent's runs from anyone below owner or admin of the nest, the same as the runs routes (PO-1558). `GET /nests/:id/ledger`, its export, `GET /nests/:id/rollups` and MCP `context_agent_ledger`, `context_agent_ledger_export` and `context_agent_rollups` leave those runs out of the entries and the totals. `GET /ledger/:entryId` and MCP `context_agent_ledger_trace` return 404 for one.
- MCP run writes now hide a metacognition agent's run below owner or admin, as REST does (PO-1558). `workflow_run_step`, `workflow_run_close`, `context_agent_run_step` and `context_agent_run_close` answer "Run not found" for such a run, so an editor can no longer confirm it exists, add a step to it, close it or cancel it. `workflow_run_step` and `workflow_run_close` also refuse to add a step to, or close, a server-executed run for anyone (cancel stays allowed), the same as `POST /runs/:id/steps` and `PATCH /runs/:id`.
- The @ list in a message or comment box opens above the box when there is no room below it, so a channel's composer at the bottom of the window, or a reply box at the bottom of a thread panel, no longer hides the list.
- An @mention no longer adds anyone to a nest. Before, with the people directory on, mentioning someone who was not on the nest made them a read collaborator, with no sharing step. A removed member or a server admin who was never added came back the same way. Now such a mention adds nobody. It reaches only someone who can already open the document, such as a reader of a public or org nest. Share the nest from Collaborators (or MCP `context_share_nest`) to let someone in. A mention written while someone was off the nest also stays out of their My Work if they are shared in later (PO-1597).
- Server operators can tell nest owners about readers an @mention added without asking. From 2026-09-11 until the fix in PO-1597, with the people directory on, an @mention of someone off a nest made that person a read collaborator, with no share. `npm run admin:mention-readers` lists those rows (a dry run by default). With `--apply` it sends each affected owner one notification that names the people and opens the nest's Collaborators tab, where the owner removes or keeps them. It never removes anyone, and running it again sends nothing new. A notification of this kind in My Work now opens the nest on Collaborators.
- A metacognition agent's runs and their cost are now hidden from anyone below owner or admin of the nest (PO-1558 access table). `GET /runs/:id` and MCP `workflow_run_get` return 404 for such a run, and `GET /nests/:id/runs` and MCP `workflow_runs_list` leave them out. Before, an editor could read a run's full trace, which for a test run holds the text the agent would have proposed. Other fixes: a schedule refuses an empty or non-string `at_time`, and a `weekday` or `time_zone` sent without `at_time`, with 400 instead of ignoring them. A time of day the clocks skip (for example 02:30 on the spring-forward day) now runs just after the gap, not an hour early. A failed test run's alert and the agent's prompt name the person who started it, not `test:<email>`.
- A metacognition test run now refuses, at one place, any tool not on its known list of tools that only read or only record (PO-1558 EX-3). A tool added later stays off in test runs until someone lists it. A scheduled run of an agent that is over its monthly cost limit, after the owner has been told, no longer creates a cancelled run on every firing: the schedule moves to its next time with no run (PO-1558 EX-8).
- On a governed nest the owner approves other people's drafts without turning on self-approve. Before, with self-approve off and no stewards assigned, nothing in the nest could be approved. Self-approve now decides only whether the owner may approve their own submissions. The owner shows in the review queue, My Work, the document's Approve and Reject buttons, the "who can approve this" list, bulk approve, MCP and Slack review cards.
- Fixed (PO-1636): the document stream (`GET /me/stream`, MCP `context_stream`) listed a nest's direct messages, group conversations and private channels to every member who reads the whole nest, not only to their members. A DM or private channel now shows only to its members, in items, `total` and the facet counts alike; its members still see it on the stream.

  Fixed (PO-1636, follow-up): the same member could still learn of a direct message or private channel they are not in from four whole-nest reads: `GET /nests/:id/comment-counts` (its id and message counts), `GET /nests/:id/export?format=bundle` (its file, its version history, and the nest's checkpoint chain, which lists every document), `GET /nests/:id/folders` (folder counts), and the structure compliance report (`GET /nests/:id/structure?report=1`, `POST /nests/:id/structure/check`, and the count a save returns). MCP `context_overview` also counted them in "N node(s) not visible to you". All of them now leave those chats out; their members are unaffected. A bundle exported by a member who is not in every chat no longer carries the nest's checkpoint chain; the importer starts a new one.

  Fixed (PO-1636, found on the red-team recording): a member in no DM still got an empty `conversations` folder in the Documents tree and in `GET /nests/:id/folders` (with or without `recursive`), present only because a DM existed. A chat folder (`conversations/`, `channels/`) is now listed only when it holds a chat the caller can read; its members still see it.

  Fixed (PO-1636, review): a bundle export by a member who is not in every chat is in the access log again. A bundle without the checkpoint chain says so in the response header `X-Bundle-Checkpoints: omitted`. The structure compliance report no longer names a chat folder (for example `conversations` under a closed structure) to a member who is in no chat in it. MCP `context_overview` no longer counts a DM or a private channel in "N node(s) not visible to you" for any caller, not only for a whole-nest member.

- PO-1555: a private channel can keep its own nest. Its readers are always the channel's members: removal, leaving, losing the parent nest, archiving and deleting the channel all apply at once. Membership changes through the channel only; invites warn first; promote saves into the channel's nest. A server admin sees the name and size only (`GET /admin/chat-nests`). A nest owner or admin can remove a person from a channel in its Members panel. A share grant on any private channel or conversation (MCP `context_grant`, an approved access request) is now refused: chat membership is managed through the chat routes only.
- A document opened through its public link shows its `[[links]]` as links or plain words, never as raw `[[nodes/…|Label]]` markup. A link goes to the other document's own public page only when that document has a live public link in the same nest; anything else (a private document, a draft, a passcode, email or invite link, a revoked or expired link, another nest) shows just the label written in the text, so the page reveals nothing about it. The link-preview excerpt reads links the same way, and headings on the page carry anchors so `[[doc#section]]` lands on the section. With comments on, a link opens the other page in a new tab, not inside the comment frame.
- Share public link asks before a document becomes public. On a document with no public link, it opens a question that says who can read it (anyone with the link, the approved version only, no sign-in) and how to take it back; Cancel publishes nothing. A document that already has a working link is copied without the question. The document's ⋯ menu and the Documents list row menu both ask.

## 4.3.0

### Minor Changes

- bf7b30b: DM an agent: a person's message in a direct conversation with an agent now wakes that agent without an @mention, as a signed `agent.dm` webhook (same signature, Idempotency-Key, retries, delivery row and fences as `agent.mention`, with `read` = `context_conversation_read`). **Changed:** in a group conversation an agent used to be woken by, and list, every message; now only an explicit @mention reaches it (agents without a webhook included), and a message written by an agent never sends `agent.dm`. An agent woken in a conversation can file its approve card there (`context_propose`), and the decision wake reads the conversation back.

  The loop guard also knows a hired agent's key under any label, so an agent replying on a renamed key does not wake itself. A held-back wake is no longer silent: the post's `mentions` lists the dm's agent with its outcome, and the rate fence reports a new `wake: "rate_limited"` (the post toast and the MCP line say the agent was not woken this time).

- e0507b9: Agent principal: hiring a key agent now gives the agent its own identity in the nest (a no-login service user owned by the person who hired it, an editor of that nest only, holding the agent's nest-scoped key), and `config.url` adds its wake webhook in the same hire. Any member can DM or @mention a hired agent and the agent reads that conversation with its own key. The person who asked can approve the agent's approve card; an agent never approves or rejects a review, can't sign in, isn't a seat, and never resolves above editor or outside its nest. An agent reads the full text of its own memory while it is in review, when it wrote every version itself. Hiring an already-hired agent applies a new wake URL and name instead of ignoring them; only a webhook's creator or an owner/admin can give that handle a key; agent names can't copy another agent or carry control characters; agent addresses can't sign up or be invited. New: `GET /nests/:id/hire/me` and MCP `context_agent_identity` (who am I, who owns me). Key agents hired before keep working and are marked `legacy`.
- 61f6fd3: Agents woken in the team chat can put an approve card in front of their own work, and continue when a person decides. `context_propose` (MCP) and `POST /nests/:id/threads/:threadId/propose` file the agent's plan as a draft for review under its own key and post a card in the thread; approving or rejecting it (REST or MCP, as any review) sends the agent one signed `agent.proposal.decided` wake with the thread and the decision. An agent deciding its own card wakes nothing; a hired key and its hirer share a login, so that is told apart by key: the hirer deciding wakes the agent. `AGENT_WEBHOOK_INTERNAL_HOSTS` lets the operator name internal runner hosts (e.g. `runner` on the same compose network) that an agent webhook may target; every other private address is still refused. The super admin can also edit that list under Server settings → Features → Team chat. The decision wakes an agent only when its card was filed on that agent's own hired key, or by the login that set up its webhook: a declared `client.agent` or a key label is not proof.
- e1a2449: My Work is a review workspace: the queue on the left and the document under review on the right, with Review, Sent back, Drafts and Mine queues, Preview / Changes / Published tabs, and the decision and Activity beside the text. "Select all up-to-date" leaves out reviews whose document has a newer version; `GET /me/work` and `context_my_work` report `up_to_date` on review items. Tasks, Mentions and Notifications are sections of the page. A failed load shows an error with Retry instead of an empty queue.
- 35fbd14: The navigation bar color is configurable (PO-1430). A server admin picks it in Server settings → Basic → Navigation color: a small palette, a custom hex, and a live preview. Text, icon, hover and border colors follow automatically and stay readable (WCAG AA), light colors included. Unset, the rail stays navy. Agents read it with `context_appearance` and admins set it with `context_appearance_update` on the server-level `/mcp`; over REST it is `nav_color` on `GET /health` and `PATCH /admin/settings` (`NAV_COLOR` in the deploy env).
- e25ace5: Recipes when you create a nest (PO-1411). The New nest dialog and the first-run welcome screen offer Product factory, GTM factory, Operations, Ideation or Blank. A recipe gives the nest its folders, starter documents (rulebooks, a thesis, CONTEXT.md, a glossary), a board grouped by stage with the recipe's columns (and the nest's task stages, so a new task lands in the first column), channels where team chat is on, its own distill ontology, and agents worth hiring, which show as agent recommendations (`recipe:<handle>`) until hired or dismissed. Then a "Connect a harness" step: Local (the existing Connect flow), Central lite and Central durable (docs only until their deploy bundle ships; see docs/central-harness.md). A recipe is a Surfaces seed manifest with new optional keys (`recipe`, `boards`, `channels`, `hire`, `distill`) applied by the seed engine, so re-applying is idempotent and a board, channel or stage set a person changed is kept. New: `GET /recipes`, `recipe` on `POST /nests` and `POST /onboarding/nest`, MCP `context_recipes`, and `recipe` on `nest_create` and `context_onboarding_update`. Migration 103 lets `surface_seed_items` record boards, channels and task stages.
- 4e516c3: One chat: Chat in the header and the rail opens one page across every nest, or narrowed to one. Updates (the document stream), Hootie, Mentions and My agents are rows in it. The Chat and Hootie tabs on the right edge are gone; Chat in the header opens beside the page, with Hootie one click away. `GET /me/chat/agents` lists what the agents that write under your login have said. Ctrl+Enter and Cmd+Enter add a line in the message box.
- v4.3.0: a hired agent is its own identity that any member can DM or @mention and that files approve cards in chat, My Work is a review workspace, One chat opens one page across every nest, nests start from recipes, the navigation bar color is configurable, starred nests lead the rail, and Slack surfaces get a call budget per workspace, shared member caching, batched judge reads and per-workspace load in the Control room.
- 9b0c5e7: Pinned nests float to the top of the left rail (PO-1441). The pin you could already set on an All nests card (the bookmark) now also orders the rail: pinned nests first, by name, then the rest in the usual order. Every rail row offers the bookmark on hover (pinned rows keep it), and the nest header has the same toggle; all three move together, at once, and move back with an error if the server refuses. All nests gains a "Pinned" scope. Agents get the same over MCP: `nest_index` and `GET /index` carry `pinned`, and the new server-level tool `nest_pin` pins or unpins a nest for the key's owner.
- a31628d: Team chat is on by default for a new installation. The first boot against an empty database stores it as on, the same as a superadmin turning it on in Settings, unless the deploy env sets `TEAM_CHAT_ENABLED` or `EXPERIMENTAL_AGENT_STREAM`. An existing server keeps its setting on upgrade.

### Patch Changes

- c8d8965: Switching accounts leaves nothing of the previous account behind. Signing out, signing in as a different person, or another tab doing either reloads the page, so no live stream, timer or screen state of the old account survives. The chat event stream and a Hootie answer end when the session that opened them is signed out or expires. The user menu gets a Switch account item.
- 5ca7c04: Manage → Activity now counts threads that produced a card as "proposed". Before, it always showed 0 proposed and counted those threads as "nothing worth keeping".
- 5ca7c04: A person and a hired agent no longer show the same name on a nest. A person who renames themselves to the name of an agent on a nest they are in is refused with `400`, and the message names the agent. An agent that was let go still counts. A person who is added to a nest under an agent's name is still added; the agent's name falls back to its @handle.
- 6d5514d: The `context_bulk_update` MCP tool description now says what happens when the client times out: the batch still finishes on the server, and re-running the same call is safe because nodes it would not change are not written again.
- e44a67f: Bulk update, bulk move and bulk delete no longer wait for a nest checkpoint after each row. The checkpoint and the index update now run once, after the last row. Before, the background seal of row 1 held the vault lock while row 2 waited for it, so each row of a batch paid for one full seal. On a nest stored on a network mount (Cloud Storage), this made a 5-row batch take more than a minute.
- 1de3717: The control room Overview shows a server administrator a "Slack workspaces" card with the load on each connected workspace: Slack calls and rate-limited (429) answers since the last server restart, paused channels, the judge queue and the median judge time. `GET /surfaces/status` returns these numbers as `metrics` on each install.
- 5ca7c04: Graph → Pulls: the zoom on a pulled set of documents now stays. Before, opening a pull could resize the canvas (the page scrollbar came or went), and the graph zoomed back out to the whole nest.
- 5ca7c04: A hired key agent's owner is now stored by user id. An owner who changes their email keeps the agent, and a new account on the old address cannot let it go or show as its owner. Agents hired earlier get the owner id on the next start when the address still names a person. `GET /hire/me` and `context_agent_identity` return `owner: null` when the owner's account is gone; a nest owner or admin can still let the agent go.
- eb5f813: MCP `context_get` now serves a never-approved draft to the people the web app shows it to: nest members, and a visibility-only reader on their own draft. The result is marked "Status: draft". Search, query and resolve still leave the draft out, and headless keys and hired agents are still refused. A document with an approved version still serves the approved text.
- eb5f813: A review rejection's reviewer and reason are now readable outside the review screen. MCP `context_versions` adds "changes requested by <reviewer>: <reason>" (or "rejected by …") to the rejected version's line, under the same identity and reader rules as the REST version history. The document stream, in the app and over MCP `context_stream`, shows "Rejected by <reviewer>: <reason>" on a rejected version. Public readers still see neither.
- eb5f813: MCP `context_update` with `status: "archived"` now archives the document, the same as `context_archive`: a steward only, `changeNote` becomes the archive reason, and the call takes no other changes. Before, the engine read "archived" as "rejected", so the document stayed in lists, search and AI retrieval, accepted a new review, and could not be published. An archived document is out of lists, search and agent reads, refuses review, and comes back with `context_unarchive`.
- e9c36f5: A model call on an own key (a nest's key, or the server's own model gateway) that fails because the account is out of credit, the key is refused, the provider is rate-limiting, erroring (5xx) or unreachable is now retried once on PromptOwl's licence gateway, metered in credits, when the licence has one (po-1419). A request that is itself wrong (a 400 about the request, 404, 413) never falls back, and the own key is never sent to PromptOwl. It covers Hootie, ask-nest, metacognition agents, the team chat watcher, the Surfaces judge, summaries and distill, through one shared route. Run traces and the Control room ledger say "answered via PromptOwl gateway (fallback: model_billing)", Hootie shows a quiet note under the answer, and admins still get the out-of-credit notice. Server admins can turn it off under Settings → Hootie → Model gateway (`model_fallback_promptowl`, MCP `context_model_route_update`) for servers that must keep content off PromptOwl.
- caea210: Tasks in a done column on a stage board now count as done. They leave the Open list in My Work, stop counting toward the My Work badge and the open, urgent and overdue counts, and no longer show as blocking other tasks. This also covers tasks that were imported straight into a done column. Each task in My Work now has a "Mark done" action that moves it to the nest's done column, and its stage shows in the board's colours. The Done filter lists the 50 most recently finished tasks, and they never push open tasks off the list.

  The board no longer leaves a large empty space below the page when a long column holds overdue cards. Board and list view keep each card's hidden labels inside the scrolling column.

- 8f7fb00: A shared nest names its owner by display name, never by email address: the nest page banner, the sidebar tooltip and the All nests card. An owner with no display name shows as "Shared with you".
- e64f61f: Saving a new document opens it, instead of going back to the nest.
- 1f839b3: New task dialog: the description's writing area now fills its box. Dragging the corner grows the space you type in, in both directions, instead of adding empty space under a one-line editor (po-1205).
- 040c503: The Relations list on a task now shows the stage of each related task as an icon: a dashed circle at the first stage, a circle that fills more at each later stage in the stage colour, a green check when done and a grey cross when cancelled. The tooltip names the stage. An open "Blocked by" task keeps its title in red. The relations response carries `stage` on each related node. The blocked badge on board cards, My Work rows and the Relations header is now a red icon with the count of open blockers; the tooltip says "Blocked by N open tasks".
- 3d4ffc9: A reviewer steward who holds only read access on the nest can now archive and restore a document they review in the web app. Before, the request was refused for missing write access before the steward check ran, although the Archive action was shown to them. A caller who is not a steward of the document still gets "Only a steward of this document can archive it."
- 7e32781: A steward scoped to one document or one tag now reads only what that scope covers (po-1569). Before, any steward row gave read on the whole nest, so a document viewer steward on a private nest could list and open every document and its drafts. Only a nest-scope steward gets nest-wide read now; a document or tag steward reaches the nest the same way a share grantee does, and an editor steward keeps write on its own documents. The nest page no longer calls the nest-wide reads (census, people roster, external-edit count, pending pushes, review queue, settings) for anyone who reaches the nest only through a share or a scoped steward row, so those 404s are gone from the console.
- 8c57f1d: Server admins no longer see everyone's chat. A superadmin or the license owner who was never added to a nest gets the same 404 a non-member gets on every chat route, chat node and chat MCP tool, and no unread, mentions, presence, saved items or search hits from it. Their document access and the nest's chat switch are unchanged. The inbox also stops showing rows from nests or documents the person can no longer open.
- a825a7f: Binding many Slack channels in a short time no longer pauses them. When Nest's own per-workspace Slack call budget is full:
  - A bind answers 409 "Nest is making too many Slack calls for this workspace right now. Try again in a minute." Before, a nest owner who is not a server admin got 404 "Conversation not found." for a channel that exists.
  - A guard re-check after a change (every new binding gets one) holds the binding instead of pausing it: capture and cards stop, the binding stays active, and the next guard round re-checks it and turns capture back on. Before, the binding paused and stayed paused until an admin resumed it.
- 4688e96: Slack read calls now share one budget per workspace and per method, so binds, guard re-checks and profile fills no longer burst past Slack's per-minute limits. A call waits for a free slot for up to 8 seconds. A Slack answer of 429 with a short `Retry-After` is waited out and retried once, so it no longer fails the guard check. `SLACK_CALL_BUDGET=false` turns the budget off.

  Binding a big channel when most member profiles are not cached now starts the bulk profile fill (`users.list`) instead of one `users.info` call per member. The bind answers "Nest is reading this workspace's member profiles. Try again in a few minutes." and works when the fill is done. A periodic re-check that meets the same fill keeps its last verdict and does not pause the channel.

- fab9056: A Slack channel is now told when Nest changes how it works there, not only admins in the control room. When someone who can read the nest is not in the channel, Nest pauses and posts "Nest paused saving notes from this channel" with how many people are missing. When someone in the channel can't read the nest, Nest posts that its cards now hide nest text. Each message is sent once per change and gives counts only, never names.
- 42e45e2: Slack cards come back faster for big nests. Before each judgement, Nest reads the documents in the listener's folders; it now reads them 32 at a time instead of one after another. On hosted storage, where every read is a network round trip, a folder with hundreds of documents no longer holds up an explicit ask such as "remember: …". The judge sees exactly the same text as before.
- c4e36dd: Slack stays responsive in big, busy workspaces. A change to someone's Slack profile now re-checks only the channels that person is in, not every channel in the workspace. At most 3 automatic judge runs work at once on a server; the rest wait their turn and are judged by the next 1-minute round. Explicit asks such as "remember: …" are never held back and are judged first.
- 042f9a9: Opening a Slack "Link my account" link while signed out shows a sign-in page instead of an error, and signing in comes back to the link. Linking from a proposal's buttons shares that proposal's nest with the person as Viewer, so they can open it in ContextNest. Every link page has a link back to the app.
- 5b97cc1: A person who joins a Slack channel is now counted as a member of it at once, so a change to their Slack profile re-checks that channel too. A person who leaves is removed at once. The limit on automatic judge runs at a time now counts across all servers, not on each server, and a server admin can set it under Settings → Surfaces ("Judge runs at once", 1 to 20, default 3). A judge run that a stopped server left behind stops counting after 5 minutes. Explicit asks are still never held back.
- fab9056: Big Slack channels stay bound. Reading a channel's members now takes each person's profile from the 24-hour profile cache and asks Slack only for people missing from it, a few at a time. Before, every guard check, bind and card routing asked Slack once per member, one after another, so a channel with a few hundred people timed out and paused. A profile that is out of date and that Slack cannot refresh still counts as unknown, so the guard still says no when it is unsure.
- 5d043f4: Big Slack channels can be bound. Nest now fills its Slack profile cache in bulk — up to 200 people per call — shortly after a workspace is installed and again every 12 hours, so profiles never expire together. Before, binding or re-checking a channel looked up each uncached member one by one, and a channel with a few thousand people ran into Slack's rate limit and was refused. A missing profile still means Nest can't check the channel, so it still says no when unsure.
- b510e48: Slack setup names the server admins in a channel. A server admin can open every nest that is not sealed, so the channel check counts them as readers and does not offer "Add to nest" for them. The channel step now lists them under "Server admins. They can open <nest> by link, so they don't need adding:", so a missing "Add to nest" button is explained. New: `people.server_admins` on `POST /surfaces/bindings/preview`.
- 888a411: Slack stays connected when someone runs "Open Slack to approve" again for a workspace that is already connected. With one Slack app per server, Slack returns the connected workspace's own token, and the refused attempt no longer revokes it. A late Slack retry of an old uninstall or token-revoked event also no longer disconnects a newer connection, so drafts and cards in bound channels are not withdrawn.
- 5d043f4: Many bound Slack channels no longer pause together at their daily check. The daily safety re-check now runs a few channels at a time instead of all at once, so it stays inside Slack's rate limits. If Slack still asks Nest to slow down during a daily re-check where nothing changed, the channel keeps running and is checked again half a minute later. A re-check caused by a real change (someone joined, left, or the nest's readers changed) still stops capture when it can't be completed.
- b587c25: Getting started: when the Connect Slack card is blocked for a person who is not a server admin (Slack is not configured, or self-serve is off), the card now names up to 5 server admins to ask, with mailto links. On a shared deployment it shows their names only. `GET /onboarding` returns them as `connectors.slack.contacts`.
- 040c503: Settings → Task numbering has a Stages list in place of the comma-separated "Stage columns" box. Each stage has a name, a colour, a "Done" switch and up/down order, and "Add stage" adds one. Renaming changes only the name people see: the stage key (the tag tasks carry) never changes. A stage that tasks are still in cannot be deleted until they move. The nest's names and colours show on board column headers, the task page stage picker, the Relations stage icons and My Work. `task_rules` takes a new `stage_styles` field (`{ "<stage>": { label, color } }`).
- b1d92eb: Surfaces log lines now name the install and the binding whenever they are known (po-1447 QA). A failed Slack card update, for example after the bot token is revoked, now logs `[surfaces] card failed: code=account_inactive install=<id> binding=<id> proposal=<id> call=update`. The card delete, permalink, record title and redaction notice lines, the guard sweep, the judge, the commit window guard, proposal withdrawal and other binding-level lines carry the same ids. No line contains message text, tokens or secrets.
- dffa089: With `METRICS_ENABLED=true`, `/metrics` now also reports how Slack capture is keeping up: conversation windows waiting for or in judgement, how long a window waits before its judge starts and how long judging takes, how long each guard round takes, and how often Slack rate-limits the server, by Slack method. On a dev server with `SLACK_LOAD_TEST_ALLOWED=true`, setting `slack_load_test_nest` runs a one-off Slack load test inside the server and logs its report as `[load] report`.
- 5ca7c04: The Assignee picker on a task's own page now offers "Share nest with …" to a nest owner or admin who types the email of someone not on the nest, as the board card does. Picking it opens the same "Share and assign" dialog.
- 08bf148: Version history now follows the approved-content rule for readers who are not members (po-1465). Someone who reaches a nest only because it is public or org-visible sees a document's approved versions in `GET …/versions`, `GET …/versions/:version`, `GET …/hosted?v=N` and MCP `context_versions`, plus their own draft. Asking for any other version answers 404. Editor and reviewer identities are no longer returned to those readers, to headless keys or to read-only keys. Members see every version, as before.

## 4.2.0

### Minor Changes

- v4.2.0: one Slack app per server managed from Setup and Server settings, Slack listeners that recover from restarts and repair fixable suggestions, a richer Board New task dialog (folder, rich text, create and add another), My Work focused on what needs you, and editable comments with move and tag history.
- 9d96212: Board cards show how many comments a task has, in amber while a thread is unresolved.
- 9d96212: The Board groups by "Created by", and the List layout has a "Created by" column that sorts.
- 2d726d0: The Board's New task dialog has "Create and add another": it creates the task, keeps the dialog open on the same column and folder, and clears the form with the cursor in the title.
- 9d96212: You can edit and delete your own comments on a document or task. An edited comment shows "Edited".
- 2d726d0: Every folder picker for moving (one document, several documents, the open document, a folder) is searchable by folder name or path.
- 2d726d0: The Board's List layout has "Add task" on every section header. The task is created in that folder, tag, person, priority or field value, as on the Board.
- fd2943d: Control room → Agents has an Update button for a Slack listener's name, picture, folders, model, max output tokens, temperature, time limit, steps and suggestions per run (also `judge` on `PATCH /surfaces/bindings/:id` and `context_surfaces_binding_update`). The listener's own model comes before the server's judge model.
- 9d96212: A document's activity shows who moved it, from which folder to which, and who changed its tags, with the time. The task page and the Activity log both list them.
- 37ab069: My Work is organized around what needs you. Approvals sit first and Tasks second, so neither is pushed below a long list. Tasks show open ones by default and filter by status (Open, Done, All), stage, priority, due date and text; the most pressing (urgent or overdue) come first and the list shows the top six with "Show all". Mentions and notifications follow; "Waiting on others" is folded until opened. A task counts as finished when it has a completion stamp or carries one of its nest's done tags, so a task closed by tag through an agent or a file sync no longer stays in the open list or the My Work count. `GET /me/work` gives each assigned task its `tags`, and takes `?assigned_done=1` to also list finished tasks (marked `done`, after the open ones); the badge, the urgent count and MCP `context_my_work` still count open work only.

  The nest page has two fewer tabs. Overview is part of Documents (the description and facts line sit above the list, and an empty nest still shows its ways to start), and Stewards is part of Collaborators (the steward roster sits under access, with the same permissions as before). `?tab=overview` and `?tab=stewards` links still open the right place.

  Saving structure rules no longer fails on a nest that has no settings file (`.context/config.yaml`), such as an imported nest. The first save creates a minimal one, and nothing else in the nest folder is touched. This is a stopgap until the engine creates the file itself.

  The review pane (Review tab, My Work and the document editor all open the same one) now shows where a change came from: which agent wrote it and in which session, who submitted it and when, and who sealed the latest version. Tasks get a details card with owner, due date, priority, stage and tags, so the pane is no longer a tall empty box for a task with a short body. The Review queue has Pending approvals and Your review queue counts on top. Approvals lists stay current without a hard refresh: approving with edits and bulk decisions now refresh My Work and the queue, and the lists re-read on focus and every 30 seconds.

  My Work has tabs with counts: All, Approvals, Tasks, Mentions, Notifications and Waiting on others, so every part of the inbox shows its number and opens on its own. In Tasks, "N open" and "N urgent" are filters: click either to narrow the list. The review pane has a Skip button that passes over a change without deciding it and opens the next one, wrapping to the top at the end of the queue. The change stays in your queue. Skip works the same from the nest's Review tab and from My Work.

- 2d726d0: The Board's New task dialog has a searchable Folder field. It starts on the column's folder (the nest root on other boards), and the task is created in the folder you pick.
- 2d726d0: The Board's New task dialog grows in both directions: drag the corner of the description to make it wider and taller.
- 2d726d0: The description in the Board's New task dialog is the document editor: formatting toolbar, mentions, links, and pasted headings, lists, bold text and tables keep their formatting.
- 529a6a0: Slack now connects through one Slack app per server. Its manifest, addresses and three keys are managed from Control room → Setup or Server settings → Surfaces, and both show the same values. The "Hosted Slack app" switch is gone: Slack is on whenever Surfaces is, and installs already connected from their own manifest keep working until disconnected.

  Saving a Client ID or Client secret checks it with Slack and shows which one is wrong under that field instead of storing it. When Slack refuses the keys at approval, the error page says which keys and where to fix them. Disconnecting Slack clears half-finished connects, Setup always lets you pick the nest before connecting, and the Email domains box follows the nest you pick.

- fd2943d: A Slack suggestion that breaks a fixable rule (wording copied from the chat, an owner or date not in the conversation, a title too long) is sent back to the model once instead of being dropped, so a good note isn't lost over how it was written. Nothing sensitive, from another document or against the people-folder rules is ever sent back, and the repaired answer passes the same checks. Adds a writing-style set for `npm run eval:surfaces`.

### Patch Changes

- fd2943d: A document, version or review made by an agent names the agent (a Slack listener by its channel) instead of its internal address.
- 9d96212: An archived document no longer shows its versions, relations or comments by id to anyone who cannot restore it, over MCP and REST.
- 9d96212: A task added on the Board shows at once and the New task dialog closes without waiting for the server. If the server refuses the task, the message keeps what was typed and opens it again.
- 9d96212: The Board filter finds a card by its ticket number, in any case.
- 9d96212: An empty folder board says how to start: "Add a column" and "Add your first task".
- 2d726d0: The Board's "new folder…" field shows the name the folder will have before you create it, when it differs from what you typed (for example "Blocked Waiting On Review").
- 9d96212: "How this board works" says how to group tasks by stage with options that exist: Tag, then the stage: group.
- 9d96212: A shared board tab names its maker by display name, not by email address.
- 2d726d0: The Members panel of a public channel now shows everyone who can read and post there: people who joined first, then "Also have access" with the rest of the nest, and a count of both. `GET /nests/:nestId/channels/:name/members` adds `audience` (empty for a private channel).
- 9d96212: The first click on "Click here to start commenting…" puts the cursor in the comment box.
- 9d96212: Formatted text pasted into a comment becomes Markdown again. Headings and lists were posted as raw HTML.
- 2d726d0: Control room: the nest dropdown on Overview, Decision ledger and Agents keeps the width of its field, wraps long nest names, scrolls, and can be searched.
- 2d726d0: Control room setup: the nest picker (channels, move, starter folders, where notes land) is searchable by nest name.
- 9d96212: A document whose first heading repeats its title shows the title once when you view it. The document itself is not changed.
- 9d96212: Creating a folder with a name that is taken says that the folder already exists, not that it was created.
- 9d96212: Accepting a pending invite shows "Accepting…" until it ends, and a failure shows an error.
- fd2943d: A Slack listener is called by its channel ("general nest agent 811b8b3b") in the Control room and Workflows → Agents, so several listeners on one nest can be told apart. A name set with Update comes first.
- fd2943d: The listener Update dialog opens with the values in use, shows each default, and the Agents list refreshes after saving.
- fd2943d: Control room → Agents lists a connected Slack listener before its first conversation, so its settings can be updated at once. Workflows → Agents links there and no longer cuts long names short.
- fd2943d: A Slack listener uses your own model provider key when one is set, as Hootie does, and PromptOwl credits otherwise; its run says which. The listener's model is picked from the same list as Hootie's.
- fd2943d: A Slack listener run that ends without a usable decision is now a failed run that says why (out of output tokens, no decision submitted, or which rule the decision broke), in Workflows, Agents activity and the Control room ledger, with its tokens and duration. Errors without a fixed explanation show the provider's own message, with credentials and conversation text taken out, and every failure is logged. Past runs that ended this way count as failed too, so earlier success numbers can go down.
- 2d726d0: Moving a document or task to another folder no longer waits for the nest's index files to be rewritten: they update right after the response, like every other write.
- 9d96212: My Work's approvals list and its counts refresh on window focus and every 30 seconds, so a change decided elsewhere leaves the list without a reload.
- 2d726d0: The New Folder button uses the same text color as the other nest action buttons.
- 09e3db3: Server settings: with the Hosted Slack app off, the Self-serve Slack switch shows off and says to turn on the Hosted Slack app first. Before, it stayed locked at "on" although self-serve could not be used. When self-serve is off, a person who tries to connect Slack now reads "Self-serve Slack is not turned on for this server. Contact your server admin…".
- 9d96212: Leaving Server settings with unsaved changes asks "Leave without saving?" first.
- 2d726d0: Server settings: Save changes, Discard and "Unsaved changes" stay visible while the page scrolls, on every tab.
- 2d726d0: Server settings: the tabs wrap onto a second row, so none is cut off when the sidebar is open.
- fd2943d: Control room Setup: "Check who can read" says why each channel passed, and the step text and the notice preview use the full width. The Activity hint names every event a channel needs.
- 32d31a9: Surfaces instructions work whatever the Slack app is called. The channel notice mentions the app by its Slack id, slash command help shows the command the app registered, and setup and help pages no longer say "@Nest". The app's own notice can never opt the app out.
- fd2943d: A 🧠 or "remember this" with nothing to keep is a normal "no proposal" instead of a failure, and the person who asked is told privately why no card came. The Control room says in words when a suggestion was blocked, which part of a decision was invalid, and when a model isn't available to the key.
- 22ac5d1: Slack: a card that a server restart interrupts is posted later, and Edit or Reject says so when Slack can't open the dialog. The server log names Slack's error code.
- fd2943d: Edit and approve works on a nest with stewardship off, from Slack and on the web. When the nest refuses a Slack approve, edit or reject, the reason is shown to the person who clicked and logged.
- 22ac5d1: Slack: a brain-emoji request on an old message no longer hangs after a server restart, and the person who asked is told when the message can't be read or used.
- fd2943d: The hosted Slack app guide lists the bot scopes and events to add, with copy buttons, and when to reinstall. A channel's Activity says what to check in Slack when nothing arrived, instead of pointing at the buffer key.
- ec68186: Security: Slack and Teams triggers (inbound hooks) refuse every request until the nest has the signing secret, and Slack's URL check is answered only when it is signed. **Before you upgrade:** for each nest with a Slack or Teams trigger, add `SLACK_SIGNING_SECRET` or `TEAMS_WEBHOOK_SECRET` to the nest's Tool environment. A trigger without it answers 401 and starts no run.
- 22ac5d1: Slack listener: a conversation that a server restart interrupts is judged again, or closed in the ledger with the reason, instead of being lost.
- 32d31a9: Workflows → Agents shows a Slack channel's listener as "Managed by Slack", read-only, with its channel, folders and where to change it. Editing or deleting it from there, REST or MCP is refused (it would have stopped capture in that channel), and it is never picked as a channel watcher.
- 6ac05cf: Archiving a nest pauses the Slack channels bound to it, and deleting a nest stops them and clears any half-finished Slack connect that pointed at it. Slack setup no longer sends a deleted nest to Slack and lets you pick the nest again.
- fd2943d: Control room Setup warns that connecting Slack again gives your own app a new address, and says how to use the same app again.
- 8b5522a: Slack setup: a "Proposals only" channel now names the members who can't read the nest, grouped as "Can be added to the nest", "No matching account on this server" and "Apps in the channel". Before, when nobody could be added, the wizard showed only a count and no "Add to nest…" button, with no reason. The binding preview also lists other apps' bots in `people.members_not_readers` (with `is_bot: true`), so the names match the guard's count.
- cad6c66: Control room Setup: Download manifest and Save values work again after an unfinished install with the hosted Slack app. Setup ignores a pending install from the other mode, says why when there is no manifest, and repeated hosted attempts reuse one pending install.
- 0476da6: Self-serve Slack setup lists its steps in install order: download the manifest, check the Redirect URL, save the three values, then approve in Slack.
- fd2943d: On a server that hosts several organizations, Control room Setup shows the email domains a Slack connection may match, warns when there are none, and lets an admin set them. A member who can't be matched for that reason is told so.
- 09e3db3: Surfaces and Slack: a failure that the code catches now writes one `[surfaces] <step> failed: code=<code> install=… binding=…` line to the server log, where before many were dropped. The code is Slack's error code or the error's class, never its message, so no message text, titles, tokens or secrets reach the log. Best-effort calls (a token revoke, a Home tab refresh, a note) log at warn level; real failures (a lost purge audit row, a failed draft, a fail-closed check) log at error level. Nothing changes in what callers see.
- fd2943d: Server settings → Surfaces has a field for the quiet window, and the judge model is picked from the same list as Hootie's.
- 9d96212: The Board grouped by Tag has no column for each ticket number.
- 2d726d0: A task's description follows its fields directly: the unused editor option that hid the formatting toolbar but kept its blank space is removed.
- 9d96212: The Due field on a task page is red with a warning icon when the date has passed and the task is not done, as on its Board card.
- 9d96212: Team chat settings are on the nest Settings tab, not inside "Edit review settings".
- 9d96212: Two teams cannot have the same name. A new team or a rename with a taken name says "A team with this name already exists."
- 2d726d0: The top bar no longer overlaps or clips its items: labels fold to icons by the bar's own width (the window minus the sidebar), including Discard draft and Submit for review while editing.

## 4.1.0

### Minor Changes

- v4.1.0: team chat harness, Documents as the nest's one home, Graph view pull replay, and a Slack setup that explains itself (who blocks a channel, connect readiness, manage, disconnect, activity, failure reasons).
- c5989f6: The Graph view replays context pulls (po-1252). A Pulls tab beside the graph lists each retrieval made in the nest (MCP `context_get` / `context_search` / `context_query` / `context_resolve`, REST search, query and context, Hootie), newest first, with the agent and the person behind it. Clicking one lights its documents on the graph in the order they were handed over, along the links it walked, and lists the compiled context: each document's version, size and how it was reached ("Hop 1 via Returns Policy"). Agents get the same through `GET /nests/:id/pulls[/:pullId]` and the MCP tool `context_pull_log`. The access log now groups each call's rows as one pull and records order, size, and hop depth where the server walks the graph; an identical repeated pull is still recorded once, but a different pull is recorded whole. Who pulled is shown only to people with write access or above.
- 2f1beac: Documents is now the nest's one home. The Overview tab is gone: a nest opens on Documents, and an old `?tab=overview` link opens Documents. Documents gains Overview's summary line (documents, folders, edited this week, and the governance counts on a governed nest) and a "Recently edited" feed above the list. Every feed item and every row (list and grid) shows when it was last edited and who edited it, the human first and the agent second ("Priya Raman via mkt-amplifier"). Fields, the Reader mode switch and the list/grid switch move into the nest header's ⋯ menu; Fields opens as a dialog, and `?tab=fields` still opens it. The node list (`GET /nests/:nestId/nodes`) and the census feed now carry `last_edit` on each document. MCP `context_list` ends each row with "edited by <human> via <agent>, <date>" (prose only until the engine catalog has a provenance field). All of it is withheld from public readers and headless keys.
- 23983c8: The Slack setup wizard now says who blocks a channel and lets you add channel members to the nest (po-1432). A refused channel names the readers who aren't in it ("Sam can read Engineering Ops but isn't in #testnest") or who have no Slack user linked to their email, and a public nest or a live public link is named as the cause. When people in the channel can't read the nest, "Add to nest…" opens a list of them; ticked people get read access and the channel is checked again. People with no account here are shown but can't be added. `POST /surfaces/bindings/preview` (and MCP `context_surfaces_binding_preview`) returns these names in a new `people` block for the caller only; stored bindings, alerts and the ledger stay counts-only.
- 9f45852: Team chat harness, the screens (po-1200). With team chat on, each nest's Chat page is a three-pane harness: a sidebar with Channels (private ones marked), Direct messages with who is around, Saved and Mentions; the conversation in time order, grouped by author, with date lines, a "New" line, "Load older" and "Jump to latest"; the thread beside it with the nodes it touches. Messages take reactions, edits, deletes, pins and saves; a search box searches messages. "New message" starts a direct message or a group with people and agents; the header opens the members panel (who is around now, add people) and one menu for notifications (every message, mentions only, muted), join, leave, private or public, archive and restore. Someone typing shows under the composer, and everything updates live over the event stream with polling underneath. A launcher on every nest page opens the chat as a slide-over beside Hootie, with this nest's unread on it. Settings → Features has the "Team chat" switch; a nest's settings have its own switch and your default notification level there. A short explainer greets each person the first time. Direct and group messages are kept out of the document views.

### Patch Changes

- bdda867: The server-wide Slack/Teams webhook and a nest's outbound connectors no longer block binding a Slack channel to a nest (po-1431). Before, setting `SLACK_WEBHOOK_URL` made the setup wizard refuse every channel with "also read by outbound connectors". Now, once a nest is bound to a conversation, everything those channels receive for it is content-free: the event kind and the nest name with "open ContextNest", a digest of "N updates", raw webhooks with no subject, and a count-only team-inbox email. Nests that aren't bound keep their full messages. Adding or removing the webhook no longer re-checks or pauses bound channels.
- 28f2117: Control room → Setup → Choose channels: a bound channel's Manage menu has an **Activity** view (po-1446) that answers "why no card?" for the last 7 days, in plain words: messages received, kept for judging and skipped (with each reason: too short, from bots, from guests, said skip me…), threads waiting for the quiet window, threads judged (proposed, nothing worth keeping, failed; the Decision ledger says why for each) and cards posted, queued or held. It ends with a testing tip: lower the quiet window to 5 minutes, or react 🧠 to judge a thread right away. New `GET /surfaces/bindings/:id/activity` (nest owner/admin) returns the counts only, read from the existing counters, windows and proposals; it never returns message text, names or Slack ids.
- 28fea8f: Unread badge polls no longer pile up (po-1466). `GET /me/chat/unread` and the `chat` section of `GET /me/work` share one summary build per person while it runs, instead of each poll starting its own. The summary is cached for 30 seconds (was 5), the same as the document-discovery cache, and its per-nest work runs in parallel. On a one-instance deployment the slow polls had filled every request slot and Cloud Run answered 429. The unread count can now be up to 30 seconds old. No API change.
- 0821511: The Control room is for superadmins only (po-1406). Since first-run onboarding every user owns a nest, so the 2026-11-09 rule that showed it to nest owners and admins showed it to everyone while Surfaces was on. Now only a signed-in superadmin (never `AUTH_MODE=open`) sees it in the rail; anyone else who opens `/control-room` lands on Nests. The REST reads that serve the page (`GET /ledger`, `/ledger/:entryId`, `/rollups`, `/nests/:id/ledger`, `/nests/:id/ledger/export`, `/nests/:id/rollups`, `/surfaces/cold-start`) answer `403` to anyone else. A key scoped to the nest still reads that nest's ledger and rollups: that is an agent reading its own nest. Agents keep registering and reporting runs (`POST /nests/:id/agents`, `POST /nests/:id/run/:agent`, `POST /runs/:id/steps`, `PATCH /runs/:id`) and every `context_agent_*` and `context_surfaces_cold_start` MCP tool works as before.
- b437f70: A bound Slack channel can now be managed from Control room → Setup → Choose channels (po-1437). Each bound row shows its state ("Listening", "Paused by an admin", "Paused: the reader check failed", "Paused: a member removed Nest") and a Manage menu: Pause listening / Resume listening, Move to another nest, Stop listening and History. Pause, Resume, Move and Stop each ask "Why?" and stay disabled until a reason is given; Move checks the new nest with the guard first and changes nothing when it is refused.

  Every change goes on the channel's history (new append-only table `surface_binding_history`, migration 101 on SQLite and Postgres): what happened, when, the reason, and the actual person (user id plus their email at the time), so the team can trace who turned listening on or off and why. Pauses and removals nobody chose (the reader check, a member's `/nest leave`, the app uninstalled from Slack's side, the channel archived) are recorded as Nest.

  API: new `POST /surfaces/bindings/:id/pause` and `GET /surfaces/bindings/:id/history`; `pause`, `resume` and `DELETE` now require `{ reason }` (422 without); `POST /surfaces/bindings` takes an optional `reason`. An admin pause is `paused_guard` with `paused_by_admin: true` (stored as `pause_reason = 'admin'`), purges and withdraws like any pause, sends no "guard failed" alert, and only Resume (which re-runs the guard) brings it back. The MCP delete/resume tools are unchanged and record "(via MCP, no reason given)".

  Disconnect Slack: the confirm dialog now names every channel that stops listening and says each one gets a message. On disconnect, while the bot token still works, Nest posts in each bound channel (not DMs) "Nest was disconnected from this Slack workspace by <name>. It no longer reads or saves anything from this channel. Notes already approved stay in the nest.", and each channel's history records "Slack disconnected by <email>" as that person (user id and email). `DELETE /surfaces/installs/:id` returns `told`, the number of channels that got the message; the MCP disconnect tool records the same with its caller.

- 6a74b97: The document's ⋮ menu offers "Share public link" only once the document has loaded. Before, on a slow connection, it could be chosen while "Loading document…" was showing. It then published the document and said "“Untitled” is now public" (PO-1396).
- 18c1211: Control room → Setup: the "Can't listen here" warning is now a one-line summary ("4 people who can read Ops can't be found in #zephyr-ops.") followed by one list per reason (not in the channel, no Slack user with the same email, no account on this server yet), instead of a repeated sentence per person (po-1440). When a reader has no Slack user with the same email, the warning also lists the channel members not matched to an account, with the email Slack has confirmed for them, so a mismatch such as `.com` against `.io` shows at a glance (po-1445). The binding preview carries that as `members_not_readers[].slack_email` (confirmed emails only, unmatched members only, preview only, never stored). Step 2 has a Refresh list button, so a channel Nest was just invited to shows without a page reload.
- 6fada32: Slack connect now checks the server before sending anyone to Slack, and every connect failure says how to fix it (po-1444). When `PUBLIC_BASE_URL` is unset, not `https://`, or a localhost or private address, "Open Slack to approve" refuses with a page that names the address and lists the steps, starting with Server settings → Basic → Public base URL. Before, Slack showed its own `redirect_uri did not match` page and never came back. It also refuses when the server was opened at a different address from its public base URL (for example localhost while the public URL is another server's domain), because Slack sends the browser back to the public base URL and the install could only finish there; the address comes from `X-Forwarded-Host`, else `Host`. Control room → Setup step 1 shows a checklist (Slack can reach this server, you opened it at its public address, message buffer key set, model key set), each line with its fix, and the exact redirect URL the Slack app must list, with a Copy button. `GET /surfaces/status` carries a `readiness` block for server admins (booleans and the public URL only, never a secret). The OAuth callback explains Slack's own `error` (a cancelled install says so instead of "This sign-in link isn't valid"), the session-mismatch message says to finish in the same browser within 10 minutes, and the start routes' errors render as a page in the browser instead of raw JSON.
- c00952e: Control room → Setup now has a Disconnect Slack button once a workspace is connected (po-1436). A confirm dialog says what goes and what stays: pending review cards are withdrawn, the Slack token is revoked, and channel bindings, drafts and linked Slack users are removed; approved notes, nest access and the audit history stay. The wizard then returns to Connect Slack so a different workspace can be connected. It uses the existing admin `DELETE /surfaces/installs/:id`.
- 1b6ea55: Control room → Setup: a nest reader who is in the Slack channel with the same email, but whose account link was refused (for example their email here is not verified, or their account is already linked to another Slack user), no longer shows as both "Not in #channel" and "In #channel but not matched to an account here". They now show once, under "In #channel with the same email, but not linked to their account", with the reason. The binding preview carries this as `absent_readers[].reason: "not_linked"` with `match_reason` (po-1467).
- cc8498c: A Surfaces listener window whose judge run fails now says why (po-1407). The Control room ledger row reads "Run failed" with a plain reason (the model account is out of credit, the model key was refused, the model is rate-limited, timed out or refused the request, Slack or the nest couldn't be read, …) in place of "No reason given"; the window gets a failed run the trace can follow, and the ledger MCP tools return the same `reason_code`. The server log line names the error class, the reason code and the HTTP status, never the error message. An out-of-credit model account also sends server admins one notice a day per nest. Separately, the judge no longer fails on models that reject `temperature`: it calls them at their default.
- d88f290: Server settings → Surfaces (po-1448). The buffer key has a **Generate** button: it makes 32 random bytes in the browser (base64, the same as `openssl rand -base64 32`) and fills the field; the key reaches the server only on Save. When a key is already saved, Generate first asks, because messages Nest is holding were encrypted with the old key and are lost. The Hosted Slack app card has a "Where do I find these?" guide: where the Client ID, Client Secret and Signing Secret are in Slack (Basic Information → App Credentials), and this server's redirect, events, interactions and `/nest` command URLs, each with a Copy button, built from the Public base URL (or a note to set it first). UI only; no API change.
- bcd3668: Failed agent runs now say why in the Control room ledger instead of "No reason given" (po-1452). The channel watcher and the scheduled metacognition runner classify a failure with the same fixed codes as the Slack judge (po-1407): `model_rejected`, `model_auth`, `model_billing`, `model_rate_limited`, `model_timeout`, `model_error`, `nest_read_failed`, plus `server_stopped` for a run the server stopped under. The code goes on `runs.reason_code`, which is what the ledger reads; the trace also keeps the HTTP status. `closeRun()` takes an optional `reasonCode` that only server closers set; the REST, MCP and agent-event close paths are unchanged. The watcher's log line is now `[watch] run <id> in <nest> #<channel> failed: <class> reason=<code> status=<http>` and never carries the error message, which can contain a key or chat text.

## 4.0.0

### Major Changes

- v4.0.0: team chat and channels for people and agents, the Control Room, first-run onboarding, document sharing and a single review queue.

  **Breaking changes:**

  - On a shared deployment (`SHARED_DEPLOYMENT` on), "Share with a team…" replaces Organization visibility. A nest that is already org keeps it.
  - Channels are members-only to read. A visitor to a public nest sees no channel, and the docs site leaves channel nodes out. You cannot untag, move or delete a channel node through the document routes. Archive it instead.
  - Only a reviewer with approval authority can approve or reject an external edit. Everyone else gets `403`, or `404` for a document they cannot open.
  - Governance reads (activity, comments, external edits, watchers, deletion queue) and comment writes return only documents the caller can read.
  - MCP `context_my_work` returns the person's notification list only when you ask for it.
  - `GET /nests/:id/mentionable` and the `people` list on `GET /nests/:id/collaborators` no longer include directory accounts.

### Minor Changes

- b4a54f2: Agent control room, backend (po-1186 CR1). A decision ledger records every agent decision, including decisions to do nothing, with the chain from the run to the saved version: `GET /nests/:id/ledger`, `GET /ledger/:entryId` (chain, steps and gaps), `GET /nests/:id/ledger/export` (CSV/NDJSON, logged in the activity log) and day/week rollups (`GET /nests/:id/rollups`). Org-wide views (`GET /ledger`, `GET /rollups`) cover every nest for a server admin and the nests you administer otherwise. Outside agents report through the runs API with a nest-scoped key: `POST /nests/:id/agents` registers one, `report_only` runs skip the bundle, typed `decision` / `proposal` / `outcome` steps are validated, and starts and steps take an `Idempotency-Key`. New `AGENT_EVENTS_RATE_PER_MIN` and `AGENT_RUNS_RATE_PER_MIN` limits. Personal-nest rows stay redacted for everyone but their owner. Every route has a `context_agent_*` MCP tool. The Slack listener's run is now linked to the window it judged.
- 6f333ed: Artifact cards, agent wake-up and promote-to-node (agent team stream, S3). A `[[wikilink]]`, document link or hosted-artifact URL in a comment or channel message now shows as a card with the node's title, type, stage and version, resolved for each viewer: someone who can't read the node sees only the link, never its title. Cards come from a new batch endpoint, `POST /nests/:id/cards`, and ride on every channel message (`cards`) in the timeline and in MCP `context_channel_read`. Nest admins can give an agent handle a webhook target (`/nests/:id/agent-webhooks`, MCP `context_agent_webhooks`, or nest settings → Agent webhooks; public https only, the signing secret shown once; a rotate without a URL keeps the stored one). An @mention of that handle in a person's message sends one signed POST (`X-ContextNest-Signature`, HMAC-SHA256) with the nest, channel, thread, message id and handle, never the text. Each message is sent once (`Idempotency-Key`), an agent's own message doesn't wake it, and wake-ups are rate-limited per thread. A thread can be promoted to a decision or task node (`POST /nests/:id/threads/:threadId/promote`, MCP `context_promote_thread`): the node quotes the thread, records `source_thread`, and the thread gets a reply linking it. People who can create documents get Decision and Task buttons on channel posts and on document comment threads. Migration 095 adds `agent_webhooks` and `agent_wake_deliveries`.
- 0075483: Experimental channels (agent team stream, S1). With `EXPERIMENTAL_AGENT_STREAM` on (Settings → Features → Channels), each nest gets a Channels view: Slack-style channels where agents and people post, reply in threads and @mention each other next to the knowledge. A channel is an ordinary node under `channels/`, and its messages are the node's comment threads, so @mention notifications work as they do on documents. Posting in a channel needs write access to the nest; readers can read. Messages an agent writes show as "grok, on behalf of alice@acme.com", from the API key label or the MCP client name. New: `GET/POST /nests/:id/channels`, `GET /nests/:id/channels/:name` (timeline, or `?thread=`), `POST /nests/:id/channels/:name/archive`, and MCP `context_channels` and `context_channel_read`; `context_comment` posts. The view pages older posts on demand and can show, archive and restore archived channels. Off by default: the routes answer 404 and nothing shows.
- af894fb: Mentions in My Work (agent team stream, S2). `GET /me/work` gains a `mentions` section: the open comment threads, in channels and on documents, that @mention you and that you haven't answered yet (replied in after the mention, or resolved), across every nest you can read. It pages on its own (`mentions_limit`, `mentions_offset`, `mentions_pagination`) and counts once in the My Work badge. The matching "mentioned you" notification no longer counts a second time. My Work shows a Mentions list, and each row opens the thread, either in the channel timeline or on the document. New MCP tool `context_my_work` returns the same sections as `/me/work`; on a nest-scoped key it returns only that nest. Mentions are recorded when a person posts, in a new `comment_mentions` table (migration 085). An `@handle` that names no person is kept for the agent-identity work to claim. Mentions posted before the upgrade are not backfilled, so the Mentions list starts empty.
- dc79368: Channels usability pass for people (agent team stream, S4). The Channels page now updates on its own: it re-reads the channel list about every 12 seconds while the tab is visible (and at once when you come back to it, never in a hidden tab) and fetches only what is new for the open channel. Posts are ordered by latest activity, the number beside a channel is unread messages (cleared when you open it), and landing on the page opens the most recently active channel. Messages render as markdown with the same renderer as document comments, with clickable links; mentions show display names, an agent as an agent, and a name that matched nobody as unresolved (muted, dotted underline). A `[[wikilink]]` in a message is a link titled from the message's own card for it. The message box and the reply box are the document comment box in a chat mode: Enter sends and Shift+Enter adds a line (on a touch device Enter adds a line and the button sends; document comments are unchanged), with `@` offering the nest's people and its agent handles; after posting, a toast says when a name matched nobody or an agent has no wake-up webhook. The selected channel and the open thread live in the URL (`?channel=&thread=`), so reload, Back/Forward and a copied link restore the view; a channel mention in My Work now opens its thread in-app, scrolled to and highlighted, and the link survives signing in. My Work mentions have **Mark done**, show display names, and their excerpt is one line of plain text. **While channels are on, channel nodes no longer show up as documents** for people on the nest: the sidebar tree, the nest overview (contents, counts, recently edited), the Documents tab, the Board, the Graph and search leave them out, and a channel node's document address opens its channel; with the switch off nothing changes. Every person added to the nest gets the message box (a read-only collaborator included); where posting is refused (an archived channel or nest) the reason stands in its place. Promote opens a dialog (decision or task, an editable prefilled title, an optional summary) and a promoted post links to its node; promoting again links to the existing one. Archiving asks first, offers Undo, and archived channels have their own section with Restore. A failed read shows as an error with Retry, never as an empty page; older posts load with "Load more", and an open thread shows its first 200 replies. The Channels entry is shown only to people added to the nest. Agent webhooks: the one-time signing secret appears in a dialog with a copy button, each row shows its last delivery, sends a test event, and rotates its secret without the URL again; removing asks first. On a phone the channel list is a switcher above the conversation and a post's actions fold into one menu. `@name.` at the end of a sentence now reads as `@name` in the editor and in comments, as the server reads it. Editing or deleting your own message is not part of this release (no server route yet).
- 5de57fe: Channels for agents, and the server side of the channels usability pass (agent team stream, S4). **Who may post changed:** people added to the nest post in a channel, a read-only collaborator included (it was writers only). The public, someone whose only way in is a document share, and a read-only API key still can't; creating, archiving and promoting stay with the nest's writers. Channels are now members-only to read as well: a visitor to a public nest sees no channel, and the docs site leaves channel nodes out. A channel node can no longer be untagged, moved or deleted through the document routes (archive it instead). For agents over MCP: `context_my_work` lists the threads that tag the agent a key's label or `client.agent` names (`for_agent`), takes `sections` and `limit`, and no longer returns the person's notification list unless asked; `context_comment` takes `channel` (a name, `#name` or node id) or just `thread`, and returns `thread_id`, `comment_id` and what each @name reached; `context_channel_read` takes `since` and returns only what is new; a read-only key can list channels and is told plainly it can't write; the wake-up POST carries `author`, an `excerpt` and the `read` call, and a failed one is retried three times. An API key's label alone no longer shows a message as "<label>, on behalf of <person>": only a declared `client.agent` does. For the Channels page: the timeline is ordered by latest activity; every channel carries `unread` and `last_activity_at`, with `POST /channels/:name/read` to mark it read and `?since=` for a cheap refresh; `POST /me/work/mentions/:threadId/done` marks a mention done; promote takes `title` and `summary`, quotes with names and readable times, and returns the existing node instead of making a duplicate; a channel reply notifies only who it mentions; agent webhooks show their last delivery, can be tested (`POST …/agent-webhooks/:handle/test`) and rotated without retyping the URL; `GET /nests/:id/agent-handles` lists the agents a composer can offer; every message carries display names and which @names resolved. `@name.` at the end of a sentence now reaches `name`. Only a person added to the nest wakes an agent now (a visitor's comment on a public page doesn't), and the wake-up carries `author_email`. The nest activity log and the flat comment list return only what the caller can read. Migration 096 adds `stream_marks` and three columns on `agent_wake_deliveries`. No new MCP tools.
- 5d4ccf8: Control room dashboard (po-1186 CR2): the Overview (tiles, distillation by day with the no-proposal reasons, cold start, channels with the paused-channel alert, rollups), the Decision ledger (filters, totals, CSV export, a trace drawer from the run to the saved version) and Agents (every agent that reported, external ones included, plus how to connect one). Nest owners and admins now see the Control room for the nests they administer; Setup stays server-admin only. New read route `GET /surfaces/cold-start` (MCP `context_surfaces_cold_start`); rollups gain `by=reason` and `last_at` / `source` on every row.
- b63411f: New Control room page (Workspace, server admins, while Surfaces is on) with a guided Slack setup: connect the workspace, pick channels, see who can read each nest before anything is saved (with ways to fix a refusal), preview and apply starter folders, then turn listening on. Setup works out where you left off from what is already set up. A "How it works" tab explains how the listener decides what to keep. Channel members get a public page, `/about/surfaces`, that the bot's first message in a channel now links to. New read route `GET /surfaces/slack/installs/:id/channels` (MCP `context_surfaces_slack_channels_list`) lists the channels the bot is in. Overview, Decision ledger and Agents arrive in the next release.
- 80fc047: A Getting started screen for new people. Someone who signs in and owns no nest sees a welcome screen instead of an empty list: create their own nest in one click, connect their agents (Hootie, Claude, Duet, Muse, Grok, Hermes, Instinct, Goose) with the nest's MCP URL filled in and a check that turns green only when the agent really read the nest, then fill it — write, distill a public site or GitHub repo on the server with a default ontology kept as a versioned document in the nest (distilled documents land as drafts for the person to review), or connect their own Slack workspace. Skip closes it; Getting started on Home opens it again. New superadmin toggles: `onboarding_enabled`, `distill_enabled`, `surfaces_slack_self_serve`. New MCP tools: `context_onboarding` (also reads a distill job's progress with `job_id`), `context_onboarding_update`, `context_distill`.
- 32e1458: Documents can be archived. A steward archives from the document's menu; it leaves lists, counts, search and AI retrieval with its history kept, and comes back exactly as it was from the Archived documents list on the Documents tab. Agents get `context_archive` and `context_unarchive`. PDF documents can now be moved between folders.
- 6d4857c: Sharing a document takes one click. **Share public link** in a document's menu (and in the document row menu) copies its public link, or makes one first with the same defaults as the Publish dialog and says what became public, with Undo and Manage. Published pages (`/p/<slug>`) now show a title, an excerpt of the approved version and an image when the link is pasted into Slack, LinkedIn or a chat; a gated link shows no excerpt. Readers see one quiet line, **Make your own nest**, linking to this server's sign-up; a white-label nest shows none, and each link has its own switch for it in the Publish dialog (off for a document you send to a client). Published pages now ask search engines not to index them (`noindex, nofollow`, in the page and as an `X-Robots-Tag` header); link previews still work. An HTML document is now framed by the reader page so that line never goes inside it: printing such a page prints the visible part, and a script that fetched `/p/<slug>` for the HTML should fetch `/p/<slug>/view`. Agents can do the same over MCP: `context_public_link_create`, `context_public_links`, `context_public_link_update` and `context_public_link_revoke` mirror `/nests/:id/publications`; an agent must name `access_mode` when it creates a link, so an open link is never its default.
- f2f851c: The experimental document stream (`/stream` and the nest Stream tab) is now a dense feed. Each post shows an avatar, the person's name (not the email), "via <agent>" when the write named one, the nest, a compact time, what happened in one line with the change note, and a one-line excerpt. Reply, open and copy link sit on every post; Approve and Request changes appear on an in-review post for a reader who may review. Filters are one row: an All / People / Agents toggle, the active chips and a Filter menu. A "N new posts" pill polls a cheap `since` read. The nest Stream tab no longer shows the Total Documents tile. `GET /me/stream` adds `authorName`, `client`, `changeNote` and `review` on items, and the `source=agent|human` and `facets=0` query params. New MCP tool `context_stream` reads the same feed.
- 672b18f: Team chat harness, slice C1 — what you can do to one channel message (experimental, behind the channels switch `EXPERIMENTAL_AGENT_STREAM`; server and MCP, the screens follow). React to a message with an emoji or a shortcode (`:+1:`), and see who reacted on every read. Edit a message you wrote — the earlier text is kept and any member can read it; a name the edit adds is notified, a name it removes is dropped from that person's My Work. Delete a message you wrote: it becomes a tombstone that keeps its place and its replies, and leaves My Work and search at once; a nest owner or admin can delete anyone's, recorded as moderation. Pin messages in a channel and list the pins. Save a message for later and find it under `GET /me/saved` and the new `saved` section of My Work. Every message now has a permalink `url`, and `GET /nests/:id/messages/:id` opens one by id. Search a nest's channels (`GET /nests/:id/channels/search?q=`) or every nest you belong to (`GET /me/chat/search?q=`), newest first with excerpts and highlights — the same matcher as the document search, which now also returns matching channel messages (`messages`) next to its documents; it considers the 5,000 newest messages in scope. Pins and saved items are kept in the document pin store, so they go when a person leaves a nest, exactly as document pins do. `@channel` (and, until presence exists, `@here`) puts a message in front of every other person added to the nest, bounded at 200 people, and never wakes an agent. Over MCP: `context_message_read`, `context_message` (react, unreact, edit, delete, pin, unpin, save, unsave), `context_channel_search`, `context_channels { action: "pins" }` and `context_my_work { sections: ["saved"] }` return exactly what the routes return. Everyone added to the nest can do all of this, a read-only collaborator included; the public and document-share grantees can't, and a read-only API key can only read. With the switch off none of it exists.
- 494efe1: Hire agents, and recommend them (team chat harness, C10; server and MCP, behind `EXPERIMENTAL_AGENT_STREAM`). A person on a nest can see the kinds of agent this server can offer (`GET /nests/:id/hire/catalog` — Hootie, a watcher, a webhook agent, a key agent — each in plain words with what it needs, what it may do, its cost, who may hire it and whether it is available right now), hire one in one call (`POST /nests/:id/hire`), see who is hired with a status (`GET /nests/:id/hire`), and let one go (`DELETE /nests/:id/hire/:kind/:handle`). Hiring creates the existing thing underneath through its own service and gate — a per-nest Hootie row, a metacognition agent over the channels folder, an agent webhook with its one-time secret, a nest-scoped agent key returned once — and the hired list is derived from those rows. `announce: true` posts one welcome line per channel as the hiring person, never model text. Rule-based recommendations (`GET /nests/:id/agents/recommendations`, at most five, no model calls): questions nobody answered for a day, a channel that keeps turning threads into records, an @name people keep tagging that nobody answers to, a webhook that isn't getting through, a key agent silent for a month — each with evidence links and a ready hire payload, limited to what the caller can read, dismissible per person. The channel list carries `recommendations_count` for a quiet badge. MCP: `context_hire_catalog`, `context_hire_agent`, `context_hired_agents`, `context_agent_recommendations`. Migration 100 adds `hired_agents` (Hootie's per-nest row only).
- 3b0df7d: Team chat, slice C2 (PO-1197). One switch, `TEAM_CHAT_ENABLED` (superadmin `team_chat_enabled`; `/health` `team_chat`; `EXPERIMENTAL_AGENT_STREAM` stays as its alias), and a per-nest chat setting an owner or admin can turn off. Direct and group conversations between members of a nest — ordinary nodes under `nodes/conversations/`, their messages the node's threads, their members the node's shares, agents by handle — with create/find by member set, list, read, mark read, leave and add. Private channels (a channel tagged `#private` with a member list: create, invite, join, leave, members, make public/private), invisible to non-members everywhere. Notification levels `all | mentions | none` per nest and per conversation, honoured by the mention fan-out. Presence heartbeats and typing, and `GET /nests/:id/chat/events`, a live event stream with `Last-Event-ID` resume. `GET /me/chat/unread` and a `chat` section of My Work. MCP twins: `context_conversations`, `context_conversation_read`, `context_channel_members`, `context_chat_preferences`, `context_presence`.
- e61353a: Memory snowball (team chat C6). Every conversation can now grow the nest's memory, through the review queue and attributed to a person. **Remember this** — `POST /nests/:id/threads/:threadId/remember { message_id?, kind?: "note" | "decision" | "task" | "fact", title?, summary?, folder? }` (MCP `context_remember`) — turns one message or a whole thread into a node the way the caller's own draft lands: on a governed nest a draft in the review queue requested by them, elsewhere published. The node quotes the source with names and times, records `source_thread`, and the thread gets a reply linking it; the same (thread, message, kind) twice returns the existing node. A caller declaring `client.agent` creates it under their person's login with the agent recorded as proposer; a read-only member is told to ask a writer or @mention one. **Corrections** — `POST …/threads/:threadId/correct { message_id, node_id, replacement?, note? }` (`context_correct`) — make the edit proposal a person's own edit would: a new draft version of the node with a marked "Correction from #channel (date), by name" block, submitted for review. **Thread ↔ node relations** are recorded automatically as `task:discussed-in` edges when a message links a node and when a thread is promoted, remembered, corrected or proposed from: `GET …/nodes/:id/relations` and `context_relations` gain `discussed_in`, channel posts and thread reads gain `related_nodes`, never naming a node the reader can't open. **Channel knowledge** — `GET …/channels/:name/knowledge` (`context_channel_knowledge`) lists the nodes a channel produced with their review status and open proposals; the channel list carries `knowledge_count` and `watched`. **Channel watcher** — `PUT …/channels/:name/watch { enabled, mode: "quiet" | "asks", quiet_minutes?, agent? }`, `GET`, `POST …/watch/run` (`context_channel_watch`, owner/admin) adds the nest's existing metacognition agent to a channel: after a quiet window with no new message, or on "@nest remember this", it judges a bounded batch (silent on chatter, logged why) and proposes nodes, edits and relations as drafts under review in its persona's name; it never posts in the channel, and without a model key the setting saves as inactive. **Decision ledger** — `GET /nests/:id/decisions` (`context_decisions`): every decision promoted or remembered from a thread, newest first, with who decided, when and the source thread. No migration: every store is an existing table. Channel routes and tools follow `EXPERIMENTAL_AGENT_STREAM`; remember, correct and the ledger work on document threads too, like promote.
- f773504: The nest in the conversation (team chat C7, experimental, `EXPERIMENTAL_AGENT_STREAM`). With Hootie on, `@hootie` (or `@nest`) in a channel post or reply asks the nest from inside the thread: the same Hootie turn as the panel runs as the person who asked — their retrieval, their read tools, their citations — with the thread's earlier messages as quoted, untrusted context, and the answer lands in the thread as a message from "Hootie, for <asker>", marked as model text with the citations the server verified (links in it are inert). It is attributed to the agent, never to a person, and it notifies and wakes nobody. When Hootie wants to write, it doesn't: a proposal becomes a draft authored by `hootie` in the review queue plus a card in the thread, and a reviewer approves or rejects it with the ordinary review routes; the card follows the decision. `POST /nests/:id/ask` and MCP `context_ask_nest` run the same turn on demand (posting only with `post: true`). Every agent the nest knows gets a profile — what it is, when it was last seen, what it did, what it knows (only what you can read), whether a mention wakes it — at `GET /nests/:id/agent-profiles[/:handle]` and MCP `context_agents`; an owner or admin can describe it. Handoffs between people and agents are recorded in the thread as ordinary messages that mention the target (so they land in My Work or wake the agent), with accept and done (`POST /nests/:id/threads/:threadId/handoff`, `/handoffs/:messageId/accept|done`, MCP `context_handoff`). The handles `hootie`, `nest`, `channel`, `here` and `everyone` are reserved, and the marks only the server writes into a message (`model_answer`, `proposal`, `handoff`, …) can't be forged through `client`. Migration 099 adds `agent_profiles` (the description).
- 0e1b4ec: Team sharing replaces "Organization" on a server that hosts several organizations. With `SHARED_DEPLOYMENT` on, the visibility picker offers "Share with a team…" instead of Organization (a nest that is already org still shows it), the Share dialog and the Collaborators add control open on Teams, and a user with no teams can create one and share the nest in one step. Teams now follow the deployment kind: on a shared deployment a user sees only the teams they own or are on, as before; on a single-organization server every team is listed and a nest admin may share any team. New MCP tool `context_nest_teams` (list, share, unshare) mirrors `/nests/:id/teams`, including `confirm_billing` when a share raises what a member is billed.

### Patch Changes

- Break an import cycle that could crash the agent feed fetch on load. The SSRF fence helpers (`isForbiddenConnectorHost`, `embeddedIPv4` and the private-range checks) move from `src/notify/dispatch.ts` to a dependency-free `src/notify/host-guard.ts`; `dispatch.ts` re-exports them, so callers are unchanged. Before, `metacognition/net.ts` reached `metacognition/tools.ts` through the team chat modules and, when loaded first, failed with `TypeError: __name is not a function`. CI on Node 20 skipped the test that shows it.
- a0d3d73: The activity and comment reads now answer only for documents the caller can read. `GET /nests/:id/activity` leaves out entries for documents the caller can't open, and `GET …/nodes/:id/activity`, `GET …/nodes/:id/comments` and `GET …/nodes/:id/task-log` answer with an empty list for such a document, the same as for one that doesn't exist. This affects people who reach a nest only because it is public or org-visible (they get approved documents' entries only) and callers below write for a document proposed from chat that is still pending. People added to the nest see what they saw before.
- 8b84e14: Agents now get a link a person can open. `nest_index` and `GET /index` give each nest a `web_url`, and `context_get`, `context_create`, `context_update`, `context_list`, `context_search` and `context_upload` include the document's web app address in their result. REST create and update responses carry `web_url` too. A browser that opens `/nests/<id>` is sent to `/nest/<id>` instead of getting JSON or a 404.

  An HTML page posted by an agent now renders as a page. `context_create` says to use `type: "artifact"` with the raw HTML as `content`. A document whose whole body is one `html` code fence or a full HTML document is stored as an artifact with the fence removed, and the result says so; when artifacts are disabled it is stored as sent and the result says that. This applies to MCP and to REST calls made with an API key.

- 2c8c773: The Board's Assign picker lists the nest's members only. To assign someone new, a nest owner or admin types their full email: a "Share nest with …" row appears and opens the existing "Share this nest to assign them?" dialog, where they pick the role. Once shared, the person shows in the picker like any member.
- b9403ea: MCP tools now list `confirm_billing` only where it does something: `context_share_nest`, `context_grant`, `context_assign_steward` and `context_resolve_access_request`. Every other tool, including all of the server-level `/mcp`, no longer shows a billing parameter it never used. Confirming a raise works as before.
- 2c8c773: Creating a task with "+ Add task" on the Board keeps you on the Board: the new card appears in the column it was added to, and a "Task created" message offers an Open button to go to it. Before, the Board closed and the task opened in the document editor after every add.
- 2c8c773: Board filters now hide cards, not columns. Turning on "Tasks only" (or the assignee, tag, title, Completed or Hide blocked filters) used to drop every column the filter emptied; those columns now stay on the board, empty, and still take a dropped card. Columns you hid on purpose stay hidden.
- 2c8c773: The Board's "Hide blocked" filter now shows when it is on: the button takes the same highlighted style as "Tasks only" (tinted background, border, primary text) and returns to plain when turned off.
- 2c8c773: Two boards in the same nest can no longer have the same name (ignoring case). Renaming a board to a name another board already has is refused with "A board named "X" already exists in this nest. Pick another name.", and so is sharing a private board whose name a shared board already uses. "New board" and "Duplicate" pick the next free name ("Untitled board 2", "Sprint copy 2") instead of saving a duplicate. Someone else's private board doesn't count, so its name stays hidden.
- 2c8c773: A task filed in a folder named like one of the nest's done tags (a "Done" column on a folder board, for example `projects/done`) no longer shows the red overdue warning on its Board card or in the List view's Due column. Tasks completed through a done tag already hid it.
- 5b0740c: Approving or rejecting an external (on-disk) edit now takes the same authority as approving a version of that document: on a governed nest, whoever may approve it; on a nest without stewardship, whoever may edit it. Everyone else gets `403` (or `404` for a document they cannot open), and the editor's external-edit banner no longer offers them Approve and Reject. Separately, the nest middleware now recognises the read-tier review actions (approve, reject, submit-review, cancel-review, comments, annotations, deletion requests, push decisions) only as POSTs to those routes, so a document whose name starts with one of those words takes the same write access as any other document.
- 2c8c773: In the Fields tab, removing the option a Select field uses as its Default value now sets Default value back to None, as changing the Type already does. Before, the box went blank while the form kept the removed option, and Add field failed with an error about a value nobody could see.
- 0075483: Fix a startup crash on SQLite ("This database connection is busy executing a query") when upgrading a database that already has runs with traces: the run-totals migration (090) no longer writes while a read cursor is open.
- 2c8c773: The Board's folder columns and the Graph's folder nodes now name folders the same way the Documents tree does: `folder-1` reads "Folder 1" everywhere, instead of "Folder-1" on the Board and "folder-1" in the Graph. The column tooltip still shows the full folder path.
- 2c8c773: The footer with the version number now sits at the bottom of the window on short pages, instead of right under the content in the middle of the screen. On long pages it still follows the content.
- 5450825: More governance routes now answer only for documents the caller can read. Pending external edits (`GET /nests/:id/external-edits`, `GET …/nodes/:id/external-edits` and `…/external-edits/:suggestionId`) are served for readable documents only, and never to someone who reaches a nest only because it is public or org-visible, since a pending edit is text nobody approved; `?refresh=true` rescans the disk only for callers with write access. `GET …/nodes/:id/watchers` answers with an empty list for a document the caller can't open, and for every document when the caller reaches the nest only through its visibility. `GET /nests/:id/deletion-requests` and MCP `context_deletion_queue` list only requests about documents the caller can read (folder and nest requests: people who read the whole nest). `POST …/nodes/:id/comments` and `…/comments/:commentId/resolve` answer 404 for a document the caller can't open. People added to the nest see and do what they did before.
- 699bdf2: Add a header ribbon so review work is visible from anywhere. My Work (with its waiting count) and My Drafts now sit in the top bar on every page, including inside a nest, so reviewers no longer miss other nests' items. When a nest is open, Browse and Instructions appear beside them and always act on that nest. Labels show on wide screens; narrower screens show icons with counts and tooltips.
- 8327cff: Someone invited to a nest no longer lands on the Getting started screen. A first run is now a person who owns no nest and was let into nobody else's (collaborator, steward, team share, or a share on one document). An invited person opens Home on their nest list with the shared nest in it, and Getting started is still there. A public or org-visible nest they can merely read does not count, so someone who reaches nothing still gets the welcome screen. `GET /onboarding` and `context_onboarding` report the same rule and a new `shared_nests` count. A link to a nest or a document followed while signed out now opens that nest or document after sign-in, including a sign-in that leaves the page (PromptOwl, Google, single sign-on).
- 2c8c773: The Board's List layout now shows empty groups, the same way Board layout shows empty columns: an empty folder (or any column with no cards) appears as a group with a count of 0 instead of vanishing when you switch to List.
- 699bdf2: The My Work count in the header turns red when something waiting on you is urgent: a review filed as urgent, a task marked urgent, or a task past its due day. Hover it to see how many are urgent. The count itself is unchanged, and the red pill also reads "(N urgent)" to screen readers, so colour isn't the only signal.
- 2c8c773: Clearing a nest's name in the header (or leaving only spaces) no longer leaves the header blank. The field says why the name can't be used ("Name is required", or the other nest-name rules) while you type, and on Enter or clicking away it puts the last saved name back. Nothing is saved until the name is valid.
- 699bdf2: One sidebar everywhere. The left rail now lists your nests on every page, on the dashboard as well as inside a nest, with the filter box and the current nest unfolded. Teams, API keys, Connected apps, Teammates, Server settings, Activity trace and Message log move out of the rail into one "Workspace settings" page, opened from the account menu and framed by its own left nav. "How it works" moves into the account menu too. My Work and My Drafts stay in the header ribbon, and show in the rail only on phones where the ribbon is hidden.
- 2c8c773: The New Nest dialog opens empty after Cancel. Cancelling or closing it used to keep the typed name and description, so the next New Nest showed the old text until the page was reloaded.
- 180bf75: With sign-in turned off (`AUTH_MODE=open`), a pending external edit on a public or org-visible nest that an account made before sign-in was turned off is shown again. `GET /nests/:id/external-edits`, `GET …/nodes/:id/external-edits` and `GET …/nodes/:id/external-edits/:suggestionId` answered as if there were none, so the edit could be approved or rejected but not seen. Only the local user (no credential) gets this: an API key or session sent to an open-mode server authenticates as itself and keeps every access check. With sign-in on, nothing changes: someone who reaches a nest only because it is public or org-visible still sees no pending external edits.
- 2c8c773: The @mention menus and the assignee picker list the nest's own people only, never every account on the server, even with Settings → Features → People directory on. `GET /nests/:id/mentionable` and the `people` list on `GET /nests/:id/collaborators` no longer add directory accounts, so a nest member can't browse unrelated users' names and email addresses. With the setting on, typing an `@` with someone's exact email (or unique name) still invites them, as before.
- 699bdf2: The Changes tab of the review pane now opens with a one-line "What changed" summary above the diff: how many lines were added and removed, and which sections they sit in. It is worked out from the two versions directly, so it is instant and needs no model.
- 699bdf2: Approving or sending back several documents in a row no longer makes the review screen re-read the whole nest after every click. The first decision still updates the screen straight away. The ones that follow share a single refresh a couple of seconds later, so a reviewer clearing a queue sends a fraction of the requests and is far less likely to hit "Rate exceeded."
- 699bdf2: Make review decisions clearer and faster. My Work is now the one review queue, with a pane that shows who sent the change, a plain summary of what changed and a decision bar that stays on screen. Reviewers can send a change back with Request changes or close it with Reject, and the history records which one happened. A bulk bar approves a whole selection at once and names what it will approve. New nests start with Icebox, Prioritized, In process, In review and Done stages, and the board opens on them. Settings, Activity and Invite replace the old nest menu entries. The left rail is navy to match PromptOwl.
- 4471da0: A non-admin reviewer can now reject a draft in an admin-only folder, on the web, over MCP and from Slack. Approving there stays admin-only, and Slack now says so instead of claiming the clicker isn't a reviewer.
- 97a3e45: Stream feed follow-up (po-1375). MCP tools that declare a string `enum` (`context_headless`, `context_set_visibility`, `context_nest_teams`, `context_systems`, `context_stream`) now have it enforced by the MCP layer since po-1214: an out-of-enum value is refused as invalid params before the tool runs, instead of reaching the tool's own error, and `tools/list` advertises the allowed values. On the server-level `/mcp`, `context_stream` and `context_versions` now follow REST's license rule for version history: unlicensed past the Free tier, suspended or offline-locked, they answer with the read-only message, as `GET /me/stream` and `GET …/versions` answer 503. `context_stream`'s input schema is generated from zod (same arguments). A change note a person writes that merely starts "Auto-published on " now shows on the stream; only the server's exact stamp is hidden.
- 2c8c773: Task numbering's Save button stays disabled while the ticket prefix can't be saved: empty with "Number new tasks" on, or not 2–6 letters or digits starting with a letter. One plain message under the field says why. Before, Save went through and a second error appeared naming the internal setting `task_rules.ticket_prefix`.
- 2c8c773: Task numbering's Start at box now says "Start at must be a number from 1 to 999999999." for 0 (or a number past the limit) and keeps Save disabled. Before, Save went through and the error named the internal setting `task_rules.ticket_start_at`.
- 2c8c773: Adding a second `ticket:` tag to a numbered task (for example `ticket:qa-99` on QA-2) is now refused with "This task is QA-2. Ticket numbers are assigned once and can't be changed." Before, the server dropped the tag without saying so and the editor reported "Tag added. Saved.", then the tag was gone after a reload. The editor now shows the server's reason and takes the tag back off.
- 2c8c773: A task's `ticket:` tag (its number, such as `ticket:qa-2`) no longer shows as an ordinary tag chip in the document editor, and ticket tags are no longer offered as suggestions in the tag field or the Board's bulk add-tag menu. The number still shows as the task's ID, and the server still refuses a ticket tag typed by hand on a numbered nest.
- f2726f5: Every place that shows who wrote a version now names both the human and the agent. The Compare dropdown reads `misha via mkt-amplifier · 2h ago`. Version History shows `Agent: mkt-amplifier` under `By:`, with the session and custom keys in the hover title. The document page shows `Last edited by <name> via <agent>` under "Created by". The node detail (`GET /nests/:nestId/nodes/:nodeId`) adds `last_edit` with the latest version's `edited_by`, `edited_at` and `client`. MCP `context_get` adds a `**Last edited by:**` line for the version it serves. A version with no agent reads as before.

## 3.1.1

### Patch Changes

- ebf0d22: MCP tools now list `confirm_billing` only where it does something: `context_share_nest`, `context_grant`, `context_assign_steward` and `context_resolve_access_request`. Every other tool, including all of the server-level `/mcp`, no longer shows a billing parameter it never used. Confirming a raise works as before. A client that checks arguments against the listed schema should stop sending `confirm_billing` to other tools.

## 3.1.0

### Minor Changes

- v3.1.0 — MCP endpoints that stop reconnect loops, metacognition tools moved to the nest endpoint, and folders in card view.

  **Upgrade note:** `context_metacognition_*` tools are no longer on the server-level `/mcp`. This only affects servers with `FEATURE_METACOGNITION` on. Any harness that calls them there must connect to `/nests/:id/mcp` instead, where the same tools work without the `nest` argument. MCP clients that used GET or DELETE on either endpoint now get `405`.

- dd16298: Metacognition tools are now on `/nests/:id/mcp` only. The server-level `/mcp` no longer lists or accepts `context_metacognition_*`, so connect to the nest's endpoint to set up or run an agent. Tools that can change a public docs site now declare `openWorldHint: true`.

### Patch Changes

- 24e57ba: The Documents tab's card view now shows folders. Open one to scope into it, and use the same actions as list view, including delete, without switching views.
- aa92486: A link to a document that doesn't exist now says "Not found" in the breadcrumb and browser tab, instead of "Untitled".
- 5299fbe: MCP endpoints (`/mcp` and `/nests/:id/mcp`) now answer GET and DELETE with 405 instead of opening an SSE stream that closed at once. MCP clients stop reconnecting in a loop, which had pinned the server's CPU and made Cloud Run turn requests away with 429s.
- ee08361: Reloading a document with the cursor still in a field no longer loses the edit. Unsaved changes, including View blocks, come back with the restored draft banner.

## 3.0.0

### Major Changes

- v3.0.0 — Views you can edit in the app, generated summary blocks, and MCP tools that declare what they do.

  **Breaking change:** a rotated or revoked `cnst_` key on `/mcp` and `/nests/:id/mcp` now gets `403` with `code: "invalid_key"` instead of `401`. Any MCP client or monitor that treats `401` as the signal for a dead key must also handle `403`. REST routes still answer `401`.

  **Deprecated:** `dry_run` on `context_metacognition_configure` still works. Use `context_metacognition_preview` instead.

### Minor Changes

- d81c769: Every MCP tool now declares `readOnlyHint`, `destructiveHint` and `openWorldHint` in `tools/list`, on `/mcp` and `/nests/:id/mcp`, so clients can warn before a risky call and the ChatGPT app can pass OpenAI's review. New read-only tool `context_metacognition_preview` checks an agent config without saving; `context_metacognition_configure` now only saves, and its `dry_run` still works but is deprecated.
- ceaac08: Views can now be created and edited in the app. A View's block list (node, list and callout blocks) is edited under its intro, with a preview that refreshes on save, and it appears in the sidebar's Views group. Other block kinds stay in place as locked rows. A node block that can't be shown now reads "This content is unavailable." for every cause, and `/health` reports `type_view_enabled`.
- 6afd645: View pages now render `summary` blocks: a model-written summary of the documents a selector matches, labeled "Generated summary" and listing the `id@version` of every source. It covers the approved version of each document, is cached against that exact set plus style and model, and regenerates only when one of them changes. A selector matching more than `max_nodes` (default 25) covers the first ones by id and says so. MCP `context_get` on a view adds the same text, label and sources to its prose. Each generated summary is a model call on the nest's model key, so it uses credits on PromptOwl's gateway.

### Patch Changes

- 37cf724: Board columns no longer scroll sideways or cut off task cards. A busy card's bottom row now wraps inside the card, and a very long tag shortens with an ellipsis instead of pushing past the column.
- 83eedcd: If a share on one page is revoked while Hootie is answering, Hootie can no longer open that page for the rest of the answer. It now re-checks access to the specific page right before reading it, and refuses the read if that check fails.
- c0124bc: A rotated or revoked API key on an MCP endpoint now fails with a clear "invalid or revoked" error instead of opening a sign-in screen that couldn't fix it. `/mcp` and `/nests/:id/mcp` answer a dead `cnst_` key with 403 `invalid_key`; REST routes still answer 401.
- 55b3dd5: MCP clients now see a plain title on every tool, a description on every parameter, and clearer tool descriptions. `initialize` reports `serverInfo` with the title "ContextNest" and the real server version. Tool names, inputs, results and permissions are unchanged.
- c21dd83: The licensing guide and the Editors tooltip on Settings → License now say that editors on Self-Hosted are counted and billed per person, instead of "Included". No change to limits or enforcement.
- 655061b: A named system now shows its configured name everywhere it appears on a document: version history (with a System badge), the compare menu and the Collaborators tab show the name instead of its generated `@system.contextnest.invalid` address.

## 2.5.0

### Minor Changes

- d0c0915: Board task rules: a nest can number its tasks (`PO-12`, click to copy), give every new task a default stage (`stage:backlog`), and keep exclusive tag groups such as `stage:` to one value per task. Stage columns follow the 8-stage workflow order with fixed colours, priorities show red to slate by urgency, and the board can group by any tag group (`#stage:`, `#surface:`). The document editor no longer shifts its prime, always-include and type rows under the cursor on focus.
- 4084485: Hootie reads more of the nest, still only as you. Besides searching, it can now open a document, list a folder, read boards and their items, check the review queue, and read a document's fields and relations — each one the same operation an MCP agent uses, run with your permissions and recorded in the activity log as Hootie's read. It keeps looking (within a per-question budget) when the first pass is thin, says what it searched, and if it stops early says so. Text inside documents is treated as data: it can't make Hootie open something it wasn't shown. Hootie's chat is now for signed-in people only; API keys get 403. Answers never load images or links the server didn't cite, and when you @mention someone, the answer posted with your comment can no longer carry a live link or image. The MCP review queue now shows a reader only their own requests and never counts rows it doesn't show.
- e67c9a5: **MCP `context_table_rows`**: agents can append, update and delete rows of a table node by key, the MCP twin of `POST /nests/:id/nodes/:nodeId/rows`. Same validation, concurrency and governance (a draft on a governed nest, optionally submitted for review), gated by the caller's own edit permission.
- v2.5.0 — Surfaces for Slack, views that write back to tables, and a Hootie that reads more of the nest.

  **Behaviour change:** `POST /nests/:id/chat` (Hootie) now answers signed-in people only. An API key gets `403` with `reason: "session_required"`. Any integration calling Hootie with an API key must move to a signed-in session or to the MCP tools.

- 5896f27: **Surfaces core: conversation bindings with a two-way privacy guard, and identity links.** The groundwork for capturing knowledge from Slack, Teams and email into a nest, with a person confirming each write. A conversation can be bound to a nest only when every reader of that nest is in the conversation (`capture_ok`). Nest content is shown back only when everyone in the conversation can read the nest (`surface_ok`). Server administrators are disclosed, not counted. Bindings pause automatically when membership or sharing changes, and a member can remove Nest from any conversation except general channels. Surface users link to Community users explicitly, by verified and confirmed email, or through a one-time sign-in link. New REST routes under `/surfaces/*`, a `/link/:token` page and 13 `context_surfaces_*` MCP tools. Off unless Surfaces is enabled.
- 2abacb6: **Surfaces seeds: give a new nest its shape in one click.** A seed is data, not code: folders, glossary definitions, a CONTEXT.md, an ontological thesis the listener reads, and the listener's settings (which folders it may propose into, domain tags, and categories it must never propose). Seeds ship bundled (`seeds/generic-team`) or live as approved nodes in a governed seed-library nest. Applying a seed is idempotent: it never duplicates, never overwrites a human edit, never re-creates something a person deleted, and can preview with `dry_run`. Admin-only folders such as `agents/` are enforced on every write, move, delete and approval path. DM private nests get the default seed, applied as their owner. The org mirror proposes people and team areas from the Slack workspace as review drafts, names only. REST `/surfaces/seeds/*` and MCP `context_surfaces_seed_*`.
- d0930d3: Server settings: Surfaces can be turned on under Settings → Features, and its settings are editable in a new Surfaces tab — the chat buffer key, judge model, default monthly spend cap (in dollars), organization name, and the hosted Slack app (switch, client ID, client secret, signing secret). Changes apply without a restart. The buffer key and the Slack secrets are write-only (the page shows only whether they are set) and encrypted at rest. Each still falls back to its environment variable when cleared.
- 51df61b: **Surfaces for Slack: approve in Slack, credited to you, plus private nests.**
  - **Approve, edit or reject in Slack.** Proposals arrive as cards in the thread they came from. Approve, Edit or Reject commits through the review queue as the person who clicked, never as the bot, with a one-time "Is that you?" check on first use. Reviewers get a "My pending" tab in the Slack App Home, plus per-reviewer daily limits, a queue and expiry.
  - **When the channel can't read the nest.** Cards show a fixed sentence and never nest text. Cards already posted are redacted if that changes.
  - **Leaving and returning.** Anyone can remove Nest from a conversation (`/nest leave`), except in general channels, and members can invite it back (`/nest invite`).
  - **Private DM nests.** DM capture is off by default and has a personal opt-out. DMs go to a sealed private nest: only the owner can open or review it, and server admins see only that it exists and can delete it.
  - **Owner alerts.** Owners are alerted on new sign-ins and when admins change sign-in or email settings. API.md documents the limits.
- f0ec2d6: **Surfaces for Slack: install and the judgement layer.** A server admin installs a customer-owned Slack app (manifest in `docs/surfaces/slack-app-manifest.json`), then binds channels to nests under the two-way privacy guard. Nest listens to events only and never bulk-reads history. A deterministic gate drops bot and system messages, emoji-only replies and anything too short. What survives sits in an encrypted, short-lived buffer (`SURFACES_BUFFER_KEY`) until the conversation goes quiet. A judge then reviews the whole window once and proposes only a decision, a durable fact, a correction, a commitment or a recurring ask. Everything else is a recorded no-op. A 🧠 reaction or "@nest remember this" always gets a proposal. Proposals are review-queue drafts, hidden from readers until a person approves them. Dedup, a 7-day hold after rejection and a per-nest monthly spend cap keep it quiet and bounded. `npm run eval:surfaces` runs the judgement eval.
- 1cec04d: Nest settings: a new **Systems** section lets an owner or admin manage named system keys from the app. You can create one (read or write, granted to this nest), copy its key (shown once), rotate or revoke it, and add or remove the nests you administer. In the collaborators list, a system shows a **System** badge and can't be made an admin.
- c7fe7cf: **Views can write rows back to tables, as governed drafts.** New `POST /nests/:nestId/nodes/:nodeId/rows` applies `append` / `update` / `delete`-by-`:key` row ops to a table node: typed against the header (unknown columns, non-numbers in `:number`, duplicate keys refused), all-or-nothing, minimal line edits, `base_version` → `409`. It writes through the same update path as a body edit, so it publishes on an ungoverned nest and drafts (optionally submitted for review with `submit_review: true`) on a governed one, with the caller's own permissions. A view's `html` block can opt in with a `write_to: ["<data block id>"]` layout field: its sandboxed frame (still `connect-src 'none'`) posts `{type:"nest-write", block, ops}` to the view page, which checks the sending frame, `write_to` and the caps, calls the endpoint with the viewer's session and posts `nest-write-result` back. The page carries this one hash-pinned script only when the approved layout and artifact were written by members with write access; other view pages, frames, `/p` and the public docs site are unchanged. The review screen shows a table draft's row changes. `CN_VIEW_WRITES=off` turns write-back off.

### Patch Changes

- 0a97722: Confirmation dialogs (such as deleting nests from the Nests toolbar) now wrap a long nest name inside the dialog instead of pushing the text, confirm input and buttons past its edge.
- fccbceb: Documents tab: tick several drafts and use **Submit for review** in the selection bar to send them all to review in one go. Documents that can't be submitted (not a draft, no permission) are listed with the reason, and the selection clears afterwards.
- 20f8f89: Public docs site fixes. In dark mode a nest's brand accent colour is now lifted toward white, so links (Related pages, Referenced by, body links, the current page in the sidebar) stay readable instead of dark navy on black; light mode is unchanged. The footer's "MCP" link, which opened the nest's MCP endpoint in the browser and showed an authentication error, is now a "Copy MCP URL" button that copies the endpoint for pasting into an agent.
- ad1a508: Documents tab: deleting a single document now confirms with a success toast, matching folder and bulk deletes.
- e0e8955: Document editor: the "Add a title and content before saving." banner (and any other save error) now clears as soon as you edit the title or body, instead of staying up after you've fixed it.
- 8ceb0c6: **Engine bumped to `@promptowl/contextnest-engine` 3.5.0**, whose view schema accepts `html.write_to`, so views can now opt in to row write-back.
- d29c726: Imported-folder nests no longer briefly list as empty while a write is in progress. Document discovery now skips hidden folders (`.versions`, `.git`, …) instead of crawling them, so the engine's write lock folder appearing and disappearing under `.versions/` can no longer fail the listing with `ENOENT … .versions\.lock`.
- 80fcbba: If you lose access to a nest while Hootie is still answering you, it stops: no more searches, no more model rounds, and no @mention comment is posted. Hootie re-checks your access before every step instead of only when the question starts.
- 0127a0f: A question asked about an open document is answered from that document: Hootie no longer runs an extra broadened search (and a second model call) just because the answer did not link anything.
- 96058c7: Hootie answers with an HTML artifact open. The open document is now always in Hootie's context — on its own budget, cut with a visible `[trimmed]` marker when it is too long instead of being dropped (which used to turn into "Node not found") — and an artifact's HTML is reduced to the text the page shows, so scripts and styles never reach the model. Every `[[link]]` in an answer renders: a link matches a retrieved document by title, id or slug, ignoring case, dash and quote style, on both the server and the panel, and a link that matches nothing shows as plain text without brackets.
- 2f5d4c9: Hootie looks harder before saying the nest doesn't know. When the documents it was given don't answer the question, it can search the nest again with other words, up to twice per question. The panel shows "Searching the nest for '…'" while a search runs. Searches run as you, so they only ever see what you can read, and each one is recorded in the activity log as Hootie's read. The answer can cite anything any search found. Models or gateways that don't take tools still get a broader second look when the first retrieval comes back thin: the question's keywords are relaxed to their stems, and the documents linked to the best hits are added.
- f8e8966: Hootie no longer tells you your review queue is empty when it could not read the queue: a failed lookup is reported as unavailable, not as "0 items you can review".
- b0949f6: Folder and zip import: a root `context.md` (any letter case) now becomes the nest's instructions. Before, it was skipped as an engine file on case-sensitive servers, leaving the Instructions page empty with no warning.
- d567df9: The MCP review queue counts every pending request you can read, not just the first page of 50, and says when it is showing only the first 50. Requests on documents you cannot read are still never listed or counted.
- 6f80dcd: Internal: the per-nest and server-level MCP endpoints build tool schemas from one shared `toolShape` helper instead of two copies of the same loop. Advertised tool schemas are unchanged.
- fd5dd4c: **Publish your server as a ChatGPT app.** OpenAI checks you own the domain by reading a token at `/.well-known/openai-apps-challenge`. Paste the token under Server settings → Features → Agent OAuth → OpenAI domain token, or set `OPENAI_APPS_CHALLENGE`. It serves right away with no restart.
- bb35fbd: More ways to connect. The `/setup` page's "Connect your agent" step now leads with two copyable choices: the Claude Code plugin (`/plugin marketplace add promptowl/contextnest`, `/plugin install contextnest`, `/contextnest:setup`) and, for a local vault, signing in to this server from a terminal with `ctx login <server>` (ctx 3.4+, which names the alias after the host). The nest Connect dialog's CLI tab and the "Connect all my nests" dialog show the same `ctx login` command (not on open-mode servers, nor over plain http off localhost, which ctx refuses), and "Connect all my nests" also lists the plugin. The README's "Connect an agent" section documents terminal sign-in. Every existing option is unchanged.
- 3896a78: Board: when the columns are grouped by the `stage:` tag group, each stage column header now shows its colour dot (backlog grey, in-progress blue, in-review purple, …), as it already did on the All tags board.
- 95c6ae5: Document editor: adding or removing a tag on a published document now saves right away when nothing else is unsaved and the edit would publish directly. The document no longer shows "Unsaved changes" just for a tag. Where a save would create a draft for review, or other edits are pending, the tag still waits for Save, as before.
- c3adf4b: View page: a dashboard (html block) now shows first and at full width, with the list and data blocks that feed it collapsed under "Data behind this view" at the bottom. `[[wiki-links]]` in the intro and in markdown blocks link to the document in the app for readers who can see it, and list items link to their node; a target the reader can't see shows as plain text.

## 2.4.0

### Minor Changes

- 4851fa2: **Saves return without waiting for the nest checkpoint or the index.** A create, edit, publish or delete now returns once the document and its version are on disk. The nest checkpoint and the index (`context.yaml`, `INDEX.md`) are updated right after, from a queue in the database. Writes that land together share one checkpoint, and anything left in the queue by a restart is finished at boot. Queries and selectors wait for queued writes, so they always see what was just saved. With more than one server instance, a per-nest lease in the database lets only one of them seal a nest at a time, and another takes over within a minute if it stops.

  The index and checkpoint are built from the document list the database already keeps, instead of reading every file in the nest. A move updates only the two folders it touches, and the server no longer rewrites the five agent config files (`CLAUDE.md`, `.cursorrules`, …) on every save. Requires engine 3.4.0.

### Patch Changes

- c1df90c: **Search ignores accents.** Searching `cafe` now finds `Café` (and `CAFÉ` finds `cafe`) across nest search, global search, MCP `context_search`, the Documents tab filter and the search palette. Results still show the original accented text.
- dbd2192: **Board columns reachable without scrolling to the page bottom.** The Board now ends at the bottom edge of the window, so its sideways scrollbar is always in view. With swimlanes on, the lanes scroll inside the board instead of stretching the page.
- 5d57e29: **Board column titles stay visible.** With swimlanes on, the column titles now stay pinned at the top of the board while you scroll down through the lanes, so you can always tell which column a card is in.
- 3eec2fa: **Quieter trial notice on content pages.** Inside a nest and in the document editor, the trial and renewal notice now shrinks to a single line (title, "Talk to us" link, dismiss); the full card stays on the dashboard. Dismissing it hides it for 30 days instead of a week. Urgent notices — the last few days before a change, or a lapsed license — still show in full everywhere and can't be dismissed.
- b0b7391: **Production Docker Compose bundle.** `deploy/compose/` runs ContextNest Community, PostgreSQL and Caddy (automatic HTTPS) on a single VM: copy `.env.example` to `.env`, set the host name and database password, then `docker compose up -d`. Includes healthchecks on `/readyz`, restart policies, named volumes, and upgrade and backup steps in its README. CI smoke-tests the bundle end to end over HTTPS.
- 1a942e2: **Descriptive browser tab titles.** The tab title now names the page you're on and, inside a nest, the nest — for example "Board – QA Nest – ContextNest", "My Document – QA Nest – ContextNest" or "Teammates – ContextNest" — so several open tabs are easy to tell apart. A branded public reader keeps its own site title.
- 86cccd1: **Opening a document no longer flashes "Untitled".** The header breadcrumb and title field show "Loading…" until the document's real title arrives.
- 548afb9: **Back works on the first click in a scrolled editor.** Pressing a button in the document's top bar (Back, the breadcrumb) no longer puts the editing controls away mid-click. Doing so shrank a scrolled page under the pointer, which could swallow the first click on Back before the "Unsaved changes" dialog appeared.
- 47c02f4: **Folders start collapsed.** The Overview index no longer opens the first few folders on arrival, and the Overview and reader sidebar no longer show a folder open just because its documents were loaded elsewhere. Every folder opens and closes with a click; the reader still opens the folders of the page you are reading.
- 6f861b3: **Pin from grid view.** With document pins turned on, each card in the Documents grid now carries the same pin button as list rows and the document header — "Pin for everyone" (stewards) and "Pin for me" — so you no longer have to switch to list view or open the document to pin it.
- 41844c3: **Grid view shows every document.** The Documents grid used to show only documents from folders already opened in list view, so a nest that keeps everything in folders (common after an import) looked empty. Grid view now lists the whole nest straight away, reading metadata only — the same read the Board uses. List view still loads folders as you open them.
- d7ffe87: **Imported nest cards show their date once.** The date sits only in the "Imported by" line, and nest cards drop the seconds from it.
- b54565d: **My Work bell is always in the header.** It used to hide while the sidebar was open; now it shows on every page, sidebar open or closed.
- e304ded: **The My Work bell previews your inbox.** Clicking it opens a dropdown of unread notifications, tasks assigned to you and a count of waiting reviews. Pick a row to open that item, or "Open My Work" for the full page.
- fd56665: **Empty Instructions tab explains itself.** When a nest's CONTEXT.md has no content (common after an import), the Instructions tab now says "No instructions yet" and explains what they're for. The owner and nest admins get an "Add instructions" button that opens the editor; everyone else is told who can add them.
- a638f03: **Structured JSON logs.** Set `LOG_FORMAT=json` to print every log line as one JSON object (`time`, `level`, `severity`, `message`) that Cloud Logging, Datadog or Loki can parse, with warnings and errors on stderr. The default stays plain text.
- 6a44549: **Split liveness and readiness probes.** New public `GET /livez` (the process answers) and `GET /readyz` (the database answers and nest storage is writable; `503` naming the failed check otherwise). The Helm chart now points its liveness and startup probes at `/livez` and its readiness probe at `/readyz`, so a database or storage outage takes the pod out of rotation instead of leaving it serving errors. `/health` is unchanged.
- 66157d7: **Back to where you were from My Work.** Opening My Work from the header bell remembers the page you were on, and My Work shows a Back button that returns to it.
- 4e76925: **My Work badge counts only what waits on you.** Reviews you submitted and requests you filed — the "Waiting on others" list — no longer add to the My Work count in the sidebar and header bell. `GET /me/work` now returns `waiting_on_me_total`, the reviews and requests waiting on the caller across every page.
- d8228b6: **My Work from any page.** A bell in the header opens My Work and shows how much is waiting on you whenever the sidebar is hidden (collapsed on a desktop, or on a phone); while the sidebar is open its My Work entry carries the same count. The count now includes unread notifications — comments, mentions and watched documents — alongside reviews, requests and assigned tasks.
- 537b29f: **My Work section headings match.** "Waiting on others" is no longer all caps; it uses the same sentence-case style as "Assigned to you" and "Notifications".
- bd2b519: **Nest import reads markdown frontmatter.** Importing `.md` files into an open nest (Import → Files or Whole vault, or drag-and-drop) now takes the document's title and tags from its YAML frontmatter and keeps the block out of the body, matching the dashboard's Import Folder. Files without frontmatter, or with YAML that doesn't parse, import exactly as before.
- 1e7ae08: **Renaming a nest updates it everywhere at once.** The header breadcrumb, Connect and Settings dialogs and the Board heading show the new name straight away, without a page reload.
- 86135e5: **Documents filters reset when you switch nests.** Opening another nest from the sidebar no longer carries over the previous nest's folder, tag, status or search filters, so the new nest shows its full document list instead of an empty one.
- 9334fb4: **Nest folder tree opens instantly on repeat visits.** The Overview and Documents tabs now paint the folder tree and nest counts from the last load and refresh them in the background, instead of waiting on the network once the cache turned stale. The tree also no longer waits for the review and deletion queues to load before it appears.
- 05f4d9c: **Archive or delete several nests at once.** Nest cards you can delete now have a checkbox. Selecting any opens a bar with select-all, Archive and Delete; bulk delete asks you to type the count to confirm. Nests that fail stay selected so you can retry.
- 632de4b: **Re-upload an Office file as a new version of its document.** `POST /nests/:id/nodes/office` with `nodeId` (MCP `context_upload` with `node_id`) turns an updated .pptx, .docx or .xlsx into the next version of the document it created, instead of a second document: new text and new original, through the normal edit and review path (a draft in a governed nest). Earlier originals stay downloadable from their versions, a public reader only ever gets the approved version's file, and the response warns when hand edits to the document were replaced.
- 1268f20: **Overdue dates no longer rely on colour alone.** An overdue due date on Board cards and My Work shows a warning icon in place of the calendar, and screen readers announce it as overdue.
- 55669d3: **Overview no longer lists every top-level document.** Like each folder, the nest's top-level documents show the first five, then "View all N", which opens the full Documents list.
- 53b49d3: **Nest name shown once on Overview.** The Overview page no longer repeats the nest's name as a large heading under the breadcrumb and page header; the description and governance facts now lead the page.
- f210ae7: **Prometheus metrics.** Set `METRICS_ENABLED=true` to serve `GET /metrics`: request latency by route, MCP tool calls by tool and status (vault-busy shows as `503`), Postgres pool connections and Node process metrics. `METRICS_TOKEN` puts the endpoint behind a bearer token. The Helm chart gains `metrics.enabled` and a `metrics.serviceMonitor` toggle for prometheus-operator, and a starter Grafana dashboard ships in `deploy/grafana/`. Off by default; a server without it never loads the metrics library.
- a85e5c4: **Server settings asks before discarding.** Discard now opens a confirmation; Cancel keeps your unsaved edits.
- 1eaab6b: **Teammates says "Superadmin" throughout.** On Teammates → All Users, a server admin's badge now reads "Superadmin", matching the "Superadmins" filter, the "Grant superadmin" / "Revoke superadmin" buttons and their dialogs — and no longer reading like the nest-level Admin role.
- fa493de: **Server admins are told when an update is out.** The server checks npm for a newer release at startup and every 12 hours. When one exists, admins see "vX available" next to the version in the footer; it opens the exact command for this install (npm or container) with a copy button, and can be dismissed until the next release. Other users see nothing. `UPDATE_CHECK=false` turns the check off. How it works has a new Updating section.
- 5e9ece2: **Write timing in the server log.** Each document create, update, delete, move and approve logs one `[write] io <op>:` line with its total time and the steps it waited on: storage calls (with counts), the engine operation (vault lock and checkpoint included), the index sync and notifications. Slow saves on a network-mounted vault now show which step dominates.
- 1790e8a: **Faster saves; moves are safe alongside other writes.** Creating or editing a document no longer reads it back from storage right after saving it (about half a second on a network-mounted vault); the server uses the copy the write just cached. Moving a document now takes the same vault lock as every other write, so a publish running at the same moment can no longer record a checkpoint in the middle of the move.
- 66c1e27: **Upload Excel workbooks as governed documents.** An `.xlsx` now imports like a `.pptx` or `.docx` — from the nest's Import and drag-and-drop, `POST /nests/:id/nodes/office`, and MCP `context_upload`. Each worksheet becomes a `## Sheet: <name>` section holding a markdown table (header row first; formulas show their calculated value; date-formatted cells read as dates), capped at 500 rows and 50 columns per sheet with a note naming what was cut. The original stays downloadable, and the same zip-bomb and XML guards apply. Legacy `.xls`, charts and pivot tables are not imported.

## 2.3.0

### Minor Changes

- b3f0b8a: Always-include documents. Tag a document `always-include`, or switch on **Always include** in its editor (owner or admin), and its approved text goes to every agent and model that works in the nest, along with the nest's CONTEXT.md. It is sent in the MCP connect message (`initialize.instructions`) on both the per-nest and server-wide endpoints. It is also added to `context_init`, Hootie's system prompt, metacognition agents and workflow run bundles. Drafts are never sent. Each caller gets only the documents they can read, and the text is capped at 24,000 characters; documents past the cap are listed by title and id. Always-include documents are prime, so in a governed nest the rules can't change without a steward's approval. The tag set is the new nest setting `always_include_tags` (migration 073), and the instructions page shows how many documents are always included. Outside clients receive these rules but may not obey them.
- 2e7669b: Kubernetes and container support for self-hosting. Each release now publishes a multi-arch (amd64/arm64) image to `ghcr.io/promptowl/contextnest-community:<version>` and `:latest`. The image runs as the non-root user uid/gid 1000, which owns `/data`. A bind mount, or a volume written by an earlier image (which ran as root), needs `chown -R 1000:1000` once. On every install, Docker or not, the server now refuses to start when it can't write `DATA_ROOT`, `NEST_STORAGE_ROOT` or the SQLite file and its directory, and logs each path and the `chown` to run, instead of failing later with `SQLITE_READONLY`. An unwritable nest directory only logs a warning. The release workflow gains a manual run that rebuilds the image for an existing release tag. A new Helm chart in `deploy/helm/contextnest-community` covers a PVC (or `existingClaim`), a Secret (or `existingSecret`), a ConfigMap, an optional Ingress and ServiceAccount, `/health` probes, a non-root read-only pod, and external Postgres. It defaults to one pod with the `Recreate` strategy, and refuses `replicaCount > 1` unless Postgres and ReadWriteMany storage are configured, because nests are files and SQLite can't be shared. The chart has its own README with a values table.
- 47e04fc: Metacognition: the setup form now asks plain questions — what should it look at, what may it change, how much can it do each run — with a live one-sentence summary, a folder picker, and Light / Standard / Thorough effort presets (exact limits, model, feeds and MCP servers under Advanced). A new setup is prefilled from the agent document's approved instructions, with a "from the agent document" hint and reason next to each prefilled field; "Re-suggest from document" fills it again on request. New read-only route `GET /nests/:id/metacognition/:node/suggest` (owner/admin) returns that suggestion and never saves. (CU-wdqcq05rkp) Workflows → Agents is now shown to nest owners and admins only. That is a UI change: the API's tiers for listing, stats and run are unchanged in this release.
- 4bf8af1: Metacognition agents over MCP, and metacognition is now owner/admin only.

  - **MCP tools.** `context_metacognition_list`, `context_metacognition_suggest`, `context_metacognition_configure`, `context_metacognition_run` and `context_metacognition_remove` on `/nests/:id/mcp` and the server-level `/mcp` (with `nest`), so a harness like Claude can set an agent up from a conversation. `context_metacognition_configure` takes the REST PUT body plus `dry_run`; `context_metacognition_suggest` returns the same starting config as `GET …/suggest`, and `notify` passes through configure; a dry run validates and returns the normalized config and a plain-language summary ("Archivist will read gtm and ops, may suggest edits in gtm, up to 5 per run, … It never publishes; every change goes to a reviewer.") without saving. The tools call the same code as the REST routes, so gates, `parseConfig` messages, `409`s and start limits match. Advertised only while `FEATURE_WORKFLOW_PLANE` and `FEATURE_METACOGNITION` are on, and only to a person who owns or administers the nest; system, headless and read-only keys never see them.
  - **Owner/admin only (breaking for writers).** Listing, viewing, stats and running a metacognition agent now need the nest owner or an admin, as configuring already did. That covers `GET /metacognition`, `GET /metacognition/:node`, `/stats`, `POST /metacognition/:node/run`, `POST /run/:node` on a metacognition agent, `workflow_runs_list { agent_stats: true }`, and creating a schedule or hook for one, or changing its schedule. A writer now gets `403`.

    **Upgrade note.** Schedules and inbound hooks that a writer created for a metacognition agent before this release keep firing: they start runs under their own authority, and only creating them or changing a schedule is gated now. An owner or admin who wants them gone can delete them under Workflows → Activity (schedules) or the hooks API.

  - **`context_metacognition_list` shows approval state.** Each agent and agent document carries `instructions_approved`. A document with no approved version would be skipped at run time, so a harness can warn before setting one up.

- 6d2c84d: Metacognition agents can notify people. An owner chooses, under "Who can it notify?", the nest owner, the reviewers and/or named members, how to reach them (email, the nest's own Slack/Teams connectors via the new `agent_notify` event) and a per-run cap (default 3, max 10). The agent picks only from those people, never an address of its own; each one is re-checked as a current member when it sends, the text is defanged with links limited to this nest's documents, every send is a run step and a message-log row, and the run's cost line shows how many notifications it sent. Off by default.
- 793796f: Server admins can stop nest owners making nests public or organization-wide. Two new settings, **Who can make nests public** and **Who can make nests organization-wide** (Server settings → Features → Nest visibility, `/admin/settings` fields `nest_public_visibility` / `nest_org_visibility`, env `NEST_PUBLIC_VISIBILITY` / `NEST_ORG_VISIBILITY`), are each `owners` (the default, today's behaviour) or `admins`. With `admins`, only a server admin can widen a nest to that tier: anyone else gets a `403` (`code: "visibility_restricted"`) naming the setting, and the visibility pickers show the tier disabled with the reason. Making a nest narrower is always allowed, and nests that are already public or organization-wide stay as they are. Nest visibility is now also settable over MCP with `context_set_visibility` (nest owners/admins), which follows the same rules as `PATCH /nests/:id/visibility`. `GET /health` reports both settings.
- 611ffcc: Upload PowerPoint and Word files as governed documents. New `POST /nests/:id/nodes/office` (multipart `file`, `.pptx` or `.docx`) extracts the text into a markdown document — a `## Slide N: <title>` section per slide with its text, tables and speaker notes, or a docx's headings, paragraphs, lists and tables — governed exactly like a create (a draft in a governed nest). The original is kept and linked from the body; new `GET /nests/:id/originals/:file` serves it as an attachment to anyone who can read the document. Zip bombs, DTDs/XML entities and malformed packages are refused with `400` and nothing written; new `OFFICE_MAX_MB` (default 25) caps the upload. The nest's import picker and drag-and-drop accept `.pptx`/`.docx`. Node responses carry `original` on these documents.
- eb30116: Org nests: anyone in the organization can suggest documents and edits as drafts for review without being added (CU-wdqcq05rz6). New nest settings `org_contributions` ("off" | "drafts") and `org_domains` (required on a shared deployment, matched exactly, and only for an IdP-verified email). Contributors keep `read` permission: only `POST /nodes` and `PATCH /nodes/:id` admit them, always as a draft sent to review, and MCP `context_create` / `context_update` / `context_submit_review` behave the same. New `GET /nests/:id/contributions/mine`. The review queue labels their requests "org contributor (not a collaborator)", and it now shows a visibility-only reader only their own requests. Submit-review lets such a reader submit only their own draft. Migration 074 adds `nests.org_contributions`, `nests.org_domains` and `users.email_verified_at`, which OIDC, IdP token exchange and PromptOwl sign-ins now set.
- fdc8cca: Table nodes can link rows into the graph. Mark a column `:ref` in the header (`id:key,account:ref,amount:number`) and fill it with `[[Title]]`, `[[path|label]]` or a node id. Each filled cell becomes an edge named after the column, from the table to that document, credited to the row: the graph shows it, the target's backlinks read "Pipeline · account · r1", and `where account = [[AGA]]` finds every row pointing at AGA however the cell spells it. A ref to a document that doesn't exist still saves; the save response lists it as unresolved. A document you can't read never shows up through a ref.
- 0472ece: Upload files without multipart. New MCP tool `context_upload` (`filename` + `content_base64`, or `url`) routes a file by type: images and video to the asset store (returning ready-to-paste `markdown`), a PDF to a governed pdf document, a `.pptx`/`.docx` to a governed Office document. `POST /nests/:id/assets`, `/nodes/pdf` and `/nodes/office` also accept the same JSON body. One service now backs all of them, so the type allowlist and caps match everywhere; `url` uploads are fetched with the server's SSRF-safe fetch (https only, private/loopback/metadata addresses refused at connect time, no redirects, size-capped while streaming). On a nest that holds agent writes, a document upload from an API key or over MCP is refused (`403` / `UNAUTHORIZED_ACTION`) because a held push can't carry a file; assets are unaffected. API.md gains an "Uploading files" section and the video cap is corrected to 30 MB (`VIDEO_MAX_MB`), what the server has enforced all along.
- 2623b77: **View nodes are served.** A `type: view` node (§1.12) now opens as a server-rendered page at `GET /nests/:nestId/nodes/:nodeId/view/hosted` (and in the document viewer): `md`, `list`, `data`, `callout` and `html` blocks resolve for the viewer, other kinds show a placeholder. Each `html` block is a sandboxed frame (`…/view/blocks/:blockId/hosted`, no `allow-popups`, `connect-src`/`default-src 'none'`) whose artifact receives the blocks named in its `data_from` as a `<script type="application/json" id="nest-data">` element — only when the view and artifact versions are approved, bounded by the viewer's access and every version author's (on every nest), with caps and errors as data. The sandbox narrows what a frame can do but does not make leaks impossible; the trust rule is the control. `CN_VIEW_DATA=off` withholds all view data. Views are authored with a validated `view` field on REST create/PATCH and MCP `context_create`/`context_update`. `/p` and the public docs site show a published view's intro (with placeholders / a members-only note) and never carry data. Frame serves are recorded in the activity log with every node they disclosed. Plain artifacts, `/hosted`, `?format=raw` and `/p` for other nodes are unchanged.

### Patch Changes

- b5e51a2: The Activity panel's filter row now fits inside the panel. The "Person (email)" field had overflowed the row, cutting off its border and placeholder and pushing the Agent field out of view. It now takes the space left between the type filter and the Agent field.
- eb71a3e: Assign a task from the task view. Opening a task now shows an Assignee row with the same picker the board card uses: pick a nest member to assign them, or Unassign. It saves on pick, works in view mode, and shows "Unassigned" when nobody has the task.
- 721dc66: Author avatars in the Documents list now show initials and a "Created by" tooltip from the author's display name instead of their email.
- 33701e8: Board cards: a set priority shows as a coloured badge with its label, and the "last touched" time lines up under the title. The hover-only buttons for setting an empty priority or due date now sit on the right with the assignee, instead of leaving an invisible gap on the left.
- 4eff605: Moving and adding tasks on the Board feels instant. A dragged card lands in its new column straight away instead of waiting for the server, and goes back with an error if the move is refused. After a move or a new task the board refreshes in the background, without replacing the whole board with "Loading board…".
- d4199a6: Browser Back and Forward now move between pages inside the app. Going from the dashboard into a nest, to its board, and into a document each adds a history entry, so Back returns to the page you came from instead of leaving the app. Switching tabs or filters on the same page still doesn't add entries, and the unsaved-changes prompt on Back keeps working.
- 1993fb3: Comments now show the author's display name instead of their email, in the document comments panel and in the Review Queue's comment activity. The email is still available on hover.
- 508240e: Comments support formatting. Comments are now markdown, like documents: bold, headings, bulleted and numbered lists, links and code render in the comment thread and the document stream. The comment box has a small toolbar (Bold, Heading, Bulleted list, Numbered list), and pasting formatted content from a document or web page keeps its formatting as markdown. Plain-text comments, line breaks and @mentions look as before.
- 60253f8: Connected apps stay signed in. An MCP client that signed in without asking for `offline_access` (a local app on a `localhost` redirect, typically) got a one-hour token and nothing to renew it with, then silently dropped off **Connected apps**. Every sign-in now includes `offline_access`, so every client gets a refresh token; the consent screen lists it, and a client that never refreshes just ignores it. An app whose sign-in does run out is now listed as **Expired**, with a hint to reconnect from the app and a **Remove** button, instead of vanishing. Expired grants are kept 30 days for this, and an expired row is hidden once the same app has reconnected. Apps connected before this release have to reconnect once.
- 2a819aa: Copy buttons work on Mac Safari (and iOS) as well as Windows. Every copy button in the app is now one shared `CopyButton` component, so they all copy the same way and show the same "Copied" check. When the browser's clipboard API is missing or refuses, the fallback copy now runs inside the open dialog, so the dialog's focus trap no longer empties it, and it selects text the way iOS needs. On published sites, "Copy page" starts the clipboard write on the click itself, which Safari requires, instead of after the page's markdown has downloaded. Five buttons that called the clipboard directly (publish links, push nest id, DNS records, structure YAML, the `ctx setup` command) now get the fallback and an error toast too.
- 461b632: Adding a task on the Board opens a dialog. "+ Add task" (and a card's "Add a sub-item") now opens a New task dialog with Title, Description, Assignee, Priority and Due date, instead of the inline title box. The column, swimlane, board filter tags and parent still apply; an assignee or priority column prefills the matching field, and a value picked in the dialog wins.
- c2d8687: The Documents tab can now select documents in bulk: a "Select all" checkbox above the list, and a checkbox on each expanded folder that selects the documents in it.
- c3ed236: **Engine bumped to `@promptowl/contextnest-engine` 3.3.0** to pick up the latest engine changes.
- 8044712: Folders collapse again while the Documents list is filtered. With a search or any other filter active, every matching folder still opens by default, but clicking a folder header now collapses or reopens it. Changing the filter opens everything again.
- 87ca4ad: Long folder paths in the Structure page's Folder rules list now wrap at `/` separators instead of mid-word, and each rule shows a folder icon like the rest of the app.
- 63a51ec: Sub-items created on the Board are now linked to their parent in the Graph view, so they no longer show up as orphan nodes.
- d74944d: The visibility button in the nest header now offers all three tiers — Private, Organization and Public — instead of flipping between Private and Public only. It is the same control as the Collaborators tab and the document top bar: each tier keeps its acknowledgement, an Organization nest moves straight to Private or Public without the detour to the Collaborators tab, a tier a server admin has restricted is shown disabled with the reason, and a failed save goes back to the value the server holds.
- 39a7988: Hootie's error messages and empty states now send admins to Server settings → Hootie, where its model, API keys and branding live. They used to point to a "Settings → General" tab that doesn't exist. The startup banner and the docs say the same.
- cbdaa78: The Documents tab now shows when a document is still published while a newer version waits. A document with v2 published and v3 in review or sent back shows "Published (v2)" beside its Pending Review or Rejected badge, instead of only the red or amber one. The AI Ready card now counts every document with a published version that agents are served, so it no longer reads 0 while documents are live. List rows carry the live version as `approvedVersion`, and the census reports the count as `aiReady`.
- 39df7e8: Moving a document no longer fails with a duplicate-key error when the destination id still has version history from a document that was removed outside the app. Move now clears those leftover rows first, the same way create already did, so folder reorganization works on older vault content and the moved document never picks up a stranger's history, comments or watchers.
- 1c84844: Opening a document's API link in a browser (`/nests/<id>/nodes/<id>`) now lands on the document page instead of raw JSON or "Node not found", including links that leave out the `nodes/` prefix of the id.
- 9ce1f77: Every node type now shows the same icon everywhere: the nest sidebar, the Documents list, the reader nav and the board. The sidebar and reader nav used to draw a plain document icon for every type, and the board used its own icons, so a table looked different in each place. Tasks and views get their own icons too.
- 89f040c: My Work notifications now name people by their display name instead of their email: "Taimur mentioned you in a comment on …" rather than "taimur@… mentioned you …". This covers mentions in documents and comments, thread replies and task assignments. Someone with no display name still shows as their email. Notifications created before this update keep their original text.
- b7bcc99: A task created from the Board opens straight away. After Create task in the New task dialog, the new task's page opens so it can be reviewed or edited, instead of the board reloading and leaving it to be found. The board refreshes in the background.
- 00730c1: Publishing a draft task returns to the Board. A document opened from the Board (or another nest view such as Graph) now remembers it: publishing a draft goes back there after the success message, and Back returns there too instead of the Documents tab. Other saves of an existing document still stay on the page.
- b9b3f23: The Review tab's second section is now titled "From others — awaiting your review" instead of "Activity", to match "Submitted by you — awaiting review" above it. Its description says it holds changes other people submitted for your approval, plus new comments.
- d1a3155: The "Your Community Server" panel on the Nests page now explains its connection options. Hootie is introduced as PromptOwl's AI assistant, with the exact settings path it uses (Settings → ContextNest Vault → Remote Server), and Claude Desktop points to the Connect button in an open nest's sidebar. The hints now wrap instead of being cut off on narrow screens.
- 1956f32: The tag field suggests the nest's existing tags. Typing in Tags on a task or document lists matching tags already used in the nest (minus the ones it already has); picking one adds it straight away. Typing a new tag works as before.
- 073b3ac: The drift scan now flags any file written straight into the vault that sits on a view's own address (`X/view` or under `X/view/blocks/`). Such a node can't be reached at those URLs because the view serves there; the scan logs it once and lists it as `viewCollisions` in the `POST /external-edits/scan` response. Also adds tests that a folder import keeps a view's layout and that a view node opens as its rendered page.
- b0a7c52: Importing a .zip made by compressing a folder now keeps the folder's CONTEXT.md as the nest's instructions. Such a zip wraps every file in the folder's name, and the import kept that wrapper, so CONTEXT.md landed in a subfolder and the Instructions page stayed empty. The wrapper is now dropped, the same way picking the folder directly already did, and documents land where they sat in the folder. Exported ContextNest bundles, which keep `nodes/` at the top, are imported unchanged.

## 2.2.1

### Patch Changes

- a82aec2: Device login: `POST /auth/device/poll` now accepts `code` and `client_secret` in a JSON body, so the secret no longer has to appear in a URL where server and proxy logs can record it. The web app's PromptOwl sign-in now polls this way. `GET /auth/device/poll` with query parameters still works for older CLIs but is deprecated.
- b0c4090: Public docs site rendering fixes (CU-wdqcq05raw). Bare filenames such as `CONTEXT.md` are no longer turned into `http://CONTEXT.md` links, and only URLs with a scheme are autolinked. Aliased wikilinks (`[[page|label]]`) now work inside table cells. HTML comments are removed from the HTML pages, the Markdown twins and `llms-full.txt`, but kept inside code. Tag hub pages get a readable title that keeps acronyms upper-case (`mcp` → "MCP") and a description that names the topic and counts its pages. A node's frontmatter `description` can now be set or cleared through REST `PATCH /nodes/:id` and MCP `context_update`. The anonymous `/nest/<id>` → `/d/<key>/` redirect now answers every anonymous GET and HEAD with a 301, including requests with no Accept header or `*/*` (plain curl, link checkers, AI fetchers), which used to get a 404. Signed-in users, `Authorization` callers, `?app=1`, and non-crawler clients whose Accept names JSON but not `text/html` still reach the app. Any other anonymous client, including one sending `*/*` or no Accept, is redirected.
- 467fc72: Public docs site: the reader-mode home node now resolves on the static site (`/d/<key>/`) exactly as it does in the reader — by full node id or bare slug (`welcome` finds `nodes/docs/welcome`), case-insensitively. Before, the site matched the exact id only, so a slug or different-case `home_node` was ignored and the site could open on a different page than the reader. When several pages share the slug, both now pick the lowest node id.
- 4548bdb: Document titles: the server now accepts titles up to 200 characters, the same limit as a local vault, so pushing a document with a 121–200 character title no longer fails. The API reference now documents `PATCH /nests/:nestId` for renaming a nest and changing or clearing its description.

## 2.2.0

### Minor Changes

- 0fdd672: Tag boards: the add-column box is now a real autocomplete — the nest's tags with card counts, minus the ones already on the board — and a column can be a pattern like `status*`, which adds one column per matching tag and picks up new matching tags by itself. The board list over REST/MCP sections pattern boards the same way.
- ef4fe34: Experimental document pins, behind their own superadmin switch (`EXPERIMENTAL_DOC_PINS`, Settings → Features → "Document pins (experimental)", off by default). Stewards pin documents to the front of a nest for everyone, in an order they choose; anyone who can read a document can pin it for themselves. Pins show as a strip above the nest's document list, with a pin control on each document's header and on its row in the document list. New `/nests/:id/pins` endpoints; `/health` reports `experimental.doc_pins`. May change or disappear.
- 3494501: Experimental: a cross-nest document stream. With `EXPERIMENTAL_DOC_STREAM` on (or a superadmin's new "Document stream (experimental)" switch under Settings → Features), a Stream page and a Stream tab on each nest show every document version across the nests a person can read, newest first, filterable by nest, topic, type and author, with the document's open comment threads and a composer inline. New endpoint `GET /me/stream`; `/health` reports the switch as `experimental.doc_stream`. Off by default; may change or disappear.
- 9dc0159: Instructions: a new nest tab shows the nest's CONTEXT.md, the operating instructions every agent reads first through `context_init`. Owners and nest admins can edit it, and each change is recorded with who made it, when and why, whether it came from this page, `ctx push` or an agent over MCP. History shows what each revision changed, and any revision can be restored. A save made against an out-of-date copy is refused rather than overwriting someone else's change. MCP parity: `context_instructions_history` (read) and `context_instructions_update` (owner/admin, held for confirmation on nests that hold agent writes).
- 59bdaf3: Public docs sites: a nest that is public with Reader Mode on is now also published as a static, search-engine- and AI-ready docs site — complete HTML per page (no JavaScript needed), clean URLs, titles, descriptions, canonicals, structured data, a sitemap with real lastmod, robots.txt that welcomes AI search crawlers, llms.txt, Markdown copies of every page, IndexNow pings, and "Copy page / Open in ChatGPT / Claude" actions. Pages link to each other semantically: backlinks, related pages ranked by shared topics and links, topic hub pages for tags, and a glossary whose terms are linked where they're mentioned. Owners configure it from **Reader mode → Public site**: a custom domain (verified by DNS), custom page URLs with automatic redirects from old ones (and 410 for deleted pages), manual redirects, SEO and AI-crawler settings. Anonymous visitors to the nest's app URL are redirected to the page. Built from approved content only. Before this, every public docs URL returned the same empty app page to crawlers.
- 873c5b0: Review queue: clicking a change now opens it in a pane beside the queue instead of a read-only popup. You can switch between Preview, Changes (a diff against the published version) and the published version. The author's note shows in full. Approve & publish takes one click, and Request changes takes its reason inline. Edit draft opens the edit-and-approve flow for reviewers who can edit. Each review has its own link (`?review=`), and after a decision the next change opens.

### Patch Changes

- 4e2da9e: Role changes that raise what someone is billed now ask first. Making a viewer an editor, or an editor an owner, admin or reviewer, shows a confirmation naming the person and their old and new role, and saves only after you confirm. This covers nest sharing, stewards, document and folder shares, teams, access request approvals and superadmins. Apps and scripts confirm with the `X-Confirm-Billing: true` header; MCP agents get a `BILLING_CONFIRMATION_REQUIRED` error and confirm by calling the tool again with `confirm_billing: true`. Creating your own nest still only checks the plan limit.
- b872287: Board: the filter box now filters by title as you type, in both Board and List layouts. Typing part of a title used to do nothing because the box only took tags. Pressing Enter still adds the text as a tag filter, and text starting with `#` is treated as a tag.
- ddb2ab4: Connect: the nest keys listed in the Connect dialog now show Read-only / Read-write as a badge with an icon, the same as on the API keys page, instead of plain text.
- 0356be4: Connect dialog, Claude tab: the Claude Code plugin is listed first as the easiest way in — install it, then `/contextnest:setup` walks the user through connecting. README "Connect an agent" lists it too.
- faaf9a4: Dashboard: opens on All nests and remembers whichever scope you last picked. Every card says whose it is: your own nests show "Yours", shared nests show "Shared by …", and nests you can read only because they are org or public show a dashed border with "Org-visible" or "Public". Clear filters goes back to All. The same marks carry into the nest: in the sidebar, nests shared with you get a people icon and org/public ones you weren't invited to are dimmed (hover names the owner and your role), and the nest page shows a banner with who shared it and your role.
- 272c2ba: Board: a board made with "+ New board" is discarded if you press Escape or click away without naming it. It used to stay behind as "Untitled board" and had to be deleted from its menu. Duplicated boards keep their "… copy" name as before.
- 3c41116: Board due dates: typing a year into the due-date picker no longer saves a half-typed year such as 0020 after the first two digits. The server now refuses due dates before 1900 or days that don't exist, and an existing bad date displays as its real year instead of 1920.
- 90927ba: Hootie now defaults to an efficient model (`claude-sonnet-5`) when no model is picked, instead of whatever default the PromptOwl gateway sends, so PromptOwl credits go further. A model picked in Settings → Hootie, and your own keys or model gateway, work as before. This also fixes picking `claude-sonnet-5` explicitly, which used to fall back to the gateway's default.
- 1bd0d9d: My Work: tasks assigned to you now count as waiting on you. The My Work badge includes your open assigned tasks, not only reviews and requests. "You're all caught up" no longer shows while a task is waiting for you. A task whose assignee email was stored with different capitals (for example from a file sync or import) now shows up for that person too.
- ea7032b: Public docs site fixes:

  - Verifying a custom domain or public URL no longer hangs on a slow DNS server. The lookup gives up after about 5 seconds and says it timed out, and the daily re-check does the same without un-verifying the domain.
  - Large docs sites use much less server memory. Each page now carries one copy of the page list instead of two (it still shows as a sidebar on desktop and a "Contents" dropdown on phones), and the server keeps at most about 256 MB of built sites in memory, dropping the least recently used first.
  - Two nests with the same name turning on their public site at the same moment no longer fail with a server error; the second one gets its own id as its URL. A nest can no longer take another nest's id as its URL by being named after it.
  - API.md now states that glossary definitions on the public docs site are not approval-gated: an editor's definition is public as soon as it is saved, as it already is in the public reader.
  - The Markdown copy of each page (`.md` and `llms-full.txt`) no longer shows the path of a linked draft or missing document. Links are handled as on the HTML page: a link to a published page points at its URL, and any other link keeps only its label. Code samples are left as written.
  - A custom docs domain sent with a trailing dot (`docs.example.com.`) is served, not answered with "not found". A `.md` request that follows a redirect now gets a valid URL when the target has a `#section` or query. The server warns at startup when `DOCS_SITES` is set without `PUBLIC_BASE_URL`, because it can't then tell whether an entry is the server's own host.

- db01535: HTML documents sent with `ctx push` now render as pages. A pushed body starts with the blank line under its frontmatter, and the viewer's HTML check didn't allow for leading whitespace, so those pages showed a blank gap followed by broken text. The viewer now allows leading whitespace, and the server drops leading blank lines from pushed bodies (the indentation on the first real line is kept).
- 89544b4: Task relations: the document picker for "Related to" and "Duplicate of" no longer shows the blocking hint ("Done blockers don't count…"). Each gets its own line; Blocks / Blocked by keep the blocking hint.
- 8b82ab2: Nest settings: an invalid Review SLA now shows its error right under the field. It used to appear in the banner at the top of the scrolled modal, off-screen, so Save looked like it did nothing.

## 2.1.0

### Minor Changes

- c7fcaad: Documents can be selected in the Documents list and moved, tagged or deleted together. Adds `POST /nests/:nestId/nodes/bulk-move` and `/bulk-delete`, and an `ids` list on MCP `context_move` and `context_delete` (tags: `context_bulk_update`). Each document is its own governed write, so ones under review or that the caller can't change are skipped and reported per document while the rest go through.
- 6c44fa3: Folders can now be renamed and moved. Owners and admins get a rename/move action on each folder in the Documents tree, `POST /nests/:nestId/folders/move`, and `context_move` with `from_folder` over MCP. Everything under the folder (sub-folders, empty ones too) follows: ids change, version history, review state and links are kept, and the nest's structure rules are enforced.
- v2.1.0 — bulk document actions, folder rename/move, table grid editing, read-only and system API keys, faster large imports, and a 24h offline licence limit.

### Patch Changes

- bd435e0: **Engine bumped to `@promptowl/contextnest-engine` 3.2.0** to pick up the latest engine changes.
- 5a2bf17: **Import concurrency is editable from Server settings.** Settings → Basic → Import concurrency sets `IMPORT_IO_CONCURRENCY` (1–256, default 32) without a redeploy: the value is stored with the other server settings and applies to the next import. Raise it on network storage (Cloud Storage) to speed up large folder imports.
- 7e288b4: **Importing an exported nest no longer reports a false failure.** A nest export includes the source vault's `.context/config.yaml`, which the engine never imports (it holds that vault's own settings), so every import of one ended with "Imported, but 1 file could not be read or was too large: .context/config.yaml". Import now drops `.context/` before staging, the same way it drops `_suggestions/`, so a clean import reads as clean.
- 291fe52: **Folder imports say what happened.** `POST /nests/import` responses now carry `problems` (each refused file, document kept as a draft, or document not imported, as a readable `path: reason` line) and `warnings` (repairs made on the way in, such as a whole-number version or a derived title), alongside the unchanged `documents` and `rejected`. One document whose records fail no longer fails the whole import: the rest are imported and that one is named. A step that fails outright reports "Import stopped while uploading files: …" or "… while publishing documents: …" instead of "Something went wrong"; a vault-lock timeout stays a retryable `503` and an engine validation refusal stays a `400`.
- 4e4b54c: **New `IMPORT_IO_CONCURRENCY` setting for large imports.** It sets how many file operations one folder import keeps in flight (publishing runs half as many documents at once). Unset keeps the engine default of 32. On a network-backed `DATA_ROOT` such as Cloud Storage via gcsfuse, where every file operation is a round trip, raising it (for example to `64`) shortens large imports; each in-flight file is held in memory, so peak memory grows with it.
- e8df9ca: **Folder imports log where their time goes.** Each import call (every uploaded chunk, and the final registration) now logs one `[import] io` line listing how many times each storage operation and database index hook ran and how long they took, slowest first. On a network-backed `DATA_ROOT` this shows which operation dominates a slow import. Logging only; import behavior is unchanged.
- c711891: MCP OAuth: the `/mcp` sign-in challenge now asks for `nests:read nests:write offline_access`. Clients request the scopes it names, so a connected agent could previously only read (writes were refused for scope with no way to step up) and was signed out when its one-hour token expired. One consent now covers reading, writing and a refresh token. Existing read-only grants get write by reconnecting once.
- 8088ecc: `context_update` now accepts an optional `type` over MCP (per-nest and server-level `/mcp`), so a node can be re-typed in place without delete + recreate. It uses the same gate as REST `PATCH` and the UI's "Turn into": unknown types are refused with a readable error, and version history and review state are kept.
- ab67ce2: A server that can't reach PromptOwl now keeps its last good license for 24 hours, not indefinitely. Once 24 hours pass since the last successful license check, the server goes read-only: reading keeps working, nobody is signed out, and writing comes back on the next successful check. The clock is the saved check time, so a restart doesn't reset it. Server admins and the license owner see why in a banner, in Settings → License (`offline_since` on `GET /admin/license`), in the 503 a refused write returns, and on the status page; everyone else sees the usual neutral read-only line.
- 9f2ade2: Tighten scoped read keys and the PromptOwl ticket exchange.

  - **Read keys can't chat.** `POST /nests/:id/chat` can post a mention comment and spends model credits, so read-only keys now get 403 there. They still read, query, search and export.
  - **`/auth/keys/exchange` is read-only and PromptOwl-only.** It accepts only `OFFICIAL_COMMUNITY_SSO_SECRET` tickets (not `MCP_SIGNING_SECRET`) and refuses `capability: "write"` (400).
  - **Exchange is throttled.** Per-IP rate limit (429), and concurrent exchanges for the same user and nest are serialised so the 20-key cap holds.

- 5cc5049: Read-only API keys can now be made from the dashboard. The API keys page has a Read-only / Read-write choice next to the scope picker. A read-only key must be scoped to one nest, so "All your nests" is unavailable while Read-only is picked, and the page explains why inline. Every listed key now shows whether it is Read-only or Read-write next to its nest badge. The Connect dialog's "Create a key for this nest only" starts out read-only, so a key handed to an agent is least-privilege by default.
- 76ce05d: A document's status badge now explains itself. Hover it in the editor or the Documents list to see what the status means and what happens next — who submitted a pending review, that a steward approves or rejects it, and that readers and AI keep seeing the last approved version meanwhile. The editor and the Documents list now share one badge, so a status looks the same everywhere.
- d9421ef: Table documents can now be edited as a grid. The preview next to the CSV source is editable: click a cell to change it, use Add row and Add column to grow the table, and the × on a row or column header to remove it. Changes write straight back to the CSV, so the source and the grid always match, and `#` comment lines are kept as they were.

## 2.0.0

### Major Changes

- v2.0.0 — custom fields, MCP OAuth connectors, structure rules, superadmin message log, Free tier, and an Enterprise-only SSO split.

  ### Breaking

  - **Enterprise single sign-on needs the `sso` licence feature.** Switching SSO to Entra ID, Okta or a custom OIDC issuer, or turning one back on, now needs an Enterprise key; `PATCH /admin/settings` answers `403 { code: "sso_required" }`. Google sign-in stays on every plan, and servers already signing in through an enterprise provider keep working.
  - **`MANUAL_SIGN_IN` defaults to `invite-only` when SSO is on.** Password self-registration is closed by default on SSO servers; set `MANUAL_SIGN_IN=open` explicitly to keep the old behaviour (the server then warns at startup and in Settings).

  ### Structure

  - **Structure rules** — per-nest folder and template rules with a Structure page (rules, templates, compliance report), enforced on writes (`src/structure/`). The compliance report is shown only to callers who can read the whole nest. See `docs/prds/structure-rules.md` and `STEWARDSHIP.md`.

### Minor Changes

- 5253db6: Agents can name the model their runner should use.

  - **`model` on agent and skill nodes.** Set it on create or update (REST), the same way as `schedule`: runnable types only, `""` clears it, and converting away from a runnable type drops it. It's stored in frontmatter `metadata.model` and echoed on node responses and `GET /runnables`.
  - **`agent.model` in the run bundle.** `POST /run/:agent`, `GET /runs/:id/bundle` and MCP `workflow_run` return it (`null` when unset), so a runner can put each agent on its own model instead of one global default.

- 53d29ff: A new comment now notifies the document's watchers and its reviewer stewards (a `comment` inbox row, plus an email when SMTP is configured) — never the comment's author, never anyone who can't open the document, and never twice: someone the comment @mentions, or a thread participant notified of a reply, hears once.
- 7a76091: Reviewers can fix a submission and approve it in one step instead of sending it back. On a document waiting for review, someone who can both edit and approve it gets an **Edit** button next to Approve / Reject; editing switches Save to **Save & approve**, which publishes the reviewer's fix together with the author's change. The fix is its own version under the reviewer's name, the submission still belongs to the author (separation of duties is unchanged), and the author gets the usual approval notification with the note "Approved with reviewer edits". Not offered on prime documents.

  New endpoint `POST /nests/:nestId/nodes/:nodeId/approve-with-edits` (see API.md). STEWARDSHIP.md no longer says the reviewer role can edit — it never could.

- f57ca70: An unlicensed server now accepts writes while it has 10 or fewer users, matching the published Free tier ("free for up to 10 users, on our cloud or your servers"). A small internal deployment can be stood up and trialled without installing a PromptOwl key first. Users are counted exactly as a Free key counts them (nest owners, admins, reviewers, server admins). Viewers are free and never count, so sign-ups alone can never close the gate. Teammate invites and the teammates list follow the same rule.

  Past 10 users with no valid license, the gate is unchanged: reads work and writes return 503. A server admin is told why: "This server has more than 10 users and no valid PromptOwl license, so writes are disabled. Install a license (POST /license/install) or bring the server back to 10 or fewer users." Everyone else still gets the neutral read-only line. A suspension by PromptOwl still blocks writes regardless of user count.

  One helper, `writesAllowed()` in `src/auth/free-tier.ts`, decides this for every write path: REST nest routes (including the governance views behind the same gate), server-level and per-nest MCP, and workflow run writes.

- 4487267: MCP clients can now sign a person in, instead of carrying a shared API key. Off by default (`MCP_OAUTH_ENABLED`, also a runtime toggle under Settings → Single sign-on → Agent OAuth). It requires `PUBLIC_BASE_URL`, and `/admin/settings` refuses to enable it without one. With the flag off, `/.well-known/*` and `/oauth/*` return 404 and `/mcp` answers unauthenticated callers as before.

  The server has always decided what an MCP caller may read on a per-user basis — `buildNestIndex` gates every nest through `canRead(nestId, userId)`. What was missing was identity at the door. An API key pasted into Claude, ChatGPT or Cursor by four people resolves all four to the same user, so they all see whatever that key's owner can see. Turning this on means each person arrives as themselves and sees their own nests.

  The flow is the standard one. An unauthenticated `/mcp` request gets a `401` whose `WWW-Authenticate` header points at the discovery documents (`/.well-known/oauth-protected-resource/mcp`, RFC 9728, and `/.well-known/oauth-authorization-server`, RFC 8414). The client registers (`POST /oauth/register`, RFC 7591), sends the person to `/oauth/authorize`, and exchanges the resulting code at `/oauth/token` for an access token and, when `offline_access` was granted, a refresh token. A signed-out person sees the app's normal login page at the authorize URL — password, SSO and PromptOwl sign-in all work — and lands on the consent page once signed in. Tokens can be revoked at `/oauth/revoke`. Clients register through DCR; Client ID Metadata Documents are not advertised yet.

  Security properties, each covered by a test:

  - PKCE S256 is required, with RFC 7636 value shapes. Client, redirect and verifier are checked before a code is spent, so someone who only saw a code cannot burn it or revoke the grant.
  - A code is single-use. One redeemed twice by a presenter holding the verifier revokes the whole grant, including tokens minted by a racing exchange. A rotated refresh token presented again also revokes the grant.
  - The consent page shows where the approval goes, cannot be framed, and is not cached. Its CSRF token binds the client, redirect, scope, state, challenge and resource it showed, so an approval cannot differ from the page. Control and bidi characters are removed from client names.
  - Scopes are a real boundary. `nests:read` is refused every write tool, `/index` and the read tools need read scope, and `nests:write` implies read and says so on the consent page. Read-only tools are an allow-list, so a new tool requires write by default.
  - An expired or revoked token gets `401` with `error="invalid_token"`, so clients refresh or re-authorize. A password change, an admin password reset or removing the user revokes every grant.
  - A **Connected apps** page (Workspace → Connected apps, shown while the flag is on) lists the agents you connected, with their scopes, destination and last use. **Disconnect** revokes that app's tokens at once (`GET /oauth/connected`, `DELETE /oauth/connected/:clientId`).
  - Every credential is stored as a SHA-256 hash. Token responses carry `Cache-Control: no-store`. Registration, token and revocation are rate-limited per IP, and idle clients, expired codes and dead tokens are purged hourly.

  Existing API keys and MCP tickets are untouched and keep working exactly as before; this only adds a way in. An OAuth grant is never narrowed to a single nest, so one connection reads across every nest that person can see.

- 8e3643b: Activity tracking for metacognition agents. Workflows → Agents → Activity shows each agent's track record over 7/30/90 days: run outcomes (succeeded, failed, timed out, skipped), tokens and estimated cost, how reviewers judged its proposals (approval rate, pending), comments, the last error, and its recent runs with a link into each trace (`GET /nests/:id/metacognition/:node/stats`). A proposal, comment or access request an agent run produced now carries that run's id (migration 060) and shows "agent run <id>" in the review queue, comment threads and the inbox, opening the trace at `/nest/:id/workflows?run=<id>`. New `RUN_RETENTION_DAYS` (default 0 = keep every run; also in Server settings → Basic) prunes finished runs hourly.
- 16bd129: Metacognition agents: tighter reach, honest failures, less noise.

  - **Owner pinned (security).** An agent's owner (`configured_by`) is the person who first set it up and no longer moves to whoever saves the settings. Before, a server admin who changed a cap silently became the owner. The persona's reach is its own: its nest, its configured folders, and grants given to the persona itself. The owner's access is only a ceiling. Ownership moves only when the owner can no longer run the agent, and the save reports `owner_changed: true`.
  - **Access requests from agents.** A new `request_access` tool lets a persona ask for read or propose access to a document or folder in its own nest, at most 3 per run. An admin decides it from the inbox. Approving grants the persona, never its owner, and takes no seat: service identities never count against the plan's seat limits, so a full plan doesn't block the approval. Personas can't ask for a whole nest, or in a nest they don't live in.
  - **Failures alert.** A run cut off by its wall clock is now `failed` with `stopped_by: "timeout"` instead of `succeeded`. A run lost to a restart is `failed` with `stopped_by: "crashed"`. Every failed run fires `run_failed` to the nest's connectors, including server-executed runs and runs closed over MCP, which never alerted before.
  - **Cost survives a crash.** Each model turn writes its usage and estimated cost as a `branch` step (`detail.kind: "turn"`), and a crashed run's trace is rebuilt from them.
  - **Less noise.** An agent can't propose a change that is still waiting for review, or one rejected in the last 7 days. Comments get their own cap, `caps.max_comments` (default 5). A scheduled run with no feeds or MCP servers is skipped without calling the model when nothing changed since its last successful run. Its own proposals don't count as a change. Someone else's edit, a verdict, an access grant to the persona, or a settings save does.
  - **Learns where it lands.** Its memory now carries its overall approval rate and per-folder verdicts.
  - **SSRF fence.** Address literals are judged by range, including IPv4 carried in IPv6 (mapped, compatible, NAT64 `64:ff9b::/96`, 6to4 `2002::/16`), plus `198.18.0.0/15`, multicast, reserved and Teredo. A name like `fd-feeds.com` is no longer mistaken for an IPv6 prefix.
  - **Avatar is a glyph.** An emoji or up to 4 letters. URLs are refused, since a remote image would be fetched by every reviewer's browser.
  - **Prompt caching** now also covers the run's memory message, not just the system prompt.

- 2b93a70: Custom fields, administered per nest. A nest admin, the owner or a nest-wide reviewer steward defines fields once — text, number, select, multi-select, date, person, link or checkbox — for the nest's tasks (or every node type). Values are stored in each node's frontmatter, so every change is versioned and hash-chained with the document and goes through the usual review rules; one validator covers REST, MCP and the web UI.

  Estimate (a number on a points or hours scale) and Time in status (computed from when a task entered its current column) are one-click presets. Boards group, lane and filter by select, person and checkbox fields; cards show field values and an open document gets a Fields panel. Agents get `context_fields` / `context_create_field` / `context_update_field` / `context_delete_field`, `fields` on `context_create` / `context_update`, a `fields` filter on `context_list`, and values on get / list / query. Migration 062 adds `field_definitions`.

- 2f4c2dd: Run behind firewalls and proxies:

  - **Corporate egress proxy.** `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY` now route outbound HTTP(S) through the proxy. This covers licensing, PromptOwl sign-in, models, OIDC, webhooks and telemetry. The proxy needs Node's `NODE_USE_ENV_PROXY=1`, which the Docker image sets. Startup logs the proxy in use with credentials masked, or explains why a configured proxy isn't used (set only in `.env`, flag off, or Node too old). SMTP, PostgreSQL and SES connect directly. Metacognition feed/MCP fetches deliberately do too: they use their own agents so the connect-time SSRF check (resolve, refuse private, pin) still runs. Under a proxy, the proxy would resolve the host and skip that check.
  - **`NODE_EXTRA_CA_CERTS`** for TLS-inspecting proxies is documented. Startup reports whether it's set and warns if the file is missing.
  - **`HOST`** binds the listener, e.g. `127.0.0.1`. Unset still listens on every interface.
  - **`TRUSTED_PROXIES`** (IPs, CIDRs, `loopback`, `private`) limits who can set `X-Forwarded-For`, `X-Real-IP` and `X-Forwarded-Proto`. The client IP is the nearest untrusted hop. Unset keeps the old trust-every-peer behaviour, with a startup warning except on Cloud Run. A malformed value refuses to boot.
  - `CONFIGURATION.md` gains Reverse proxies (with an nginx/Caddy and port-forwarding guide) and Corporate egress proxy (outbound allowlist) sections, and no longer tells you to "bind to 127.0.0.1" without a way to do it.

- ae24d67: New **Server settings → Network & status** tab for admins running a self-hosted server behind a firewall, VPN, proxy or tunnel:

  - **Server status checklist**: database, migrations, disk, nest storage, license, public address, email, SSO, workflow scheduler and version. Every amber or red item says how to fix it. The migration check also warns when a newer version has already migrated the database (a rolled-back image).
  - **Reachability**: checks the public address from this server, and tests every outbound host the server calls (DNS → TCP → TLS → HTTP) with a copyable allowlist. HTTPS goes through the egress proxy exactly when the server's own traffic does, honouring `NO_PROXY`. If a proxy is configured but Node isn't using it, the tab says why. Also checks OIDC discovery and clock skew.
  - **Deployment guide** with copyable recipes for public HTTPS, reverse proxy, VPN-only, NAT, tunnels and corporate egress proxy, plus a Microsoft Entra ID sign-in walkthrough.
  - The probes are admin-only and rate-limited. Their targets come only from server configuration, and no secret appears in any response.

- 868548f: Bring back the server's own model gateway (Enterprise, licence feature `byok`). Set `ANTHROPIC_BASE_URL` and `ANTHROPIC_API_KEY`, or use Settings → Hootie → Model gateway, to route Hootie and agent runs through your own LiteLLM in front of Bedrock, Azure, Ollama or any provider. Calls and nest content then stay on your network. This was retired by mistake along with the server Anthropic key.

  The URL and key are used as a pair, ahead of PromptOwl's gateway and own-provider keys. The key is checked against the gateway on save and is never returned. A key paired with a gateway URL is never handed to PromptOwl at boot, and clearing the URL clears its key.

- 29aab23: New nest setting "Review SLA (hours)" (`review_sla_hours`, off by default). In a governed nest, a review left pending past the SLA escalates one rung — tag reviewers, then nest reviewers, then the nest owner — with each rung notified once — and only people who can open the document — through the inbox, connectors (`review_escalated`) and email. The rung is recorded on the review (`escalationLevel`, `escalatedAt`) so restarts and concurrent instances never re-notify. Approval rights and separation of duties are unchanged.

  Escalations post to Slack/Teams like review requests: the server-wide webhooks by default (digest), and per-nest connectors subscribed to `review_escalated` ("review overdue" in the connector event picker) or `"*"`. Approving (singly or in bulk), rejecting or withdrawing a review now marks its `review_requested` and `review_escalated` inbox rows read for every recipient.

- b5b9d1a: Enterprise single sign-on is Enterprise only; Google sign-in stays on every plan.

  - **New licence feature `sso`.** Included with Enterprise. Without it, Settings won't switch SSO to Entra ID, Okta or another custom OIDC issuer, or turn one on — `PATCH /admin/settings` answers `403 { code: "sso_required" }` and writes nothing. The Google preset works on every plan.
  - **No lockouts.** A server already signing in through an enterprise provider keeps working; only changing it, or turning SSO back on after turning it off, needs Enterprise.
  - **Settings → Single sign-on** splits into a **Google sign-in** card (every plan) and an **Enterprise single sign-on** card (Entra ID tenant or any issuer URL), locked as a whole without `sso`. `GET /admin/settings` returns `sso_available`.
  - **Docs** (README, LICENSING, CONFIGURATION) list which features every plan gets and which need Enterprise; Enterprise features are on by default with an Enterprise key.

- c9fa1bc: With single sign-on (OIDC) on and configured, `MANUAL_SIGN_IN` now defaults to `invite-only` instead of `open`. Everyone the identity provider vouches for already gets in through SSO, and an open password door let anyone create an account the IdP never sees and can't disable. An explicit `MANUAL_SIGN_IN=open` still works, but the server logs a startup warning, `/admin/settings` reports `manual_sign_in_open_with_sso: true`, and the Settings page shows a warning. While `OIDC_ALLOWED_DOMAINS` is set, password self-registration is limited to those domains as well. Servers without SSO are unchanged.
- 872bc6f: Tasks over MCP: `context_create` / `context_update` set `assignee`, `due`, `priority` and `parent` with REST's validation; `context_get` / `context_list` / `context_query` return them; `context_list` and `GET /nodes` filter by `assignee`, `priority` and `due_before`. New `context_task_log` tool (and `POST/GET /nodes/:id/task-log`) registers an agent's interaction on a task, attributed to the user plus the API key and client agent, and shows it in the task's activity timeline. Migration `064_task_activity`.

### Patch Changes

- deda245: The Activity panel's rows are easier to scan: the document title leads in bold with the version as a badge, then who read or changed it with the agent as a small chip, then one muted line with the action ("Pulled into search"), where it came from and when. Long titles clamp to two lines and long names truncate, with the full text on hover.
- 5134b1b: When a reviewer uses Edit & approve, the author's approval notification (and the Slack/Teams message) now says the document was "edited and approved" instead of just "approved", so the author knows changes were made during review.
- 49cd814: Authors can fix their own drafts from every surface, including while their draft is awaiting review.

  - **Documents list and artifact viewer.** The person who submitted a document for review now gets Edit there too. Both screens used to lock everyone out, while the server and the document editor already let the submitter revise (the open review moves to the new version). Everyone else is still locked until the review resolves.
  - **Read your draft back over MCP.** `context_my_drafts` takes an optional `id`/`title` and returns _your_ unapproved working copy, so an agent fixing a draft can see what it is fixing. Only the author of the current draft (or whoever submitted its review) with edit rights gets it — owners and stewards are refused. `context_get`, search and query stay approved-only for everyone, the author included, so an agent running on the author's key keeps answering from approved text.

- 54cc21a: Folders on the Board and in the sidebar now match. Adding a folder column on the folder Board creates a real, empty folder (the same write as New folder), so it appears in the sidebar tree straight away instead of existing only as a Board column until a card was dropped in. The folder Board also shows empty folders created anywhere else as columns. Hiding a column with × still only hides it.
- 624ea67: Make someone a reviewer from the Collaborators tab. On a nest with stewardship on, owners and admins get a Reviewer switch on every person row, and an "Also make them a reviewer" checkbox when adding someone — so adding a user and letting them approve documents happens in one place instead of a trip to the Stewards tab. The switch manages a nest-wide reviewer steward; it is disabled (with a pointer to the Stewards tab) for someone who already holds a different nest-wide steward role, so it never silently replaces it. Tag- and document-scoped stewards are still managed on the Stewards tab.
- 959de08: Update `hono` to 4.13.13 and `@hono/node-server` to 1.19.17 (upstream security fix), and move every `@tiptap/*` package to 3.31.4 together so the editor's peer dependencies stay in sync.
- e1b140c: Update `@promptowl/contextnest-engine` to 3.0.0. Community picks up the engine's structure rules (enforced folder layout, naming and templates when a nest owner turns them on), stricter document ids (no new documents under a root `packs/` folder, no `\` or control characters, ids up to 1024 characters), safer imported forgets, vaults that keep working when one file is unreadable, and large documents that no longer stall the server on publish. The one breaking engine API (`applyImportedTombstones`) isn't used here, so no Community code changes were needed.
- 2a534bf: Update `@promptowl/contextnest-engine` to 3.1.0. An imported document with a fractional `version` (e.g. `1.1`) no longer fails the whole import on Postgres; the engine repairs it to a whole number and reports a warning. Large imports and whole-vault scans keep all their I/O slots busy, which helps most on network-mounted storage. No Community code changes were needed.
- d8b90fa: The New folder and Move dialogs preview a folder the way the tree names it. Typing `A` used to show "Will be created as `a`" — the lowercase storage path — while the folder appeared as "A" everywhere else. The preview now shows the display name ("Q3 Plans", "Gtm / Deals") and only appears when that name differs from what was typed beyond letter case.
- 39ab419: Pending review counts open the Review Queue. On the nest Overview, "N pending review" is now a link like "N waiting on your review" next to it, and on the other nest tabs the Pending Approvals and Your Review Queue cards are clickable (mouse or keyboard). Both only act as links when the Review Queue tab is available to the viewer.
- 5f10334: The nest Activity panel now shows which version an agent read for REST `/search`, `/query` and `/context` reads too (Claude Desktop, Hootie, "Connect all my nests"), not only for MCP reads and single-document fetches. A public reader's `/context` read records the approved version it was served.
- 638ab20: Dropdown menus no longer stretch across the page when an option is long. The API key nest-scope picker (and every other dropdown) now caps its menu width and wraps long names such as nest titles.
- e875046: Authors now learn why they can't approve their own submission, and who can.

  - **Your own pending document.** The banner says "You can't approve your own changes. A steward or admin on this nest must approve." and names who can approve it. When nobody else can (the common single-user nest), it says so and points to adding a reviewer steward or turning on "Auto-publish owner & admin edits". A nest owner gets a link that opens Nest settings directly; it isn't offered on prime documents, where self-approve never applies.
  - **Submitting with no approver.** Submit for review warns when nobody else can approve the document.
  - **Review Queue card.** "(1 pending total, 1 outside your scope)" now reads "(1 you submitted — someone else must approve it)", and other reviewers' items read "N assigned to other reviewers".
  - **New endpoint.** `GET /nests/:nestId/nodes/:nodeId/approvers` lists who besides the caller could approve the caller's submission, using the same check as approve. See API.md.

- 9f7ea06: Superadmins can now see every message the server sends in one place: **Admin → Message log**.

  - **What is logged.** Email (with the SMTP/SES message id, and failures recorded as `failed` instead of being swallowed), Slack, Teams and per-nest webhooks (with HTTP status and whether the request went through the egress proxy), in-app inbox notifications (review escalations included), and comments posted by agents.
  - **Redacted before storage.** Temporary passwords, sign-in and credential links (query string, fragment, or HTML-escaped), JSON credential fields, Bearer/Basic credentials, `hk_`/`cnst_`/provider/GitHub/AWS keys, and webhook URLs (kept as host plus hash) never reach the table. Bodies are capped at 4 KB.
  - **Superadmin only, and audited.** `GET /admin/messages`, `/:id` and `/views` refuse nest owners, nest admins, nest-scoped keys, and every caller in open mode. Each read writes an access-audit row first; if that write fails, the read fails.
  - **Settings.** `MESSAGE_LOG_RETENTION_DAYS` (default 30, `0` keeps forever) and `MESSAGE_LOG_STORE_BODIES` (default on), both editable under Settings → Basic → Message log. Messages past retention are pruned whenever the log is read, so they never show after their window.
  - Inbox notification emails are now stored lowercased on every path, so a mixed-case address no longer misses its notifications.

## 1.29.1

### Patch Changes

- d7e4b68: Postgres servers whose `runs` table predates run claiming no longer crash at boot with `column "claimed_by" does not exist`; the migrations now add the missing claim columns.

## 1.29.0

### Minor Changes

- 07b63ef: Agent read log: the activity log now answers "what did agent X read, and which version did it see".

  - **Recorded where it wasn't.** An agent's MCP `context_search` — its most common read — was never recorded (the hits come back under `results`, which the recorder didn't look at). Now it is, along with `context_table_query`, REST `/table-query`, and historical version fetches (`GET …/nodes/:id/versions/:version`).
  - **Which version.** Read and retrieval rows carry the version the caller was served. Under stewardship an agent is given the approved version, and that is what the row records; with the versioned history that rebuilds exactly what the agent saw. A new version is a new row (it's part of the throttle key).
  - **Which agent.** REST reads now carry the agent the API key's label names (the same derivation writes already used), and Hootie's retrievals are attributed to `hootie`. `GET /nests/:id/activity-log?agent=<name>` filters to one agent; the Activity panel has an Agent filter.
  - **On by default, owner-only off.** New nest setting `access_log_enabled` (default on). Any nest admin may turn it on; only the owner or server admin may turn it off. Shown in nest Settings.
  - Recording stays fire-and-forget and never fails a read; the inserts are now one multi-row statement per call. Only ids and versions are stored — never content or what was searched.

  Migration `050_agent_read_log`: `node_access_events.version` and `.agent` (indexed, backfilled from `client_json` on SQLite), `nests.access_log_enabled`.

- 6679fd0: **Board: swimlanes, group by assignee or priority, done columns, and assigned-to-you in My Work.**

  - **Columns by Assignee or Priority.** Dragging a card across reassigns it or changes its priority, the way Linear's group-by works. "Unassigned" and "No priority" are always there as drop targets. "+ Add task" in a column sets that column's value. On an assignee board you can add a column for someone on the nest who has nothing assigned yet.
  - **Swimlanes** by assignee, priority or parent, on any grouping. Lanes collapse. Dragging into another lane updates that field in the same write as the column move. "+ Add task" inside a lane puts the new card in that lane.
  - **Done columns.** A nest admin marks a tag column as "done" with the check on its header; `done` is marked by default. A task moved into a done column gets a `completed_at` timestamp, and one moved out is reopened. Done cards show a green check and "done 2h ago". Sub-item chips show progress ("2/5"). A **Completed** display option shows completed cards from the past week or month, all of them, or none.
  - **Assigned to you in My Work**, across nests, soonest due first. When someone assigns you a card you get a notification, unless you assigned yourself.
  - Setting a field inline on a governed document (priority, assignee, due) now asks first, the same as dragging one.

- 5c67fc5: Licence features: enterprise capabilities are now unlocked by named features from PromptOwl, not by the licence tier.

  PromptOwl's licence console sets a licence's tier and can grant or revoke individual features on it; the licence check now returns the effective list as `features`, and this server gates on it (`hasEntitlement("<feature>")`). The first feature is `hootie_branding` (custom assistant name and branding): an Enterprise licence gets it by default, and PromptOwl can also grant it to another licence or revoke it from an Enterprise one. The list is cached with the rest of the licence (new `license_cache.features_json` column, migration `048_license_cache_features`), so an outage keeps the same features. A PromptOwl that sends no `features` falls back to the tier defaults, so existing Enterprise licences behave exactly as before. A suspended, invalid or expired licence unlocks nothing.

- 110496e: **Models run on PromptOwl credits unless the licence allows your own key.** Hootie and workflow agent runs now take their model credential from one place. With the `byok` licence feature (Enterprise), they use a nest's own `ANTHROPIC_API_KEY` first, then the server's, as before. A key and its `ANTHROPIC_BASE_URL` are always taken together from the same place, so a nest that sets only a base URL never receives the server's key. Without it, they use the PromptOwl model gateway that the licence check provides, metered in PromptOwl credits, and a stored own key is ignored (kept, not deleted). Saving an own key or gateway URL in Settings, or a model key in a nest's env, is refused without `byok` (`403`, Settings answers `code: "byok_required"`); clearing one is always allowed. Hootie's default model is now `claude-sonnet-5`, the efficient default the pricing spec calls for.
- c8721dc: **The server now knows its pricing plan.** The license check reads the plan PromptOwl assigns to the key (Free, Trial, Self-Hosted or Enterprise) and its limits: billed users, Account Owners, and subscribers (editors). A missing field takes the plan's default, and a key with no plan, or no license at all, runs as Free (10 users, 1 Account Owner, no subscribers). The seat limits and model-key rules below are enforced from it.

  **Model gateway key, cached encrypted.** When PromptOwl issues the license a LiteLLM key for running models on PromptOwl credits, the server keeps it encrypted in the license cache (new `license_cache.gateway_json` column, migration `049_license_cache_gateway`) and in memory. It is never part of any API response, and it is dropped as soon as the license stops being valid.

- 4df2fae: **Seat limits follow the pricing plan.** Each person now bills once, at their highest role on any nest: nest owners, admins, reviewers and server admins (Account Owners) are users; editors are subscribers; everyone else is a free viewer. A role change that would take the server past its plan is refused with `402` and `{ code: "plan_limit", limit, max }` — making someone a nest owner, admin, reviewer or editor (collaborator, steward, grant, or a team shared onto a nest), and adding a superadmin past the plan's Account Owner count. A new superadmin is also a billed user, so the user cap applies to them too. Free allows 10 users, 1 Account Owner and no editors.

  Nothing is taken away: signing up and inviting are never refused, viewers are always free, demotions always work, and a server already over its plan keeps everyone it has. A document's creator being made its reviewer does not count as a reviewer seat.

  The license check now reports billed users and subscribers instead of every account, and `GET /admin/license` returns the plan, the subscriber count and cap, and the Account Owner cap alongside the user seats.

- 6a277a4: **Plan limits and own model keys in the UI.** Settings → License shows the pricing plan, users and editors against the plan's caps, the Account Owner cap, and a **Manage plan** button that opens this key's page on PromptOwl (`GET /admin/license` now returns `manage_url`, which carries only the key's last four characters). When a role change is refused because of the plan (`402 plan_limit`), the dialog shows why and admins also get a prompt to manage their plan. Without the `byok` licence feature, Settings shows that models are supplied by PromptOwl on the plan's credits in place of the Anthropic key and gateway fields (a stored key can still be cleared), and the workflow run-key prompt no longer asks for a key the server would refuse. `/health` and `/admin/settings` report `byok_available`.
- 4b98af9: **Licensing is now a private conversation with the admin, not something the whole team runs into.**

  **Seats are reported to PromptOwl, never enforced.** Every license check (startup plus every 60s) now sends the server's user and nest counts, its version and `PUBLIC_BASE_URL` alongside the key. That is the head-count the license is billed on, and PromptOwl uses it to follow up about seats. It is part of validation, so it is sent even with `TELEMETRY_ENABLED=false`, and it never carries content. Going over the licensed seats blocks nobody. The admin sees a friendly note ("You have 34 people on a 30-seat license. Everyone can keep working…").

  **A lapsed license makes the server read-only instead of locking everyone out.** Before, a revoked or deactivated key wiped every session, deleted the stored key, and sent everyone, admins included, to the activation screen. Now, when PromptOwl confirms a lapse (3 consecutive rejections, a confirmed suspension, or the end of the 14-day expiry grace), writes stop but reads keep working, nobody is signed out, and the key stays installed, so a renewal or reactivation on PromptOwl's side restores the server on the next check. The activation screen is only for a server that has never been licensed (`/license/status` → `setup_required`).

  **Who hears what.** Server admins, and the key's owner even after it lapsed, get specifics: trial days left, when an expired license's grace period ends, seats in use, a key PromptOwl is refusing, each with a "Talk to PromptOwl" button and email. Everyone else never sees licensing vocabulary, and sees anything at all only once the workspace is actually read-only: "This workspace is read-only right now. Your administrator has been notified." The same split applies to the 503 bodies from the license gate, the server `/mcp` write tools and run writes.

  - New **Settings → License** tab: plan, seats used/licensed, end date and grace, last check with PromptOwl, install a replacement key, and how to reach PromptOwl.
  - New **admin license banner**, never red. Admins can hide it for a week, except within 3 days of anything changing.
  - New `GET /admin/license` (server admin or key owner) with the full detail. `GET /license/status` stays public and carries none of it.
  - `POST /license/install` is public only until the server has a license owner. After that, replacing the key takes the owner or a server admin, so a lapsed license can't be claimed by pasting another key.

- e4ade05: **Metacognition agents: agents the nest runs itself, that only ever propose.** With `FEATURE_METACOGNITION=true` or the Settings → Features switch (and the workflow plane on), an owner or admin can turn an agent document into a metacognition agent from Workflows → Agents. It runs on the nest's model key under its own persona name, on a schedule or on demand: it reads the folders you give it, checks the feeds and MCP tools you allow, looks back at how its earlier proposals were judged, and files fixes and new documents as drafts for a reviewer. It never publishes. Every step, the tokens it used, an estimated cost and who pays (PromptOwl credits, or your own key) are on the run's trace, including runs a person cancels. Off by default.
- 589fc10: **Several boards per nest, saved on the server, with drag-to-rank.**

  - Boards appear as tabs above the board, the way Linear views and ClickUp's view bar work. **+ New board** starts a project board (Tasks only, columns todo / doing / done). Double-click a tab, or open its menu, to rename, duplicate, make private / share with the nest, or delete.
  - Boards are shared with everyone who can see the nest. A **private** board is visible only to the person who made it. Readers see shared boards; writers create and edit them. Only the creator can make a board private, and the creator or a nest admin can delete it.
  - **Stack rank**: drag a card up or down within a column to order it, on every grouping including status. The order is saved per board and per column, so reordering never creates a document version, and two boards can order the same tasks differently.
  - **Tag filter** per board. New cards added on a filtered board get the filter tags, so they don't disappear.
  - The first time a writer opens the Board, the layout their browser had saved becomes the nest's first board, named "Board".

- c5cb674: **Own model keys (Enterprise, byok) for Anthropic, OpenAI, Google Gemini, xAI Grok and Groq, kept in PromptOwl's model gateway.**

  - **Settings → Hootie → Model keys.** With byok, a server admin adds their own key per provider. Each key is checked with the provider on Save and kept by PromptOwl's model gateway (LiteLLM), never on this server; Settings shows only its last 4 characters (`own_providers` on `GET /admin/settings`, set via `provider_keys` on `PATCH /admin/settings`). With no own key, the card says Hootie and runs use PromptOwl's virtual key on your plan's credits. The License tab shows whether own model keys are on (`byok` on `GET /admin/license`).
  - **The Hootie model's provider picks the key.** Any model from a provider with an own key (for example any OpenAI model, `gpt-4o` included) runs on that key; other models use PromptOwl credits. The Hootie model picker is searchable and grouped by provider (`providers` on `GET /admin/models`); a provider with an own key is marked "· your key".
  - **The server-wide Anthropic key and "Model gateway URL" settings are gone.** A key already stored on the server is handed over to the gateway as the Anthropic key on the first boot with byok, then cleared. `anthropic_api_key`, `anthropic_api_key_masked` and `anthropic_base_url` are no longer accepted or returned by `/admin/settings`. A nest's own key in its Tool environment still works for agent runs; without one, agent runs use PromptOwl credits.
  - PromptOwl's licence answer carries the licence's own-provider key and model list when byok is on. The server keeps it encrypted in the licence cache (migration 053) and drops it once PromptOwl stops sending it.
  - **Hootie logs one request and one response line per question** (model, which key by its last 4 characters, token usage, timing). `HOOTIE_DEBUG_LOG=true` also logs the full prompt and answer (nest content) and warns at startup; keep it off in production.

- f6bbf41: **Project boards: tasks, assignees, due dates, priorities, sub-items, and adding cards from the Board.**

  - New `task` node type, which **skips review** so board work can move freely. Prime still wins, and turning a governed document into a task still goes through review. Available once the engine includes `task` (`/health` → `type_task_enabled`).
  - Any node can carry board fields: `assignee` (someone on the nest's roster), `due`, `priority` (urgent/high/medium/low) and `parent` (sub-items). The server records `assigned_at` and `moved_at`.
  - Board cards show priority, due date (red when overdue), sub-item count, last-updated time and the assignee, and you can set each one in place. **+ Add task** sits at the bottom of every column, and the board can be filtered by person ("Only my tasks", "Unassigned") or to tasks only.
  - Dragging a governed document asks first ("this lands as a draft that needs review") instead of quietly creating a draft.

- 58eb0f9: **A refused edit now offers to request access instead of stopping there.** When someone who can read a document or nest tries to change it, they're asked "Request edit access?" with room for a note, and anything they haven't saved stays where it is. The nest owner and admins get the request in My Work (plus email and nest channels) and approve or deny it in one click; approving gives the access through the normal sharing paths (a write share on the document or folder, or nest write), and the requester is told either way. Asking twice shows "Request pending" rather than a second request, and a denied request shows who said no and why, with the option to ask again. Viewers also get a **Request edit access** button on documents and on the nest page. Nests you can't see still answer "not found", with no offer.

  Agents get the same flow over MCP: a refused `context_create` / `context_update` / `context_delete` / `context_move` names `context_request_access` and carries `can_request_access`, the target and the level in its structured result; `context_access_requests` and `context_resolve_access_request` let an owner or admin decide. Over REST the 403 body carries `can_request_access`, `target` and `level`, and `POST /nests/:id/access-requests` files the ask (see API.md).

  Also fixed: a nest viewer who had been given a write share on a document still couldn't edit it — the share was ignored for anyone with nest read access. It now counts on that document's write routes, over REST and MCP.

### Patch Changes

- f0f8d17: **Switching views keeps your place, and comment highlights show in every view.** On a hosted artifact, flipping between Preview and Annotate used to reload the preview at the top and open the text at the top; both now land on the passage you were reading, the preview no longer reloads, and the commented passages are highlighted in both (click one to open its thread; click a thread's quote to go to it). On a document, switching between the editor, Comment mode and the markdown source keeps the same passage on screen, and comments are now highlighted in the editor and in the markdown source too, not only in Comment mode.
- 3bfa3b2: **Approving a document no longer reads it back from storage after publishing.** To record the published version in its database, approval read the document file again right after the publish had written it — a round trip on Cloud Storage. The server's document cache already holds exactly what the publish wrote, so approval now takes it from there, and only reads the file if the cache has no copy.
- f68f900: **An approval that cannot be published is no longer recorded as approved.** Approving a single document recorded the approval first and published afterwards, so when publishing failed the reviewer still saw a successful approval and the document was pinned as approved without being published — the failure only reached the server log. Approval now publishes first: if the document cannot be published, the reviewer gets an error explaining why and the review stays pending. Successful approvals are unchanged, and single and bulk approval now behave the same way.
- 773fbea: **Approve, reject and withdraw make one fewer database query.** Each already loads the pending review before checking the caller's rights, and the rights check then looked up the same review again to find who submitted it. It now reuses the submitter it was handed.
- 1861a2f: **The review queue and activity feed check approval rights in a handful of queries instead of several per document.** Showing whether you can review each pending document ran the full approval check — your nest roles, the self-approve setting, the document's stewards and who submitted it — once per document, one after another. The nest-wide part was identical for every row. It is now resolved once, and the per-document stewards and submitters are fetched for the whole page in one query each, so a 50-document queue makes about eight database queries instead of hundreds. The same check now also filters the queue by steward. The approval rules are unchanged: single and batched checks share one decision function, and a test compares them across every steward scope, ownership and self-approve case.
- 9af4e71: **Bulk approval publishes the whole batch at once.** Approving several documents from the Review tab or My Work used to run a full publish for each one in turn — each sealing its own checkpoint and rebuilding the nest's index. The batch is now checked in a few queries, published in a single engine call (documents in parallel, one checkpoint, one index rebuild), and then recorded and notified per document exactly as a single approval is. A document that is not pending, not yours to approve, or that the engine refuses to publish is reported as failed and left pending, so it can be retried; previously a document whose publish failed could still be marked approved. The version-history note is the reviewer's note, or "Approved in bulk review" when none is given.
- 278820a: Resolved comments now get out of the way. The comments rail lists open threads, with resolved ones folded under an expandable "Resolved (n)" section, and the header counts open threads only. Resolved threads no longer paint a highlight in the document, and the artifact viewer folds its resolved threads the same way. A new "Reply & resolve" button posts a reply and closes the thread in one step. Replying to a resolved thread reopens it, from the web UI or through MCP. The Review tab no longer lists comments from resolved threads. People already in a thread are notified when someone replies. When a thread's quoted text is no longer in the document, the thread shows a "text changed" label instead of pointing nowhere.
- 4cc320b: Bump `@promptowl/contextnest-engine` to ^2.10.0. The engine catalog now declares `count` on `context_search`, so the MCP search response conforms to it without an exception.
- 825ef3c: **Faster publishing and approval from engine 2.10.** Updates `@promptowl/contextnest-engine` to 2.10, which cuts repeated storage reads from every publish and approval: each document's version history is read once instead of several times, the vault is listed once per publish, past versions are rebuilt with their files read together, only the changed folder's index is rewritten, and directories are no longer re-created before every write. On Cloud Storage this removes many round trips from each approval. Search over MCP also now reports the total number of matches.
- 981587e: Bump `@promptowl/contextnest-engine` to ^2.11.0. The engine now knows the `task` node type, so project-board tasks turn on: "+ Add task" creates tasks that skip review, "Task" appears in the editor's type picker, and `/health` reports `type_task_enabled: true`.
- 642e572: **Approving or rejecting a document returns sooner.** Verdict notifications now run after the document's write lock is released, so an author saving the document no longer waits behind them, and the document title is looked up once per verdict instead of three times. In the nest view the reviewed document leaves the review queue as soon as the verdict lands, without waiting for the queue to reload.
- d854ec3: **Folder import records its documents in a few queries instead of a few per document.** Finalizing an import used to write each document's version row, approval and tag index one document at a time, which on a hosted database is a round trip per statement. These are now multi-row writes for the whole batch. The on-disk status repair now runs only for documents whose publish actually failed, rather than reading every held draft back from storage; a held document that states its own status (such as `pending_review`) keeps it on disk instead of being flattened to `draft`. Each staged upload chunk now logs its duration (`[import] staged: … ms=`) next to the existing register timings, so a slow import shows which phase the time went to.
- bde46d9: **License notice no longer sits flush against the header.** In the sidebar layout the admin license banner now has the same gap and side margins as the page content below it.
- 861f702: **Own model keys are a licence feature.** Whether the server may run on its own provider keys or LiteLLM gateway is now the `byok` licence feature — included with Enterprise, and grantable or revocable per licence by PromptOwl — instead of a field in the plan limits. With an older PromptOwl that sends no feature list, an Enterprise licence still gets it by default.
- 2a9d1b9: **Hootie asks the PromptOwl gateway for a model it actually serves.** On the PromptOwl model gateway, models have PromptOwl's team names (e.g. `default-claude/claude-sonnet-5`), so asking for `claude-sonnet-5` failed with "no healthy deployments". Models are now picked and stored by plain name (`claude-sonnet-5`); on the PromptOwl gateway the server adds PromptOwl's instance prefix when it calls, so a name set through the API without it still works. With no model picked, Hootie uses the gateway's default; on your own key, `claude-sonnet-5`. Settings → Hootie → Model is a dropdown of every model this server's key can reach (new `GET /admin/models`, server admins only); if the list can't be loaded, a name can be typed. A model the gateway doesn't serve now reads "No model named … is available on this key" instead of a generic error.
- 86ef697: **Settings → License explains how seats are counted.** The Users and Editors rows each have an (i) with a tooltip: the current count against the plan, that each person counts once at their highest role on any nest, which roles make someone a user (license admin, superadmins, nest owners, admins, reviewers) or an editor, and that invited people with no role and viewers are free.
- f260845: **A suspension takes effect on the next license check, and a restart can't hide it.** A suspended license used to be confirmed only by a check at least an hour after the first suspended answer, and that hour was tracked in memory — so any restart (a redeploy, a Cloud Run instance, `tsx watch` in dev) started it over and the server never went read-only. Now two suspended answers within an hour confirm it (spec §9.4), which with the 60-second check is about a minute; one stray answer still can't. The server also checks with PromptOwl when it starts instead of trusting the 24-hour cache, falling back to the cache only when PromptOwl can't be reached.

  **Nest-level writes are refused on a read-only server too.** Creating, renaming and deleting a nest (and syncing or deleting an unsynced folder) skipped the read-only check, so they still worked while the server was suspended or unlicensed. They now get the same 503 as every other write — the reason for admins, the neutral line for everyone else.

- f0af1a5: Fix Overview and Review Queue not switching the main content when picked from the sidebar, breadcrumb, or browser back/forward.
- 5868288: **Nests page: filters always shown, folders only under their filter, and a better first view.** The filter, scope and sort controls (and the archived list's filter) now show however many nests there are. Unsynced folders no longer appear in the nest list; they show only under "Unsynced folders only". When "My nests" is empty but other nests are reachable (shared, organization, public), the list opens on "All nests" once per visit so they're visible.
- d6739c2: **Saving, publishing and approving no longer read each document back from storage.** After every document write, the server read the file back to refresh its document cache and search index — one extra round trip per save on Cloud Storage. It now uses the text it just wrote, which is exactly what the read would have returned, and a successful delete is recorded without a read. A write that fails part-way is still checked against storage as before.
- 6f1ce7d: **Plan-limit messages are worded for who is asking.** When a role change is refused because the plan is full (`402 plan_limit`), the message now says what is full ("This server's plan includes 5 users (nest owners, admins and reviewers), and all are in use.") and then, for a server admin, "Upgrade the plan from Settings → License to add more." — or, for everyone else, who can't change the plan, "Ask your server admin to add seats."

  **Access keys never take a seat.** Seat counting now skips access-key service identities, whatever role they hold on a nest.

- 0ab3949: **Revoking an API-only access key now confirms it.** After you revoke a key under Collaborators → API-only access, a message says the key was revoked and that anything using it has stopped working. Before, the key just disappeared from the list with no confirmation.
- 38b570b: **Saving a new document as a draft no longer drops you on an empty New document page.** After Save draft succeeded, the app briefly opened the nest and then bounced back to a fresh, empty New document form, which made it look like the content was lost. It now stays on the nest Overview, where the new draft is listed.
- 4a3b7e8: Editor says what saving does: "Publish" when the edit goes live, "Save draft" when it needs review (prime documents, governed nests). Submit for review now saves unsaved edits first ("Saved and submitted for review."), and edits to your own pending submission auto-save to it. Submit and Discard appear right after a save turns a published document into a draft, without a reload.
- 7deb105: Startup banner shows the real package version instead of a hard-coded "v0.1.0".
- ac9a354: **Submitting a document for review reads its version history once.** Submitting seals the draft into the document's history. It already read that history to check whether the version was sealed, and the seal then read it again; it now reuses the first read.
- 6f9a6dc: Held pushes from a shared PromptOwl agent now name the person who drove the chat ("hiren@... via owner@...'s agent") instead of only the agent owner. Reads an optional act claim on the PromptOwl MCP ticket; access is unchanged and stays the owner's.

## 1.28.0

### Minor Changes

- b303dd3: Agent activity with undo. The Review tab has a new Agent activity view listing every change an agent made to the nest: creates, edits, restores and deletions. Each row shows which agent made the change, under which account, and when. The view can be filtered to one agent or widened to everyone's changes. Each change can be undone in one click. Undo writes the previous version back as a new version, discards an unreviewed draft, or removes a document the agent created. It is refused when the document changed since, when the change is awaiting review, or for deletions, and the reason is shown next to the button. Owners, admins and reviewers only. New endpoints: `GET /nests/:id/agent-activity` and `POST /nests/:id/agent-activity/undo`. Deletions now record which agent made them (migration 046).
- 943056b: Publish a nest API-only (headless). An owner or nest admin can turn on API-only access for a private nest (Collaborators tab, or `PUT /nests/:id/headless`) and create one read-only access key per buyer or integration, each labeled and revocable. A key works with `ctx` and any MCP client to list, get, query and search the nest's approved documents, and nothing else: no browsing, no sign-in, no drafts or version history, no comments, no export, no writes. Everything else answers 403 `headless_reader`. Each key is its own service identity, never shown as a person in people search, the teammates list or user counts. Turning API-only access off pauses every key, and deleting a key revokes it. While a nest is headless it stays private.
- 10df909: Hootie in the nest is now a side panel instead of a chat bubble, off by default, and Enterprise licences can rename and brand it.

  This reverses the 1.27.0 choice of a corner chat window over a full-height slide-over. The assistant opens from a slim tab on the right edge and slides in beside the page. On screens 1280px and wider it pushes the page over rather than covering it; on narrower screens it overlays. Drag its left edge (or use the arrow keys on the handle) to resize it between 340px and 720px; the width is remembered per browser, and a double-click resets it. Closing it keeps the conversation, as before.

  **Behaviour change:** `HOOTIE_ENABLED` now defaults to off. A server that had Hootie on only because it was the default will find it off after upgrading. Turn it on under Settings → General or with `HOOTIE_ENABLED=true`. A server that set `HOOTIE_ENABLED=true` in its deploy environment, or turned it off in Settings, keeps that choice. Both states are now written explicitly from Settings, so a UI choice beats the deploy env either way. The startup banner prints whether Hootie is on.

  **Custom identity (Enterprise):** admins set the assistant's name, logo (an https image link), accent colour (hex) and greeting under Settings → General, or with `HOOTIE_NAME`, `HOOTIE_LOGO_URL`, `HOOTIE_ACCENT_COLOR` and `HOOTIE_GREETING`. The identity shows on the edge tab, the panel header, next to each answer and in the greeting, and the name also goes into the assistant's system prompt and the comments it posts for @mentions. `/health` reports the identity to show as `hootie_brand`, decided on the server. Without an Enterprise licence (tier `enterprise`, valid and not suspended), `/admin/settings` refuses a request that would change any branding field with `403 enterprise_required` and writes nothing from it (sending back the stored values unchanged is allowed), and every surface shows the default Hootie. A licence that lapses reverts to Hootie on the next request without deleting the stored values.

- fdeb253: Push Confirmation Gate — hold agent writes for review on a gated nest.

  A superadmin can require confirmation for agent writes to a nest (`require_push_confirmation`, superadmin-only to set via `PATCH /nests/:id/settings` — a per-field `403` for anyone else). On a gated nest, a document created by an agent or script is **held** as a pending record (`202 pending_confirmation` with a `poll_url`/`confirm_url`) instead of applying; it lands only after a reviewer confirms it in the web UI, through the exact same apply path an immediate write uses — same engine create, same version rows, same skip-don't-overwrite semantics, attributed to the submitter. With the gate off, behaviour is unchanged.

  The gate covers the three ways an agent CREATES a document: the MCP `context_create` tool (always, whatever credential it arrived on — it answers a `PENDING_CONFIRMATION` tool error, since nothing was created), `POST /nests/:id/nodes` on an API key, and the bulk `POST /nests/:id/publish`. A person working in the web UI (session cookie) is never held, and edits to existing documents keep going through stewardship review, which is built for them.

  - New `pending_pushes` table (carries the full staged payload so a confirm applies it byte-for-byte) and a **per-API-key** `push_allowlist` (`key_id` `''`/null = all of that user's keys; never keyed on nest alone). Idempotent SQLite + Postgres migrations (`040_push_confirmation`).
  - New endpoints under `/nests/:id`: `GET pending-pushes`, `GET pending-pushes/:pid` (readable by the **submitter or a reviewer** — the CLI polls with the pushing key), `POST …/:pid/confirm { always_allow? }`, `POST …/:pid/reject`, `GET/DELETE push-allowlist`. **Confirming is reviewer/owner/admin only — never the submitter**, or the gate would be one extra call away from being cleared by the key it is holding; a submitter may reject (withdraw) its own write. Confirm/reject on a no-longer-pending record → `409`, and a confirm whose apply throws returns the record to `pending` instead of stranding it as applied-with-nothing-written. Doc/folder grantees are denied `/publish`.
  - The allowlist is governance-licensed (`503` without a license); the `/pending-pushes` routes deliberately are **not** — the write endpoints are unlicensed, so licensing the release path would let a lapsed license hold every write with nothing able to confirm it, and the nest would stop accepting writes with no in-product way back.
  - Held payloads are bounded by `MAX_PENDING_PUSH_BYTES` (default 5 MB) and expire after `PENDING_PUSH_TTL_MS` (default 7 days), reported lazily as `expired`.
  - Web UI: a loud confirm modal (which nest — name + id verbatim, how many documents + a title·type·tags manifest with new-vs-update badges, who wrote them, and an "Always allow automated writes" checkbox that whitelists that exact key), a held-write banner + count badge in the nest view, and — in nest settings — the superadmin-gated `require_push_confirmation` switch plus the list of whitelisted keys with a Revoke action, so "Always allow" is not a one-way door. Reviewers are notified when a write is held.
  - The nest feed API also emits a `pending_push` item carrying the manifest and a per-caller `canConfirm`, for clients that want held writes inline with the rest of the activity. The nest view surfaces them through the banner instead, so nothing renders that item yet.
  - A held write's manifest entry carries the id the title will publish to, or `null` when the title has no ASCII slug and the id can only be generated at apply time. It is a preview for the new-vs-update badge, not a promise: an id that is occupied by the time a reviewer confirms is skipped, never overwritten.

  Shares one wire contract with the paired `ctx push` change in `PromptOwl/ContextNest` (the CLI polls the gate and prints the confirm URL) — the CLI pushes through `POST /nests/:id/publish`, one of the gated surfaces.

- Sign in with Google through PromptOwl. When this server accepts PromptOwl SSO tickets, the login page shows a Sign in with Google button that signs in through PromptOwl's community SSO (a first-time Google user gets a PromptOwl account there and a ContextNest account here). `GET /health` reports the URL as `promptowl_google_url`. The button follows the same gate as Sign in with PromptOwl, and an OIDC provider whose issuer is Google no longer shows a second Google button.

  Sharing a document or folder with someone outside the nest now emails them, naming the document or folder, the nest, the permission and who shared it, with a link to open it. Role changes on an existing share and shares to nest members send nothing. A failed email is logged and never fails the share.

  A document opened from the review queue now returns to the queue on Back, approve or reject, so a reviewer goes straight to the next item. Document histories are cached per document and invalidated when the document changes, including writes from another server instance, so reopening a document's history no longer rebuilds it each time.

  Engine dependency bumped to `@promptowl/contextnest-engine` ^2.9.1.

- b6d91b0: Activity log for a document, a folder, or the nest, for admins. Owners and nest admins get an Activity entry in a document's ⋯ menu (document page and card view), on a folder's row, and in the nest's ⋯ menu. It opens a log of who created, edited, restored, reviewed, commented on, deleted, read, pulled into a search or answer, or exported that document or anything under the folder, newest first, with the agent and whether it came through the web/API or MCP. The log can be filtered to changes, reviews, comments, or reads & pulls, and to one person. Reads, retrievals and exports are now recorded per document (migration 047) — how a document was pulled, never what was searched for or asked, throttled to one row per person, document and action per 10 minutes and pruned on the activity-trace retention window. New endpoint: `GET /nests/:id/activity-log`.
- 1b10bf2: Server settings are regrouped into tabs: **Basic** (community name, public base URL, logo, sign-in methods, product analytics, upload size, trace retention), **Features** (every on/off switch — workflow plane, sub-agents, PromptOwl teams import, content types, usage telemetry, single sign-on, agent SSO, nest creation, people directory) and **Hootie** (the chatbot with its model key). Single sign-on and agent SSO are switched on in Features; their configuration moves to a **Single sign-on** tab that appears only while one of them is on. New `community_name` setting (`COMMUNITY_NAME`), editable under Basic.

### Patch Changes

- ec72345: Copying a new API key in a nest's API-only access panel now confirms with a "Key copied to clipboard" toast, and falls back to the legacy copy path (with an error toast) when the clipboard API is unavailable.
- 6a5c3a4: Revoking an API key in a nest's API-only access panel now asks for confirmation in the app's own dialog instead of the browser's native confirm popup.
- aa26f0e: The API keys page now has list controls: a search box matching a key's name, prefix or nest, a filter for all-nests keys versus one-nest keys, and a sort by newest first, name, or most recently used.
- 172f0b1: An editable document now opens as a clean reading page. The formatting toolbar, the Type control and the Prime box appear once you click or tab into the page, and go away when you click outside it. Menus and dialogs opened from the page keep them visible. New documents still show the controls from the start.
- 99c846e: Fix the "Unsaved changes" dialog appearing right after saving a document.

  Saving navigates back to the nest, and that navigation is checked by the unsaved-edits guard. The save had already cleared the dirty flag, but React had not re-rendered yet, so the guard still saw the document as dirty and opened the leave dialog — asking the user to save the edits it had just written, with the save button reading "Saved" behind it.

  A save is the answer to that question, so every save path now runs its follow-on navigation past the guard. Discard and "Save & leave" already did; the plain Save button was the one path that did not.

- 99c846e: Fix nest activity-feed totals on Postgres.

  `COUNT(*)` comes back from Postgres as a bigint, which `pg` hands to the app as a string, so the feed's totals concatenated instead of adding: a nest with 12 pending changes and 3 held writes reported 123 items. SQLite was unaffected (it returns a number), so this only ever showed on a Postgres-backed server.

  Each count is coerced with `Number()` before the arithmetic. The per-type `counts` object was already correct — only the summed `total` was wrong.

- c02f9a2: Held pushes now show when they expire. The pending list in a nest shows a countdown on each entry (for example "Expires in 6d"), and the review dialog shows the exact expiry time and explains that a push not confirmed by then is dropped.
- 32bd441: Reviewers can now read a held push before confirming it. In the review dialog, clicking a document shows its full content, a staged context.md can be expanded, and a summary counts how many documents are new and how many are updates. `GET /nests/:id/pending-pushes/:pid` now returns each manifest row's `content` and the push's `context_md`. The list endpoint is unchanged.
- 2f836fb: Fix "Always allow" doing nothing for pushes from PromptOwl. PromptOwl writes to a nest over MCP with a signed service ticket rather than an API key, so the held push carried no key to whitelist and every later push was held again. Confirming such a push with "Always allow" now whitelists that user's keyless agent writes (PromptOwl and signed-in MCP) on that nest, shown in the nest settings as "PromptOwl / signed-in session". The user's API keys are not affected and still need their own approval.

## 1.27.0

### Minor Changes

- 5e1f545: Hootie in the nest: a floating assistant on every page of the UI. It answers from what the person asking can read in the nest (the `/context` retrieval, run as the caller), streams the answer, cites the documents it used as chips that open them, follows the document you have open, and lets you `@tag` a colleague — which posts the exchange as a comment on that document and notifies them like any comment mention. `/` switches the nest. New `POST /nests/:id/chat` route (read tier, per-user rate limit), `HOOTIE_ENABLED` toggle in Settings → General (default on), answers with the server-wide Anthropic API key and says so when there isn't one. Model and model gateway URL (LiteLLM / PromptOwl) are superadmin settings too; the gateway URL also flows into agent runs, so one setting routes every model call.

  The Anthropic API key is checked against the provider when an admin saves it, so a key that does not work is refused at the box that sets it rather than surfacing later as a failed answer. When a model call does fail, the panel says what actually went wrong — out of credit, a rejected key, a rate limit, an overloaded model — instead of one generic line. Only the asker's own @mentions notify anyone: a name written by the model, echoed out of a retrieved document, reaches the comment but nobody's inbox. Without an API key the launcher is shown to admins only, who can act on it. The panel opens as a chat window in the corner rather than a full-height slide-over, so the page stays visible behind it.

- cf0a89a: Stored credentials are now encrypted at rest. The secret server settings (Anthropic API key, OIDC client secret, MCP signing secret, SMTP URL, Slack and Teams webhook URLs, the SES secret access key, the license key) and every value in a nest's Tool environment are stored AES-256-GCM encrypted instead of in the clear, so a row read in isolation — a log line, an export, one table's replica — is not the credential. Non-secret settings stay readable. The master key is generated on first use and kept in the database, so it survives redeploys and is shared by every instance with nothing to configure; set SECRETS_KEY in the deploy environment to supply your own and keep the key out of the database it protects. Values written before this are read back as plaintext and re-encrypted on their next save — nothing to migrate — and a value that cannot be decrypted is logged by name and treated as unset rather than failing the boot. Known exception: the license validation cache is still keyed by the license key.

### Patch Changes

- df4a8c4: In the Add with AI modal, Connect in the API key note is now a link that opens the nest's Connect dialog, where the key is minted.
- ab94585: Documents whose approved version can no longer be rebuilt (history damaged by an older import) no longer show up empty to readers. On the read that hits one, the approval moves to the newest published version that still rebuilds, credited to the server (system:approved-heal) rather than the original reviewer, and that version's history entry notes the move (Approved version moved from v3 to v4 — v3 could not be rebuilt). No version is created, the saved history is not rewritten, and a draft or pending version is never promoted. This covers the public reader, the document list, exports and MCP reads. If no newer published version rebuilds, nothing changes.
- e6025f5: The Nests dashboard opens on My nests again after you last used All, Organization or Public, so other organizations' nests are never the first screen. Narrow scopes (Owned, Shared, Synced, Unsynced) are still remembered.
- 5c47b52: A nest's description now shows on its Overview even before it has any documents, above the Add the first page actions, the same as on a nest with pages.
- a795fab: Add a Delete folder action in two more places. The nest Overview's folder rows now show a delete icon next to New document and Open in Documents, and the Documents tab's folder filter line shows Delete folder when the filtered folder holds no documents. Both open the same confirmation (or deletion request, for editors) the Documents tree already uses.
- 392861f: Import in a nest opens a centred dialog listing Files, Upload PDF and Whole vault, the same way New Document and Add with AI open, instead of a dropdown anchored to the header button. The Overview's Import files action opens the same dialog.
- 90949c6: Replace PDF now asks for an optional change note before you pick the file, and records it on the new version. Left blank, the version history keeps the default Replaced the PDF.
- a12c13f: Replacing a PDF shows the same centred upload card as an import, naming the file being uploaded, instead of only a spinner on the Replace PDF button.
- ab13414: Every oversized PDF upload now gets the same message, for example PDF too large (30.0 MB, max 25 MB), in the admin-configured MB. A file far over the limit used to hit the server's generic body cap and show a raw Request body too large error with byte counts.
- 5035c43: Uploading files into a nest shows a large, centred progress card naming the file (or file count) being uploaded, instead of a small muted spinner that was easy to miss during a slow PDF upload.
- 29a9eb8: A nest shared with you no longer appears in your Nests grid as viewable or editable while its invite is still pending. It shows only under Pending invites until you accept it.
- 3d99297: When a Server settings save is rejected, the offending field is marked in place with a red border and the server's reason underneath (for example an invalid Public base URL), not only in the banner at the top. The mark clears on the next edit.
- 72ab1b7: The Suggest everyone on this server and This server hosts several organizations toggles in Server settings now describe their behaviour as a short summary followed by separate Off, On and In either state points, instead of one dense paragraph each.

## 1.26.0

### Minor Changes

- 1de7850: Email can now be sent through AWS SES as well as SMTP. Server settings → Notifications → Email has an SMTP / AWS SES choice; SES takes a region and optional access keys (leave them empty to use the server's IAM role). Credentials are verified on save, the SES secret is write-only, and saving one provider clears the other's settings. New settings: `EMAIL_PROVIDER`, `SES_REGION`, `SES_ACCESS_KEY_ID`, `SES_SECRET_ACCESS_KEY`. `GET /admin/settings` now also returns `email_provider`, `ses_region`, `ses_access_key_id` and `ses_secret_access_key_set`.
- 1c96bd9: Only server admins can create nests by default. New `NEST_CREATION` setting (`admins` default, or `everyone`) gates `POST /nests`, folder import and the MCP `nest_create` tool with a `403` for anyone else, and `GET /health` reports it as `nest_creation`. Non-admins no longer see New Nest, Import Folder or Create First Nest; with no nests they see "You don't have access to any nests yet. Ask [admin] to share one." Set `NEST_CREATION=everyone`, or turn on Settings → General → Nest creation, to keep the old behaviour.
- 61d583c: Nest-scoped API keys are now isolated to their nest. A key minted with `nest_id` could previously mint itself an unscoped whole-account key (`POST /auth/keys`), rotate itself to user-level, delete other nests, search and list every nest, and — owned by an admin — reach `/admin/*` and teammate management. A new app-wide guard makes a nest key deny-by-default outside its nest: it reaches its own nest, `/mcp` and `/index` (filtered), and `GET /nests` / `/search` / `/stats` narrowed to its nest; everything else answers `403` with `code: "nest_scoped_key"`. Minting or rotating a key onto a nest now requires access to that nest (`404` otherwise), and key responses report `nest_id`. In the app, the API keys page shows each key's scope ("All your nests" / "Nest: <name>") and has a scope picker, and a nest's Connect dialog can mint a key for that nest only, shown with the nest's MCP URL. Sessions and user-level keys are unchanged.
- c8d328e: The Nests page shows a Pending invites card for nests shared with you that you haven't acted on yet. Accept opens the nest; Decline removes your own access to it. New endpoint `POST /me/nests/:nestId/leave` drops the caller's own collaborator row and settles the invite (`left: false` when the access came through a team or ownership).
- e214fe8: Per-nest branding for public reader sites.

  A nest owner or admin can now brand what readers see — the reader-mode docs site and the nest's `/p` published links: a **logo**, a **banner** (image and/or headline + subtext, shown on the home page), an **accent color** (links, the current page, buttons), a **header background color**, an optional **page tint**, a **site title**, **footer text + link**, and an optional **favicon**. Open it from the nest's **Reader** button → **Branding → Customize**; the dialog has a live preview.

  Colors are strict `#rgb` / `#rrggbb` and applied as CSS custom properties. Text on any color is picked automatically (black or white, whichever meets WCAG AA 4.5:1), and the accent used as link text is deepened until it reads at 4.5:1 on the page. Images are uploaded nest assets (PNG/JPG/GIF/WebP — SVG stays excluded) or `https://` image links.

  On `/p` the CSP is unchanged: uploaded images are inlined as `data:` images (already allowed); external https images are not shown there. HTML/artifact publishes are the author's own page and are not wrapped.

  `PATCH /nests/:id/branding` (owner / nest admin / server admin) replaces the branding; `null` or `{}` resets it. Hiding "Powered by ContextNest" / "Secured by PromptOwl" is server-admin only. `GET /nests/:id` returns the parsed `nest.branding` (null when unbranded). Nests with no branding render exactly as before; the server-wide `LOGO_URL` still brands the app shell and is the logo fallback for a branded reader.

### Patch Changes

- ae96a3c: Ask for confirmation before rotating an API key. Rotate on the API keys page and in the Connect dialog now opens a confirmation dialog that names the key and warns that the current key stops working immediately, instead of rotating on the first click. Revoke on the API keys page uses the same in-app confirmation dialog instead of the browser's native confirm popup.
- 770c138: Fix Board's "Columns by: Folder" labeling nested folders with only their leaf segment.

  A folder column's label shortened to its own name unless it collided with another folder of the same leaf name — so `no/such/folder` showed as just `folder`, dropping the hierarchy, and only actual leaf-name collisions ever grew back a distinguishing prefix. Folder column labels now always show the full folder path, matching the tooltip.

- 8fd23cf: Fix Board "Columns by: Folder" labels hiding the actual folder name for deeply nested paths.

  Showing the folder column's full path (see previous fix) solved ambiguous same-leaf-name folders, but for a path many subfolders deep the header's CSS truncation elides from the end — hiding the leaf, the one segment that actually names the folder, behind the ellipsis. Folder column labels now shorten from the front instead: a long path shows `…/parent/folder` rather than `folder-name-that-gets-cu…`, so the leaf stays visible while the tooltip and drag/drop key still carry the untouched full path.

- 5e39dbf: Fix the header breadcrumb overflowing the page for a nest with a very long, space-less name.

  A crumb's label only truncates once it's allowed to shrink below its text's own width — as a flex item it wasn't, so an unbreakable name rendered at full width, pushing the page past the viewport and leaving a horizontal scrollbar with blank space past the (now too-narrow) header divider. Crumb labels now shrink and ellipsize instead.

- 98bfe37: Fix removing a collaborator showing a native browser confirmation popup instead of the app's styled dialog.

  The native `window.confirm()` popup also displayed the deployment's internal Cloud Run URL in its header. Removing a collaborator now opens the same styled `AlertDialog` used elsewhere in the app; the remove action itself was unaffected.

- f893b4e: Show a success toast after removing a collaborator's access, so the admin gets confirmation the removal went through instead of the row just disappearing silently.
- 0553113: Warn about inbound links before deleting a document. Both delete confirmations (the editor menu and the Documents tab) now say how many documents link to this one, e.g. "1 document links to this — deleting it will break that link."
- d7298a9: Show the document creator's display name instead of their email in the document metadata ("Created by"). The email moves to the hover tooltip and is still shown when the person has no display name.
- e4ef5fd: Show a success toast after saving edits to an existing document. The save navigates back to the nest before the editor's "Saved" hint could be seen, so there was no confirmation the changes were stored. A save with no changes keeps its existing "no changes" message.
- 2822fcf: Show the document's "Created by" and "Collaborators" metadata on separate lines instead of one wrapping row joined by a dot.
- 691db10: Fix saving an existing document navigating to the Nest Overview page while the address bar kept the document's `?doc=<id>` URL.

  Clicking **Save** on an existing document reused the same "go back to the nest" continuation as creating a brand-new one, so every save moved the app view to Overview without touching the URL — leaving the breadcrumb and page out of sync with `?doc=<id>` until a reload reopened the editor. Saving an existing document now leaves the editor open on that document; only creating a new document still returns to the nest.

- 2934ae3: Fix dragging an unsupported file (SVG, PDF, .txt, ...) into the document editor: the "Drop to add an image or video" overlay is now skipped when the browser's drag-over MIME type identifies the file as unsupported, and dropping one now shows a toast naming the file and the accepted types instead of silently doing nothing.

  The drop overlay only checked whether the drag carried files at all, not whether any of them were an accepted image/video type, and `handleDrop` returned early for a rejected file without any feedback — worse, without calling `preventDefault()`, letting the browser fall back to navigating the tab to the dropped file.

- cef9513: Make deleting a folder clear, including empty ones. An empty folder now shows its delete action without a hover, the confirmation and toast no longer talk about deleting "0 documents", and an editor's deletion request on an empty folder is accepted instead of failing with "Folder not found".
- 8d305f0: The Teammate added window now says when the temporary password was already emailed, instead of always asking the admin to pass it on by hand. When PromptOwl sign-in is open to everyone, both that window and the invite email mention Sign in with PromptOwl using a PromptOwl account under the same email. `POST /auth/invite` returns two new fields, `emailed` and `promptowl_sign_in`. The same window warns "This person has no nests yet. Share one?" with a nest picker, so a new teammate doesn't land on an empty server.
- f472c4f: Invited users get a guided sign-in. Invite emails, and share emails to someone who hasn't signed in yet, link to the login page with `?invite=<email>`: the email is prefilled, a banner explains how to get in, the PromptOwl button reads "Continue with PromptOwl" and passes the invited email on to PromptOwl. Signing in with a PromptOwl account under a different email warns that nests shared with the invited address won't show. A failed password login explains the invite options instead of a bare "Invalid credentials", and the self-registration errors no longer point at a "Set your password" option that doesn't exist.
- 245ca28: Anyone added on someone else's behalf now gets a way to sign in. Sharing a nest, a document or a folder with a new email, adding them to a team, or assigning them as a steward (in the app or over MCP) creates their account with a real temporary password and emails it to them with a sign-in link — the same email a Teammates invite sends. Previously only the Teammates invite did this; the other paths created an account nobody could sign in to until an admin reset its password.
- 7be9b34: A single answer from PromptOwl's licensing service can no longer unlicense a working server.

  **Suspension now goes through the two-strike window it was designed for.** PromptOwl answers a suspended key with `valid: false` plus `suspended: true`. The server returned that `valid: false` as-is, so the license went invalid on the first strike. The 60s safety poll then saw valid → invalid and ran the full revocation, which logged every user out and deleted the stored key. The 1-hour confirmation window never got to run. A suspension flag now keeps the cached license: nothing changes during the window, and once the suspension is confirmed writes return 503 while reads keep working. A suspension never wipes sessions or deletes the key.

  **An explicit rejection is acted on only after three in a row.** Previously the first `valid: false` cleared the cache and dropped the server to unlicensed with no grace: every non-GET returned 503, including MCP. That was stricter than the treatment of an unreachable licensing service. Now a previously valid key keeps serving until PromptOwl rejects it three consecutive times (about 3 minutes at the 60s poll), and any valid answer resets the count. Installing a key (`POST /license/install`) still fails immediately when PromptOwl rejects it. CU-wdqcq01kh5.

- 274bea0: Fix inline text in angle brackets (e.g. `Array<string>`) being silently dropped when switching to the Rich editor, and in the read-only Preview.

  CommonMark treats any `<word>` as a raw HTML tag, not just real markup. Once parsed that way, an unrecognized tag name like `string` has no separate text of its own to fall back to, so the Rich editor's ProseMirror parser dropped it entirely and the read-only Preview's HTML-stripping erased it outright — in both cases permanently, since saving and reopening re-parsed the already corrupted text. Both pipelines now only treat a small allow-list of real HTML tags (the ones this app actually round-trips, like the color-mark `<span>`) as markup; anything else renders as the literal text it is.

- 04957b4: Fix the My Work sidebar badge overcounting relative to what the My Work page actually shows.

  `GET /me/work`'s `pagination.total` was the raw `getReviewQueue` count: every pending review in every nest the caller can _see_, regardless of who requested it or whether the caller can approve it. But `items`/`waiting` only ever surface a review that is the caller's own request or one they can actually approve — a viewer/editor's nest with someone else's pending review inflated `total` without that review ever appearing in either bucket. The approve-capability check was also only resolved for nests appearing in the current page of results instead of every nest the caller can see, so the undercount/overcount shifted depending on pagination. `pagination.total`'s review portion is now computed the same way `items`/`waiting` are: pending reviews in nests the caller can approve, plus the caller's own pending reviews elsewhere.

- ecaeb3f: Fix the My Work sidebar badge undercounting when a pending deletion or archive request is waiting.

  `GET /me/work`'s `pagination.total` came straight from the review queue's count, which only tallies pending reviews. Deletion and archive requests ride the same `items`/`waiting` buckets the My Work page renders, but were never folded into `total` — so a pending deletion/archive flag made the sidebar badge undercount by one per flag, and a hard refresh didn't fix it since the server was returning the wrong number, not a stale one. `total` now includes the deletion/archive rows actually shown.

- b254981: Separate archive and deletion requests from reviews in My Work. Reviews now list first under the "Select all N reviews" bar; requests follow under their own "N requests · approve or reject each one" header, since they are decided one at a time and never join the bulk action.
- 961cb06: Fix the nest header flashing the wrong Visibility and Reader Mode state on load.

  Opening a nest previously showed the **Private**/**Reader: Off** defaults for a moment before the real values arrived from the initial fetch, so a public nest with Reader Mode on would briefly look private with reader mode off. The visibility toggle/badge and the Reader Mode button in the nest header now stay hidden until the nest's first fetch resolves, instead of rendering their placeholder default state.

- 284f300: The nest Overview now reads like the public docs reader: the folder index on the reader's card surface with nav-style rows, the nest's description as its lede, the document / folder / governance counts as one summary line instead of a grid of stat cards, and Recently edited in a side card. An empty nest gets a proper start page (New document, Import files, Add with AI). At phone width the nest name no longer truncates to a letter, the Overview's actions fit on screen, and the app header no longer scrolls sideways.
- 0f57363: Hide "Move to folder" for PDF documents instead of offering an action the server always rejects.

  A pdf node's binary is bound to its id, so `src/nodes/service.ts`'s `moveNode` refuses every PDF move with "PDF documents can't be moved to another folder yet." The UI didn't know that: both the document editor's overflow menu and the documents-list row menu/drag-and-drop still offered Move on a PDF, walking the user through a dialog that could never succeed. Move is now withheld for PDF documents in both places (shared logic in `nodeTypeSupportsMove`); every other action is unaffected.

- 085d858: Fix the "Add a person" field's suggestion dropdown reopening with an empty query (listing every server account) after adding a collaborator by pressing Enter. The list now closes as soon as Enter submits the typed address, instead of staying open and re-querying once the field cleared.
- 4fed5f4: Fix the person picker opening its full suggestion list as soon as a dialog opens. The Assign Steward dialog focuses its email field on open, and the list opened on any focus, covering the Scope and Role fields. It now opens on click, typing or ArrowDown. Applies to the collaborator and team pickers too.
- 6235950: Fix folder names casing inconsistently between the authoring sidebar and Reader navigation.

  The authoring sidebar's `prettyFolder` title-cased every hyphen/underscore word (`fold-er-tab` → `Fold Er Tab`), while Reader's `humanize` only capitalized the first character of the whole slug (`Fold er tab`). Reader's `humanize` — used for its folder section labels and breadcrumbs — now title-cases each word the same way, so the same folder reads identically in both surfaces.

- 83b44b0: Re-inviting an existing email from Teammates no longer issues a new temporary password. `POST /auth/invite` now returns `409` for any existing user and leaves their credentials alone: "already a member" once they've signed in, or "already invited but hasn't signed in yet — use Reset password" otherwise. Previously a not-yet-signed-in user's first password was silently replaced.
- 93655c9: Fix a rejected Server settings save (e.g. an invalid PostHog project key) showing the same error twice, as a toast and in the inline banner. The error now shows once, in the inline banner, which also switches to the tab holding the rejected field.
- 1bacb00: Single sign-on is now fully documented. CONFIGURATION.md → Single sign-on (OIDC) is a complete admin guide: prerequisites, a settings reference (env var ↔ UI field ↔ default), step-by-step setup for Microsoft Entra ID, Google, Okta, Keycloak and any other OIDC provider, what happens to existing password accounts, invites, API keys, MCP clients and Agent SSO, offboarding, shared-deployment limits, and a troubleshooting table giving the cause and fix for every `sso_error` code. UI locations now match the Admin rail (Admin → Server settings → Single sign-on, Admin → Teammates). The in-app How it works page has a Single sign-on section for server admins.
- 1bbc356: Fix the "Teammate added" confirmation modal overflowing horizontally — the temporary password field and the "Pick a nest…" dropdown extended past the modal's edge and were clipped.

  The modal's content area is a CSS grid; the temporary-password `<code>` element was a flex item without `min-w-0`, so it kept its full unbroken-text width when computing the grid column's minimum size. That blew the shared column out past the dialog's max width, dragging every other field in the modal — including the nest picker — along with it. The `<code>` element now allows shrinking, so `break-all` can wrap it within the dialog like intended.

- 4b80dbe: Fix the Teammates page "Last active" ignoring web-app activity. It only read API-key usage, so someone working in the web app never moved it. It now takes the latest of API-key use and web-session activity.
- b29bd3c: Fix reloading (or directly opening) `/teams` showing the raw Teams API JSON instead of the Teams page.

  The client's Teams page URL is `/teams`, which collides with the top-level `GET /teams` API route — in-app navigation never re-requests it, but a hard reload or a bookmarked link issues a real `GET /teams`, which the API route answered first with `{"teams": [...]}` instead of the app shell. A guard ahead of the `/teams` route now serves the SPA shell for a real browser navigation (same document-navigation check the SPA catch-all already uses) and leaves the app's own API fetches untouched.

- 5e0cf09: `contextnest://` links are graph edges, and a selector's `hops` actually expands

  `POST /nests/:id/context` hop expansion and the ontology graph (`GET /nests/:id/graph`) only followed `[[wikilinks]]`. A node linked with the spec's own link form, `[text](contextnest://nodes/…)`, was never returned at any `hops`, and never drawn as an edge, while a `[[wikilink]]` at the same distance was. Both now follow `contextnest://` links, including pinned and anchored forms (`contextnest://nodes/foo@3#bar` links to `nodes/foo`). The target is matched by id only, so a dangling link draws nothing and can't attach to an unrelated node that happens to share its slug. Links quoted in inline code or fenced code blocks are ignored.

  An explicit engine `selector` now honours `hops` as documented. Before, the engine ran in full mode, which ignores `hops`, so only `[[Title]]` selector parts were ever expanded. `hops: 0` results are unchanged. A selector request that omits `hops` gets the documented default of 2, so linked neighbours now come back where they previously did not.

- 1d79e1e: Fix a YouTube/Vimeo (or uploaded video) URL placed right after an image losing its embedded player after save + reload.

  The editor's image node is configured as a top-level block so `![alt](url)` round-trips through markdown, but its serializer never closed its block — so the paragraph written immediately after an image (a bare video URL) had no blank line separating it from the image line. On reparse, CommonMark's lazy-continuation rule folded the two into one paragraph, so the video URL was no longer alone in its paragraph and Preview rendered it as a plain link instead of an embedded player. The image serializer now closes its block like every other block-level node does.

- 5f10d90: Fix pressing Backspace at the start of the paragraph right after an embedded video merging that paragraph into the video's URL, corrupting the link and destroying the player.

  The video player is a decoration over a plain paragraph whose text is the bare URL, so a Backspace at the start of the following paragraph hit ProseMirror's default `joinBackward` and appended the typed text straight onto the URL. The editor now redirects the first Backspace into the video paragraph instead of merging into it, leaving the video and its URL intact.

- 6c78c5b: Fix Backspace below an embedded video still corrupting its URL. The earlier fix moved the caret into the video's hidden URL text, so the next keystroke edited the URL and removed the player. Backspace at the start of the line below a video now selects the whole video (outlined), like an image; a second Backspace deletes it cleanly. An empty line below the video is removed first.
- 934caaa: Fix unresolved `[[…]]` links losing their broken-link styling in read-only views.

  The editor already styles an unresolved `[[Title]]` link differently (purple, dotted underline) from a resolved one (blue, solid), but the read-only renderer used by the "Preview" toggle, Comment mode, and the nest View mode rendered every link as resolved regardless of whether it actually pointed at a document. Both now resolve the target the same way the hover preview does and fall back to the broken-link style when it doesn't.

- 98a4b50: Fix the New Document form prefilling with the internal node id (`nodes/<id>`) instead of the wiki-link's human-readable title when clicking a broken `[[Title]]` link.

  Aliased wiki-links store `[[nodes/<id>|Title]]` — the internal node id as the target, the readable title as the display alias. Once the target document was deleted, the click handlers fell back to that raw target for the create/blocked title instead of the alias, leaking the internal id into the New Document form (and into the reviewer's "doesn't exist" message). Broken links now prefill with the link's display text.

## 1.25.0

### Minor Changes

- 34a6b6d: Server settings has a **Connecting agents** tab: verified setup steps for nine AI tools, all pointing at the one endpoint that reads across every nest a person can see.

  An operator who stands a nest server up gets asked "how do I wire this into <tool>?" by everyone on their team, and every tool spells it differently — a flag on `claude mcp add`, a TOML table for Codex, a YAML block for Hermes, a web form for ChatGPT, Grok and Claude. Nothing in the product answered that, so the answer lived in whatever someone could reconstruct.

  The new tab covers Claude (claude.ai and Desktop), ChatGPT, Grok, Perplexity, Claude Code, OpenAI Codex CLI, Hermes, Gemini CLI and Cursor, grouped by chat / command line / editors, with per-harness and copy-all buttons. Every one of them points at the server-level `/mcp` endpoint rather than a per-nest URL, so a person connects once and reads across the public nests plus whatever private nests they have access to — and nothing has to be redone when they are added to another nest.

  Two things the panel now says that nothing said before: a **user-level** key is required, because a key scoped to one nest narrows that same endpoint back down to that nest (`nestScope`, `src/auth/middleware.ts`) and looks exactly like the connect-once promise being broken; and each person should use their own key, because a shared key makes all of them the same user to this server. In open mode no credential is mentioned at all. Where a surface only drives an OAuth client and this server has no authorization server to offer it — Perplexity today — the panel says so plainly instead of printing steps that end in a failed connection.

  The text is a pure, unit-tested module (`ui/src/lib/agent-connect-docs.ts`), so the invariants are enforced rather than maintained by hand: no harness may render key material, none may render a per-nest URL, and open mode must drop every credential instruction.

  `PUBLIC_BASE_URL` is now validated when it is saved. It has to be a plain `http(s)` URL, with no whitespace, quotes or shell characters (`" ' \` \ $ ; | & < > ( ) { }`). Those were previously accepted — the setting was stored after nothing more than a trim — and this value is rendered straight into the snippets above, including a `bash`block and quoted strings in`config.toml`, `config.yaml`and`mcp.json` that people paste verbatim. An admin who set a hostile value could therefore have run commands on the machine of everyone who followed the setup instructions. The panel strips the same characters when it renders, so a value stored before this check cannot reach a snippet either; existing values are not rewritten.

- 4615fe8: `client` — caller attribution on every read and write.

  Every node write and every MCP tool call now accepts an optional `client` object naming the calling agent and its session, plus any custom scalar keys — create, edit, submit for review, approve, reject, revert, import (`POST /nests/import`, `POST /nests/unsynced/sync`) and bulk review on the REST side, every tool on the MCP side:

  ```jsonc
  {
    "title": "API Design",
    "content": "…",
    "client": { "agent": "claude-code", "session_id": "s-9f2" }
  }
  ```

  Submitting for review seals it into the engine's own version chain, since that is the entry a submission appends. Every other write that seals a version records it on that version, so version history — the REST list, `context_versions` (prose and structured payload alike), and the history panel in the UI — answers "which agent wrote v7, in which session". Every MCP tool call, and every REST call that accepts `client`, records it on the activity trace — which is where a call that seals no version is attributed: a read, and a rejection, which commits no content. The admin Activity Trace shows it under the caller it belongs to. `editedBy` is untouched and remains the authoritative authoring record.

  Everything about it is optional — the object and each field within it. No endpoint requires it, an unattributed call is a valid call, and a call carrying none stores nothing rather than an empty `{}`: "not attributed" and "attributed to nobody" are different claims.

  The server fills what the transport already knows under anything the caller sent, merged per key, so a caller that names its agent but no session keeps its agent and still gains a session id: `agent` from the API key's label, `session_id` from an `Mcp-Session-Id` header. `CONTEXTNEST_AGENT` / `CONTEXTNEST_SESSION_ID` override those; `CONTEXTNEST_NO_ATTRIBUTION=1` derives nothing, which matters because what is derived lands in an append-only history — consent has to be available before the first write, not after. Nothing is synthesized where the transport knows nothing: a placeholder session id would be indistinguishable from a real one.

  The field itself is the engine's: `clientField`, `clientMetadataSchema` and its bounds are imported from `@promptowl/contextnest-engine/api` and never restated here, so the CLI, the upstream MCP server and this edition all accept exactly the same `client`. This release therefore requires engine ≥2.6.0. Only the binding lives in this repo: what this server's transport can report about its caller, and how the block is stored on version rows and the activity trace.

  `client` is a label, not an identity claim: never authenticated, never used to authorize, and deliberately not an input to any hash chain, so histories recorded before the field existed keep verifying byte for byte. It is bounded (scalar values ≤512 chars, ≤16 custom keys) because an untrusted caller writes it into an append-only audit trail, and a near-miss on a reserved key (`sessionId`, `Agent`) is rejected rather than filed as a custom key — which would leave the write looking attributed while the slot readers check stays empty. It is distinct from `metadata`, which is frontmatter and describes the document rather than the call.

  Specified in `CONTEXT_NEST_SPEC.md` §9.4 upstream (PromptOwl/ContextNest#107); this is the Community Edition binding of it, over this server's own version rows and activity trace.

- a344cc5: New nest setting "Creators review their own documents" (`creator_is_reviewer`, off by default). In a governed nest, whoever creates a document becomes its reviewer steward and the first version publishes immediately; every later change — a teammate's or the creator's own — goes through review as usual, with separation of duties unchanged. Prime documents still start as drafts. Future creates only; nothing is stewarded retroactively.
- cd9b298: MCP writes behave the same on every nest, and match the engine catalog.

  - **`context_update` tags now replace the set** (the catalog's contract) instead of merging. Merging left no way to remove a tag over MCP. To add one, send the current tags plus the new one.
  - **Frontmatter pasted into `content` is refused** on `context_create` / `context_update`, with a message saying to pass tags/status as parameters. It used to be stored as a second, dead frontmatter block in the body.
  - **`context_move` returns `{ id, previous_id, title }` as structured data**, so `ctx move --vault <alias>` can read the result.
  - **One `/mcp` connection works for `ctx` across every nest.** The server-level tools now use the per-nest tool schemas plus a `nest` argument (the hand-kept copies had drifted, and undeclared keys were silently dropped). Reads that omit `nest` (`context_search`, `context_list`, `context_query`) return merged structured results, each hit tagged `nest: { id, name }`. Hits are interleaved round-robin across nests (search has no cross-nest relevance score), so a `limit` never fills up from the first nests alone. `context_overview` stays prose-only. `context_versions` is now served there too.
  - **`nest_index` returns the nests as structured data** alongside the markdown, which `ctx vault list` uses to list each nest as `<alias>/<nest>`.
  - **`/llms.txt`** documents registering the server once and addressing a nest as `--vault <alias>/<nest>`.
  - **`context_submit_review` takes `id`** on `/mcp` and no longer requires `title`, matching `context_versions`. A fan-out read that every nest rejects (a malformed selector, say) now returns that error instead of "No results found", and merged `list` / `search` cap their limits the way one nest does.

- 0cf46c2: Upload PDFs as governed `pdf` documents.

  `POST /nests/:id/nodes/pdf` (multipart `file`) turns a PDF into a document whose body is the PDF's extracted text — what agents read through `context_get`, which now also says `**Source file:** PDF, N pages` (and `no text layer` for a scan). The PDF itself is kept beside the document and bound to each version by sha256 (engine `context_import_pdf`, `@promptowl/contextnest-engine` 2.7). Uploads go through the same stewardship as any create or edit: a draft in a governed nest, a new version when the PDF is replaced. `GET /nests/:id/nodes/:nodeId/pdf` serves the binary through the node's read gate, so a public reader only ever gets the approved version's PDF.

  In the app: Import → "Upload PDF", or drop a `.pdf` on the vault. A PDF document shows the PDF in the browser's viewer above its extracted text (read-only), with Download and Replace PDF, and a warning when the PDF has no text layer. New setting `PDF_MAX_MB` (default 25).

- 5dc00db: Opening a nest to the Organization tier on a shared server now asks first — and says who it really reaches. Plus a "My nests" dashboard default.

  A nest's **Organization** visibility means every authenticated account on this deployment. On a self-hosted server that is your company, so the tier flipped in one click with the hint "everyone signed in here can read". On the PromptOwl-hosted service one server holds many unrelated customers, so the same click made a nest readable by every one of them — under a label that sounded like "my organization". Only **Public** confirmed.

  **A superadmin toggle names what the server is.** Settings → General → _This server hosts several organizations_ (`SHARED_DEPLOYMENT`, off by default, persisted like every other runtime setting, reported on `GET /health`). With it on, choosing Organization asks for the same acknowledgement Public does — and the server enforces it: `PATCH /nests/:id/visibility` to `org` without `acknowledge_public: true` returns `409 requires_acknowledgement`, so a client that bypasses the UI can't skip it either. The picker's hints and both dialogs then say the literal boundary: "every account on this server — other organizations included", and Public adds "including every account on this server". Off, nothing changes for a self-hosted install. Turning it on guards future changes only: nests already at Organization stay as they are until their admins narrow them — audit those first (the dashboard's _Organization_ scope lists every one).

  **The dialog shows what strangers will see.** Every confirmation — the visibility picker's and the nest header's publish toggle — displays the nest's description, since that and the name are all a reader discovering the nest gets, and offers to write one when it is empty. Optional; it never blocks the change.

  **Your nests first.** The dashboard opens on a new **My nests** scope (owned or shared with you) instead of everything you can read, so other people's org/public nests are a choice — _Organization_, _Public_ or _All nests_ in the same select — rather than the first screen. The choice is remembered per browser. `GET /nests` rows now carry `discovered: true` for nests reached through visibility alone, and **Shared with me** lists only nests somebody actually shared with you — a nest you can merely read because of its tier is no longer counted as one. A newcomer with nothing of their own sees "No nests of your own yet" with a _Browse all nests_ button, not "hidden by the current filter".

- cd2b02c: YouTube and Vimeo links play in place.

  Paste a YouTube or Vimeo URL on a line of its own and the document shows the video's player instead of a bare link — in the reader, version history, the artifact viewer and the editor (and its preview). The markdown on disk stays the plain URL, so agents, exports and the `/p` published pages see exactly what was written; published pages keep showing it as a link.

  Only a bare URL embeds: a titled link (`[Watch the demo](https://youtu.be/…)`) and a link inside a sentence stay links. Recognised: `youtube.com/watch?v=…`, `youtu.be/…`, `youtube.com/shorts/…`, `youtube.com/embed/…` (a `t=`/`start=` time is kept), `vimeo.com/<id>` (including unlisted `vimeo.com/<id>/<hash>`) and `player.vimeo.com/video/<id>`. Hosts are matched exactly — anything else, including look-alike domains, stays a link. YouTube plays from `youtube-nocookie.com`; the player runs in a sandboxed, lazy-loaded frame. For an unlisted Vimeo video, paste the share link that includes its hash (`vimeo.com/<id>/<hash>`) — without it Vimeo refuses to play the video.

  **Adding images and videos is obvious now.** The editor toolbar has a labelled **Image / video** button (icon-only on narrow screens) with two choices: _Upload image or video_ — with the accepted types and limits spelled out (PNG, JPG, GIF, WebP up to 10 MB · MP4, WebM up to 30 MB) — and _Embed YouTube or Vimeo link_, which checks the link and drops it in as its own line so the player shows (a link that isn't a YouTube/Vimeo video gets an inline error). Dragging a file over the editor shows "Drop to add an image or video"; pasting a screenshot or copied image uploads it the same way a drop does (before, a pasted image did nothing); and an empty document's placeholder mentions both. CSV / TSV import stays under the Upload button. None of this appears in a read-only, locked or preview document.

### Patch Changes

- 62cf2bc: An HTML artifact can be shared, published, linked, moved and deleted from its own page, the way a markdown document can.

  A markdown document's top bar has Share (the nest) and a ⋮ menu with Copy link, Move to folder, Share this document, Publish and Delete. An artifact — a slide deck, dashboard or infographic an agent emitted as HTML — opened in a viewer that had none of them: Preview / Annotate / Edit source, History, Reload, Turn into a document, Comments and Open in new tab. The server already published and granted access to artifacts exactly as it does documents; the buttons just weren't there, so sharing an artifact meant going back to the nest list and finding its row menu.

  The artifact page now carries the same visibility control, the same Share button and the same ⋮ menu, with the same gating — owners and admins share and publish, editors move and ask for deletion, viewers get Copy link, an archived nest withholds sharing — and a published artifact serves as HTML under the artifact sandbox as before. The two pages draw the menu from one list (`ui/src/lib/document-actions.ts`), so they can't drift apart again; that list is unit-tested for the role matrix.

## 1.24.0

### Minor Changes

- d367e2f: Account page. The account menu's single **Account** entry opens `/account`: your avatar initial, name (edit in place), email with the Admin badge, and password (opens the change dialog). It replaces the Change password menu item. Backed by `PATCH /auth/profile { name }` — trimmed, ≤ 80 characters, empty clears the name so the email shows.
- 4bf6f98: `POST /nests/:id/context` with a `prompt` returns the documents relevant to it, ranked — not the neighbourhood, and not the nest.

  **Bodies count.** The prompt compiler matched tokens against tag names and titles only, so a natural-language question ("how do I run a conflict check?") usually compiled to nothing and came back empty — which pushed callers into dumping the whole nest as a stand-in — or compiled to one weak title while the real answer sat in another document's body. Every document is now scored against the prompt (title hits weigh most, then tags, then body words), unioned with the compiled matches, and anything under half the top score is dropped as noise. A prompt that matches nothing — a greeting — returns `nodes: []`. `trace.compiled.fallback` is `"fulltext"` when body scoring alone produced the answer.

  **No hop noise by default.** A prompt used to inherit `hops: 2`, so every keyword match dragged in two hops of wikilink neighbours as full nodes, indistinguishable from the match — and a caller citing every node returned cited them all. The prompt path now defaults to `hops: 0`; pass `hops` to expand. Explicit `selector` requests keep their `hops: 2` default.

  **Per-node relevance.** On the prompt path each entry in `nodes` carries `score` (0–1) and `via` (`"title"`, `"tag"`, `"fulltext"`, or `"hop"` for a neighbour pulled in by an explicit `hops`). `nodes` and the `context` blocks are ordered by score. Additive: selector-path responses are unchanged.

  **The budget fills instead of stopping.** Budget-fitting used to stop at the first document that didn't fit, so one large document early in the list left the rest of `max_tokens` unused — a 38-document match could come back as one. A document that doesn't fit is now skipped and the next is tried; only when nothing fits at all does the best match go through oversized, so a non-empty result is never an empty answer. `GET /nests/:id/export?max_tokens=` fills the same way.

- 75f6147: The document page reads like a page, not a form.

  **An index beside the document.** Every nest you can see sits in a collapsible rail on the left, the current one opened into its views — Overview, Review queue (with its pending count), Board, Graph, Definitions, Workflows, gated the same way as the nest view switcher — and its folder → document tree with the open document highlighted, the same tree the nest's Documents tab shows. Moving between documents is one click; hide the rail and it stays hidden (per browser). On a phone the rail is a drawer.

  **One top bar.** Where you are (nest › folder, status) on the left; what you can do on the right: last-edited time, the nest's visibility — an owner or admin flips private / organization / public right there, with the same going-public acknowledgement as the Share dialog — Share, Comments, Compare, Submit for review, Save, and everything else in ⋮ (version history, markdown source, copy link, move, share this document, publish, discard draft, delete). The sticky footer and the Title / Tags / Content labels and boxes are gone: the title is the heading, tags are a quiet row under it, and the body is the page.

  **Click to write, select to format.** The body is prose until you click into it; the block toolbar appears with the caret and leaves with it, and highlighting text brings up the formatting bubble. The window scrolls, not a box inside the page.

  **Comments stay out of the way.** The comments rail starts closed instead of taking a third of the width to say "No comments yet", and opens from the top bar (with the open-thread count), for a deep link to a thread, on entering comment mode, or when you pin a comment to a selection. Its state is remembered per browser.

  **Fix: opening a document no longer says "Unsaved changes".** A document whose markdown didn't round-trip byte-for-byte through the editor — any document with a table — opened already dirty and wrote a spurious version on the first click-out. The editor normalising a freshly parsed table is no longer reported as an edit.

  **Turn into.** A document can now become an agent, skill, tool, table or hosted artifact after the fact — ⋮ → _Turn into…_ on the document page, and _Turn into a document_ on an artifact's page — where the type used to be fixed at creation. `PATCH /nests/:id/nodes/:nodeId` accepts `type` with the same gate as create; converting to a skill defaults its trigger from the title, and converting away from a runnable type drops its schedule.

  **The sidebar stays.** Leaving a document for the board, graph, review queue or definitions kept the index — it wraps every page inside a nest now, with the current view highlighted and Connect one row down, and the old tab strip only shows on phones or when the sidebar is hidden.

  **Definitions is just the table.** Rows edit in place (click one; Enter or Ctrl+Enter saves, Escape cancels), a new term is the last row, and the duplicate-term warning appears under the row you're on. No form above the table.

  On the dashboard the sidebar is the app's navigation — **Nests**, **My Work** and **My Drafts**, badges included — and each is its own page (`/`, `/my-work`, `/my-drafts`), so the tab strip above the nest grid is gone and a page can be bookmarked or shared. Each is its own component and chunk: opening `/` no longer fetches the inbox and drafts, and opening `/my-work` no longer fetches every nest — a page loads its own data when it opens, and the sidebar badges come from two one-row reads. Archived nests are a switch at the end of the Nests filter row instead of a fourth tab; the list, its filter/sort and restore are unchanged. Under a nest the sidebar keeps Overview and Review queue — with a badge when something is waiting — at the top, with Board · Graph · Definitions · Workflows folded under **Views** (remembered per browser, opened when you're on one of them).

  **Nest views have their own URLs.** Board, Graph, Definitions and Workflows are `/nest/<id>/board` … (the old `?view=` links still open), each its own page behind the same folder registry the dashboard uses. The header shows a breadcrumb — Home › nest › page, or the document's title — everywhere.

  **The nest page paints tab by tab.** Overview, Documents, Review, External Edits, Stewards and Collaborators each load their own data and show their own loader, so a slow disk scan for external edits no longer holds the whole page on one spinner. Each tab is its own chunk, loaded when first opened; so are the nest page, the editor and the settings pages.

  **External edits come from the database.** Staged external edits are recorded as they are staged (who, when, source, hashes) and the External Edits list and its badge read that table instead of walking every document in the vault — on a deep folder tree that walk was the slowest request on the page. Existing installs rebuild the table on the nest's next index refresh (migration 043). `GET /nests/:id/external-edits?count=1` returns the total only.

  **Fewer requests per page.** Opening a nest fetches its metadata once (it was four times), the sidebar tree loads one folder level at a time instead of the whole nest, comment counts load with the Documents tab rather than the Overview, and the Review-tab gate reads the comment feed only when nothing else already shows the tab. `/me/work` notification rows carry `nest_name`, so opening one needs no nest list.

  **Editing.** The toolbar is always visible in edit mode and sticks under the top bar; the Type control (Document · Artifact · Table · Agent · Skill · Tool) sits on the page for existing documents too — picking another type is "Turn into", with a one-step confirmation. Markdown source moved to the toolbar, Discard draft to the bottom bar beside Save. The artifact page shares the document page's layout: same top bar, padded column, and a comments rail that opens on demand.

  **Nest header.** Rename is a pencil beside the name; Import and New Document sit with New Folder on the tab row; a `+` on every sidebar folder creates a document there.

### Patch Changes

- 808d1d4: Archive requests in My Work use the same Approve / Reject buttons as review items. The two actions were a small outline button and a ghost link next to the green/red pair on review rows; both workflows now render the one shared pair.
- cfeb7b2: An archived nest hides the controls that could only fail. In the nest view: Connect, the Reader Mode switch, Activity trace, and Assign / Remove / Edit steward. In a document: the visibility dropdown becomes a read-only badge, and Share, Share this document and Publish are gone. Everything read-only — version history, copy link, compare, comments — stays.
- 56169a8: Sharing on an archived nest says it is archived. Opening a document's Share dialog in an archived nest showed the owner "Required permission: 'write', your permission: 'read'" — the archive cap in a permission's clothing — and offered a form that could only fail. Refusals on an archived nest now name the archive, and the dialog shows an archived notice with the add and remove controls gone; the existing roster stays visible for reference.
- 960b5cd: An archived nest still shows who its documents are shared with. The archive cap dropped the owner to read-only, which also locked them out of the sharing roster, so the Share dialog opened empty. Owners and admins can read the roster of an archived nest again; sharing and unsharing stay refused until the nest is restored.
- 9126dd0: An archived nest's owner is no longer told they cannot manage stewards. The steward gate read the archive-capped permission, so the owner (and the server admin) saw "You don't have permission to manage stewards" on their own archived nest. Standing is unchanged by archiving: the steward roster and the activity trace stay readable, and a change is refused as "This nest is archived".
- 4e5dfdd: Community sites say Enabled / Disabled instead of Active / Inactive. The badge only ever reflected the admin switch — the server never contacts a site (SSO tickets are verified locally with the shared secret), so "Active" implied a reachability it could not know. The switch's tooltip says the same.
- 3f32d34: `contextnest://` links in a document open like wiki links. A bare `contextnest://nodes/gtm/deals` in the text, or a `[label](contextnest://nodes/…)` link, now renders as a link to that page in the reader and the document view — click opens it, hover previews it. A `@checkpoint` pin or `#anchor` on the URI is ignored for resolution; tag, search and folder URIs have no page to open and stay plain text.
- 2ddfb74: Coverage Gaps no longer reports "Every category has a steward" for a nest with no categories. With nothing tagged there is no coverage to evaluate, so the row now says "No categories yet" (or "No categories or stewards yet" when the nest has no stewards either) instead of a clean bill of health.
- d18c3d6: Every nest now has its own URL: `/nest/<id>`.

  Until now a nest — public or private — was only reachable as `/?nest=<id>`, a query-string deep link into the app shell, so there was nothing clean to share, embed, or bookmark. The app now writes the path form for every nest-scoped view (documents, graph, workflows, board, trace keep their `?doc=` / `?view=` / `?tab=` parameters after it), and the document "Copy link" action produces it too. Old `?nest=<id>` links and the links in notification emails keep working: they resolve the same way and are rewritten to the path form on load.

- d367e2f: The document meta row separates creator and collaborators — `Created by <author> · Collaborators: <chips> N` — instead of running email, chips and count together. Adding a tag now confirms with a toast that names the tag and reminds that Save persists it. The comments rail header stays on one line so the Comment mode switch no longer sits below a wrapped label.
- 8244e5e: Document and nest page polish. The app header's breadcrumb row stays pinned while a page scrolls, with the document and artifact toolbars sitting flush under it. A document's outline moves from a card above the body to the right rail, giving way to Comments when they are opened. The comments rail has more room and a header rule; related-document lists separate titles with a dot. The nest Overview waits for the document tree before it can say "No documents yet". Artifacts stored as markdown or plain text keep their line breaks in Annotate and render as formatted markdown in Preview.
- 263665a: Three folder fixes in the nest view.

  **New Document lands in the folder you're looking at.** With the Documents tab scoped to a folder, the header's New Document button always filed the document under the nest root. It now defaults to that folder; the editor's folder picker still lets you change it.

  **Folder names keep their casing in the New Document picker.** The create-form breadcrumb and subfolder list rendered the raw storage slug (`a`) while every other surface showed `A`. They now use the same display name.

  **Empty folders show on the Overview.** The Contents card hid the folder tree until the nest had at least one document, so folders created first were invisible even though the folder count had moved.

- f571fd9: The Graph tab only offers layer toggles that have something to toggle. A nest with no stewards no longer shows a Stewardship switch or legend row, and the same goes for Categories and Links; Structure is always there.
- b3218ad: How it works is now a page-by-page tour of the app (nests, documents, review, views, workspace, admin) instead of a workflow-plane manual; the Docs page frames the agent manual for people and points them at How it works; /llms.txt covers folders, tables, versions, comments, the /me inbox and the full per-nest MCP toolset.
- 06d746f: Server Settings rejects a malformed product analytics key and says why. The PostHog key field saved any string, so a typo silently turned analytics on with a key that could never send an event. A key must now look like a PostHog project API key (`phc_` plus a long run of letters and digits); the inline message names the rule that failed — wrong prefix, stray characters, or too short — and nothing is written. Clearing the field still turns analytics off.
- 3f13e09: "Preview as reader" for nests with Reader Mode on. Owners and editors always saw the authoring view, so checking what visitors get meant a logged-out browser. The Reader Mode dialog now has a Preview as reader button that shows the visitor-facing reader in place — approved documents and approved text only, exactly as a visitor sees them — with an Exit preview bar to return to the authoring view. Rights are unchanged while previewing.
- c0a0911: Reader Mode shows the whole nest on first load. The public reader fetched only the root level and the first top-level folder, so every other folder sat collapsed until a visitor clicked it, and a home page that lived in a later folder never resolved — the reader opened empty. It now reads the nest's document list in one metadata-only request, lists every folder expanded, and opens the designated home page wherever it lives.
- fe47446: Reader Mode is laid out as three cards that scroll on their own. The contents, article and "On this page" panels fill the window below the header and each scrolls internally, so the page never scrolls as a whole; the nest name heads the contents as a proper heading with a search box under it; the outline lists every heading of the open page, indented by level, exactly as the editor's outline does; Previous / Next are proper buttons after the article; and long nest, page and folder names truncate with a tooltip instead of stretching the layout.
- 04bc5b3: Reader Mode's contents panel has a search box. Type part of a page title or a tag (with or without the `#`) and the tree gives way to the matching pages with their folder; clear it to get the tree back.
- c0a2e6b: Reader Mode's contents and "On this page" columns share one height. Each column sized to its own content, so the hairlines framing the article ended at different points on every page. Both now take the same viewport-based height and scroll internally.
- 9b9b250: "Request archive" shows its own spinner. In the nest removal dialog, pressing Request archive spun the Request deletion button instead — the dialog had one busy flag and always drew the spinner on the primary action. The spinner now follows the button that was pressed.
- d367e2f: The document sidebar filters nests by name. The rail listed every nest flat with no way to narrow it; a small filter above the list (shown when there is more than one nest) does what the dashboard's filter already did. The current nest is never filtered out.
- 68eb09b: UI neutrals move from warm stone to zinc so the sidebar and cards sit in the same family as the navy primary; both sidebar rails (app pages and a nest's views and tree) share one row style — same text size, icon size, height and spacing — and idle rows read darker.
- 283b90d: Wiki links inserted from the editor carry the document's full path. The `[[` picker and the link dialog wrote `[[nodes/<slug>|Title]]` with the folder dropped, so a link to a page inside a folder pointed at a path that did not exist and only resolved by luck of the slug. They now write the full node id; existing short links still open through the slug fallback.

## 1.23.0

### Minor Changes

- 0976b51: An agent can answer a comment, not just read one.

  **Comment writes over MCP.** `context_comment` leaves a comment on a document — a new thread, or a reply into an existing one when given a thread id from `context_comments` — and `context_resolve_comment` marks a thread resolved or reopens it, recording who did it. They write to the same threads the web UI's comments panel shows, and carry the same side effects a comment left in the UI does: the person you `@`-mention is notified, and an artifact's derived `— Annotations` projection stays current. Commenting is read-tier, here as in the REST API, so a reviewer who can see a document can comment on it.

  **Comments are readable from the cross-nest endpoint.** A client connected to the server-level MCP endpoint asking for a document's comments used to get `Tool context_comments not found` — for every node type. It's now declared there like the other read tools, nest-parameterised. (Writes stay on the per-nest endpoint.)

  **A collaborator can read comments on their own unapproved draft.** `context_comments` used to gate on the same "no approved version → invisible to AI" rule as `context_get`/`context_export`, so a document with no approved version refused its comments to everyone, including the collaborator or steward who wrote it and can already see it in the UI. It now gates on per-node read access instead (`canReadNode`), matching the UI: a collaborator or steward who can read the node reads its threads even pre-approval, while a public reader — who couldn't see the draft either way — stays blocked until approval.

  **A thread's replies keep their order.** Comment timestamps were stored to the second, with a random UUID as the tiebreaker, so two replies posted inside the same second came back in arbitrary order — in the thread and in the projection an agent reads. They're now stored to the millisecond. Existing comments are untouched and still sort correctly against new ones.

- a71498b: Tag people in comments, and stop retyping addresses to add them.

  **`@mentions` work in comments.** The comment box gets the same `@` autocomplete the document editor has, listing everyone who can reach the nest, and a posted comment's mentions are styled — resolved names as live references, a name matching nobody drawn as unresolved, so a typo can't pass for a delivered mention. The roster read behind it is read-tier (commenting is), so a read-only reviewer's picker works too; it stays members-only, so a nest that is public or org-visible still doesn't hand its member list to a passing reader.

  **A tagged person actually hears about it.** Tagging someone in a comment now drops a row in their queue that links to the document, posts to the configured Slack/Teams/webhook connector, and emails them directly when SMTP is set up. Previously a comment mention notified nobody: the fan-out was wired to document saves only. Mentions in a document body reach the same channels — they used to be inbox-only. One write notifies at most 25 people, and one person can cause at most 50 outbound deliveries per nest per five minutes, so neither a comment naming a whole roster nor a stream of them can be used as an amplifier. Past the limit the comment still posts and the queue row still lands — only the email and channel message are skipped. The author is never notified about their own mention, an unresolvable name notifies nobody, and someone who can't open the document is skipped — a mention can't disclose a title. A mention in a comment on a hosted artifact now points at the artifact rather than at its derived annotations projection, and fires once instead of twice.

  **The suggestions are scoped, with a toggle for servers that are one company.** By default the add-a-person fields only suggest people the inviter already shares a nest or team with — a server can host several unrelated organisations, and a full directory would show them each other's email addresses. An operator whose user table is their own staff can turn on **Settings → General → People directory → "Suggest everyone on this server"** (`PEOPLE_SUGGEST_ALL_USERS`) and get the whole directory. Neither setting changes who can be invited: an address that appears in no list is still valid to type.

  **Adding people and teams autocompletes.** The add-a-person fields (nest collaborators, stewards, team members) suggest people you already work with — anyone on a nest or team you share — while still accepting a brand-new address, so inviting someone without an account works exactly as before. Team pickers (share a team onto a nest, add a team from the collaborator panel) are searchable instead of a flat dropdown.

  With that toggle on, the `@` pickers (comment box and document editor) offer the whole directory too, and tagging someone who isn't on the nest adds them as a **read** collaborator before notifying — so the mention is an invite, not a dead tag. Only a write+ author can invite this way: a read-only reviewer's mention of an outsider still reaches nobody.

  Per-nest connectors can now subscribe to the `mention` event (alongside the review and run events), and the channel delivery budget is only charged when a connector would actually post that kind.

- 3b39d4f: Manage multiple official community site SSO connections from Server Settings, instead of just one.

  Server admins previously configured a single official community site for one-click SSO auto-login via the `OFFICIAL_COMMUNITY_SSO_SECRET`/`PUBLIC_BASE_URL` env-var pair. **Settings → Community sites** now lets an admin add, edit, enable/disable, and remove any number of sites, each with its own name, URL, and secret (`GET/POST/PATCH/DELETE /admin/community-sites`, server-admin only — see `API.md`). `GET /auth/sso` tries an incoming ticket's signature against every active site's secret and validates its audience against this deployment's own `PUBLIC_BASE_URL` (a site's URL is a display/uniqueness field, not an audience value), so a ticket minted for a different deployment can't be replayed here.

  The legacy env-var pair still works as an implicit extra site, so existing single-site deployments are unaffected — nothing to migrate.

### Patch Changes

- 43fcdef: Fix a stuck organization-visibility toggle and close UI gaps around archived nests.

  The header's quick visibility toggle could take a private nest to organization or public, but couldn't walk an organization nest back to private — it only offered escalation to public. It now routes an organization-visibility nest to the Collaborators tab, where all three tiers (private/organization/public) are available.

  Archived nests are read-only everywhere writes are gated on `deriveNestCaps`/`resolveEditorAccess`, not just on the nest and document list: the Board's new-folder input and drag-to-move, the Definitions page's add/edit/delete term UI, and the document editor's Save/Submit/Discard/Revert and delete controls all now stay hidden on an archived nest regardless of how it was reached (dashboard, deep link, wiki link, or a page refresh). The Archived tab itself now sorts by archive date instead of creation date, and opening a nest from that tab correctly reflects an anon-owned nest for a caretaker admin.

  Server-side enforcement (an archived nest 403s any non-GET) was already correct; this closes the remaining UI-side gaps so the affordances never appear in the first place.

  Public Docs Reader Mode also rendered empty for any nest whose documents live under a subfolder (the common docs-site shape): the reader only ever showed the root level fetched on mount, with no way to expand into a subfolder. NestView now eagerly fetches the nest's first top-level folder alongside root when reader mode is on, and Reader Mode's folder rows fetch their own level on click, reusing the same lazy per-folder fetch the Documents tab already relies on.

  Two further Reader Mode fixes: the home/overview pane no longer duplicates the center pane when the reader is already viewing the home document itself (it falls back to the Contents table instead), and the left folder list and Contents fallback now cap their height and scroll internally — matching the document viewer's existing behavior — so a long list no longer misaligns the three panes or forces the whole page to scroll.

  Three more Reader Mode fixes: navigating to any document left no way back to the overview/home doc — the center pane now shows a "Back to Overview" link whenever the reader is away from the home node. A folder in the left pane, once opened, could never be collapsed back, permanently eating vertical space — folder rows are now a collapse/expand toggle (defaulting open) with a chevron indicator. And the left folder list, center document, and right overview/contents panes now all share the same min/max height so the three columns line up instead of drifting out of alignment.

  Fixed one more Reader Mode issue: every known folder's chevron defaulted to the "expanded" (down) icon even when its documents hadn't been fetched yet, so unopened folders looked open but showed nothing underneath. A folder's row now only defaults to expanded once its docs are actually loaded (root and the eager first-level folder); every other known folder defaults collapsed until clicked, so the icon always matches what's on screen.

  Public Docs Reader Mode could previously only be turned on by the server (super) admin — a nest's own owner had no way to enable it for their own nest without asking an operator. `PATCH /nests/:id/reader-mode` and the "Reader: On/Off" button now also accept the nest's owner or an admin collaborator, on top of the server admin (who keeps access on every nest, same as before). A write or read collaborator, and anonymous visitors, remain refused.

  Fixed a bug in the "My Work" Notifications panel where it always showed only the first 8 of the up to 50 unread notifications the server already fetches, with no way to reach the rest — clearing one of the visible 8 just pulled the 9th into its place, so the panel silently stayed capped at 8 forever. The panel now shows a "Show all (N)" toggle whenever there are more than 8, expanding to the full fetched list in a scrollable strip; "Show less" collapses it back to the compact 8-row preview.

  Opening a notification (not just the per-row dismiss button) now marks it read too, so it drops out of the panel's unread-only list instead of staying there after being clicked — matching the dismiss button's behavior via a shared `dismissNotification` helper. The mark-read call already refreshes the cached `/me/work` read for any other consumer subscribed to it, so the notification stays gone after a refetch, not just in the local list.

  Fixed the Documents tab's "Tags" and "Recently edited" facet bars showing stale, unfiltered data: they were always computed from the nest-wide census, so applying a status/type/author/date/search/tag filter narrowed the document list below them without touching the facets above it. Both now derive from the same filtered list the document list itself renders, so they narrow together — down to hidden when a filter matches nothing. The Overview tab's own "Recently edited" card is intentionally unaffected, since it has no filter of its own and is meant to summarize the whole nest.

  Fixed the owner/admin notification for a pending **Request archive** ask, which still said the nest was "flagged for deletion" — deletion wording left over from the shared code path a `nest_archive` request rides. The `/me/work` inbox row (and the underlying Slack/webhook connector message) now says the nest "was requested to be archived by <user>", matching the archive terminology already used elsewhere in this flow (the queue badge, the verdict notification once the request is honored). A real node/folder deletion request is unaffected — it still reads "flagged for deletion".

  An editor could already ask for a nest to be archived or deleted from NestView's overflow menu, but the same option was missing from the Dashboard's nest cards — an editor without NestView open had no way to raise the request at all. The card grid's bin icon now does double duty for a caller who isn't allowed to delete outright (an editor, or a non-owner nest admin): instead of deleting, it opens the same "request archive or deletion" dialog NestView offers, posting to the same endpoint. A caller who can already delete outright still gets the direct delete confirm, unchanged.

  Fixed two more bugs in the archive-request flow QA found while re-testing: declining a pending `nest_archive` request told the requester "delete request rejected" — the reject verdict never made the same archive/deletion split the request and approve verdicts already made, so an archive ask that was turned down read as a deletion. It now says "Your archive request ... was rejected". Separately, the original "was requested to be archived" notification stayed unread in every admin's inbox forever, even after the request had been resolved (approved or declined) — it now gets marked read for everyone the moment the request is resolved, instead of only when someone happens to click it directly.

- 6bc359e: Fix Board tag-column casing, a stuck Board add-column input, slow Board loads, raw-email mentions, a silent rename-cancel, missing Archived tab controls, and run-on validation/status messages.

  The Board's **Columns by = Tag** column headers applied CSS `text-transform: capitalize` unconditionally, so a lowercase tag like `annotations` showed as `Annotations` in the header while the card's tag chip stayed lowercase. Tag headers now render the tag value verbatim, matching the chip; Folder and Status headers are unchanged.

  The Board's add-column input is shared between Folder and Tag mode. An unsubmitted value typed in one mode (entered but not confirmed with Add) used to carry over when switching **Columns by**, showing a tag string in the folder input or vice versa. Switching dimensions now clears the input.

  The Board's node fetch asked for every document's full body (`content=1`), which forces a vault crawl on every load and refresh — expensive on a large nest, and wasted, since the Board only buckets nodes by tag/folder/status and never reads a body. It already covered the whole nest (tag columns were never scoped to a folder), so this was a pure loading-time fix: the Board now fetches a metadata-only, body-free listing served straight from the node index, same source the document tree already uses.

  An `@mention` picked from the `@` autocomplete saved as `@user@example.com`, which the read-only document viewer had no handling for — `remark-gfm`'s email autolink turned the domain half into a `mailto:` link, leaving the mention's `@` as a bare character next to a clickable full address. Mentions now render as a single `@name` chip, matching the live editor's styling, with no link and no exposed email. The live editor itself had the same leak: its mention decoration only added a CSS class to the raw text, so the full email stayed visible while editing even though the read view was fixed. It now hides the `@domain` remainder the same way `[[WikiLink]]` brackets are hidden today, showing just `@localpart` in both places.

  Pressing Escape during an inline nest rename reverted the title on screen but still saved the edited name underneath: the revert was a batched `setState` that hadn't applied yet when the input's own synchronous `blur()` fired the pending save. Escape now cancels the save along with the visual revert, so the original name stays persisted.

  The Archived tab was a flat list with no way to search or sort, unlike the live Nests tab. It now offers a name filter and a "Date archived / Name" sort, shown once there are more than 5 archived nests, matching the live tab's own threshold and affordances.

  The workflow-cycle rejection message ("These steps loop back on each other: ... A flow can't return to a step it already ran.") and the Version History "Never published" hint each ran the specific result and the general explanation together as one sentence. Both now put a line break between them for easier scanning; no wording changed.

  The Board's **Columns by = Tag** view rendered zero columns on a nest with many tags: the tag board is user-curatable (adding/removing a column persists an explicit, exhaustive `columnOrder`), but a nest nobody had curated yet had no saved `columnOrder` at all, and an empty/undefined order was being treated as "curated to nothing" — so every tag in the nest was there in the data but none of it had a column to land in. A fresh tag board (no saved `columnOrder` yet) now auto-populates a column for every tag actually present, exactly like Folder and Status already do; it only switches to the curated, exhaustive-list behavior the moment the user adds, removes, or reorders a column, which is unchanged and keeps any already-curated board exactly as it was.

  The `\n\n` added to the workflow-cycle rejection message split the string, but the message is displayed inside a plain `<div>`/`{error}` text node in `WorkflowsView.tsx`, and the browser's default `white-space: normal` collapses newline characters like any other whitespace — so the two sentences still rendered on one line despite the source string having a line break. The two error containers that can show this message (the Edges tab's inline error, and the workflow canvas's connect/save error) now add `whitespace-pre-line`, which preserves `\n` as a line break while still collapsing ordinary runs of spaces/tabs, so the existing `\n\n` in the message now actually renders as a blank line between the cycle path and the explanation.

  The workflow-cycle rejection message's `\n\n` was later collapsed back down to a single `\n` in `edge-routes.ts`/`flow-graph.ts`, which silently undid the line-break fix above (the `whitespace-pre-line` CSS had nothing to split on) and left `test/edges.test.ts`/`test/edge-types.test.ts` asserting a `\n\n` the source no longer produced. Restored the double newline in all three throw sites so the rendered line break and the tests both match the source again. Also added `aria-hidden="true"` to the live editor's hidden `@domain` decoration so the masked part of an email mention is skipped by assistive tech, not just visually hidden.

- e190cb6: The Connect dialog's client tabs stopped asking for two copies where one would do, and stopped showing two different clients the same block.

  **MCP tab is one paste again.** It used to show the endpoint and the `Authorization` header as two separate snippets, each with its own Copy button — a user had to copy both and hand-splice them into their client's config. They're now one `mcpServers` JSON stanza with a single Copy button, the same shape Cursor and VS Code already expect.

  **Claude tab and MCP tab no longer look identical.** Merging the MCP tab into one JSON block gave it the same `{ "mcpServers": { ... } }` envelope the Claude tab already used, so the two read as the same content pasted twice, even though they target different transports — Claude Desktop only speaks stdio and bridges through `mcp-remote`, while the MCP tab is direct Streamable HTTP for clients that support it natively. Each snippet is now labelled with the client it's actually for.

  **Claude Code gets a one-shot command instead of a file to edit.** The Claude tab only ever showed Claude Desktop's `claude_desktop_config.json`, hand-edited and bridged through `mcp-remote` — but Claude Code (the CLI) registers and persists an MCP server itself, with no file to open. The tab now leads with `claude mcp add --transport http <nest> <url> --header "..."` as the primary path; the file-based Claude Desktop config stays below it as a clearly separate option for the GUI app, which has no CLI.

  Key generation is unchanged — still a separate step on the API Keys page, not inlined into the modal, since an account can hold multiple keys and there's no single one to pre-fill here.

- b86acc1: Fix a nest's document count drifting above the number of files it holds.

  Commenting on an artifact creates the derived `— Annotations` node that carries the feedback into the context path. Every listing hides it — that is the point — but three counts didn't: the dashboard card, the dashboard's running total, and the document count MCP's `nest_index` reports to an agent all counted it as a file. So a nest read one document high per commented artifact, and the gap never closed, which looks exactly like a stale cache.

  The exclusion is also case-correct and consistent across backends. SQLite's `LIKE` folds ASCII case and ignores collation, Postgres's doesn't — so a document imported from a file named `Deck--Annotations.md` (imports keep a file's case in its id) was dropped from the count on SQLite and kept on Postgres. It is a real document either way, and now counts on both.

  The card's "recent activity" still reflects a comment — a comment is activity on the nest, even though it isn't a file. A document a person actually titled something ending in "Annotations" is still a file and still counts.

## 1.22.0

### Minor Changes

- 2bc8689: My Drafts can submit a selection for review in bulk, alongside the existing bulk Discard. The submit dialog covers one draft or many, and a batch where some submissions fail reports both what landed and what didn't.
- 1c1071e: Add the `org` nest visibility tier — readable by everyone signed in to this deployment.

  **The missing middle.** Nest visibility was `private` or `public`, so sharing a nest company-wide meant adding every person as a collaborator or opening it to the internet. `org` is the tier in between: any authenticated user of this deployment can read it; anonymous callers still get nothing. Community has no tenant model and teams are a group you _attach_ to a nest rather than an org boundary — a self-hosted install already IS one organization, so deployment membership is the boundary. `PATCH /nests/:id/visibility` accepts `org`, and unlike `public` it needs no `acknowledge_public`: it crosses no organizational boundary. Like public readers, org readers see approved content only.

  **Discovery follows access.** An org nest joins the readable union and the discovery listing for an authenticated caller, and neither for anon — an org nest nobody could find would be reachable only by a passed-around link, which is not what "available to the organization" means.

  **The migration rebuilds `nests`, carefully.** SQLite cannot alter a CHECK constraint in place, and `nests` is the most-referenced table in the schema: 27 tables point at `nests(id)`, every one `ON DELETE CASCADE`, on a connection that runs `foreign_keys = ON`. A plain `DROP TABLE` would take every node-index row, version, steward, grant and run with it — verified, not theorised: with the pragma left on, a control run deleted every child row. So `041_nest_visibility_org` toggles `foreign_keys` **outside** the transaction (the pragma is a no-op inside one), derives the replacement table from the live schema rather than a hardcoded column list (other branches add columns to `nests`, and a stale list drops them silently), and refuses to record itself unless `PRAGMA foreign_key_check` comes back clean. Postgres needs none of it — its constraint swap is catalogue-only.

  **The UI can set the tier, not just report it.** The visibility control (Collaborators tab and Share dialog) is now a three-way select — Private / Organization / Public — with the acknowledgement dialog still guarding the `public` choice alone. The nest header keeps its two-state shortcut for the common private ↔ public flip, and every surface that showed a visibility label — header badge for viewers, dashboard card badge, dashboard access filter — now knows the third value. Previously anything that was not literally `public` rendered as "Private — only people added below can see this nest," which for an org nest told the owner the opposite of the truth.

- 2bc8689: Optional PostHog product analytics, off by default. Set `POSTHOG_KEY` / `POSTHOG_HOST` by environment or from Settings → Advanced to point an instance at your own project; the browser only receives the key while `TELEMETRY_ENABLED` is on, so that switch still governs everything the server sends outward. posthog-js loads only when a key is configured.

### Patch Changes

- 1105713: Fix archive request copy: an archive request no longer reads as a deletion in My Work — it shows an ARCHIVE badge, an Approve action, and an archive confirmation instead of "Delete document".
- c857fe1: A partly-failed bulk submit for review now retries only the drafts that failed. The dialog previously kept the full original selection, so a retry resubmitted documents already in review and reported them as failures.
- 2bc8689: Clearer document and folder messaging: Version History no longer says saving publishes a draft (Submit for review does), the tag input says a tag was "adjusted" rather than "simplified", and the folder-creation toast names the folder the way the Contents tree does. An unresolvable `?nest=` link now renders inside the app shell, with the header and navigation still in reach, instead of a bare full-page error.
- 2fb9242: Give the agent setup prompt failure branches, so a first read that fails is recoverable instead of terminal.

  Copy the "Set up an agent" prompt into a coding agent and, if anything goes wrong, it used to have one instruction: stop. That is the wrong answer on an unlicensed server, where the documented first call is blocked but the nest is still perfectly readable — and it is the wrong answer in a sandbox whose network policy blocks the host, where retrying can never help.

  The prompt now branches on what actually came back. **503** means the server has no licence, so it points at `GET /export?format=markdown`, which is not gated and returns every document with its text in one call. **401** means the key is wrong or was never expanded from the environment. **403** distinguishes the server refusing you — usually a key scoped to another nest, which you can fix — from a gateway refusing on your behalf, which you cannot. **No response at all** means the environment cannot reach the host, so the answer is a connector your client dials server-side rather than another attempt.

  Three smaller corrections come with it. The key is now located (`CONTEXTNEST_API_KEY`) rather than merely requested, since the old copy asked the agent to ask for it while forbidding it in chat and naming no other channel. Write capability is stated only where it is true — on an unlicensed server writes are blocked along with everything else non-GET, and claiming otherwise made agents distrust the rest of the brief. And the prompt no longer tells agents to assume a `nodes/` id prefix, which exists on nests created in the app and not on imported ones; it says to reuse the id exactly as the server returned it.

- 2bc8689: Browser Back can no longer slip past the editor's unsaved-changes prompt: repeated presses are matched by the guard, and a second Back keeps the dialog already being answered instead of replacing it.
- 2bc8689: Workflow cycle errors read in plain language instead of "flow edges must form a DAG", and when two cards share a title the trail writes each one with its node id so every step names a single card.

## 1.21.1

### Patch Changes

- **Fix the notification inbox returning a 500 on Postgres.** On a Postgres deployment, `GET /me/work` and `GET /me/notifications` failed with `syntax error at or near ")"`, so the inbox and the work list were empty for everyone.

  The cause was in the `?` → `$1` placeholder translation. The scanner skips a `?` inside a quoted string literal so a literal is never rewritten, but it did not know about SQL comments — and an apostrophe in an ordinary English comment ("there's no request row") read as the opening quote of a literal. Every placeholder after that point was left as a bare `?`, which Postgres parses as an operator rather than a parameter.

  The scanner now skips `--` and `/* */` comments whole, so prose in a query can contain apostrophes without disarming the placeholders that follow it. SQLite deployments were never affected, since they take `?` natively.

## 1.21.0

### Minor Changes

- 0170c42: Drafts can be thrown away, and My Drafts can be managed at scale.

  **Discard a draft.** Every document with unreviewed edits now offers Discard: the document goes back to its last approved version, and the edits are gone. A document that was never approved has nothing to fall back to, so discarding it deletes it — the confirmation says which will happen. It is refused while a review is pending; reject the review first. Reachable from three places, because the moment you decide an edit was a mistake is rarely the same place twice: the document's own action bar, its version history panel, and My Drafts.

  **Drafts no longer add versions.** This is what made Discard possible. A draft save used to append to the document's version history, which is append-only and hash-linked — so a draft, once written, could never be taken back, and a long editing session left a trail of versions nobody wanted to read. Unreviewed work now lives in the document itself, and a version is recorded when the draft is submitted for review, and again when it is published. Version history is a record of what was released rather than of every save, and discarding costs no version at all. Existing documents are unaffected: nothing is migrated, old history stays exactly as it was, and the versions already in it remain readable.

  **My Drafts is a list you can work.** Alongside Submit for review, each row now has Discard, rows can be selected in bulk and discarded together, and the list can be searched by title or nest and sorted by title or by most recently edited. `GET /me/drafts` takes `q` and `sort` to match.

  **The document editor's write actions moved to a sticky bar** at the bottom of the page, holding Save, Submit for review and Discard, with the unsaved-changes marker beside the Save it refers to. A document takes minutes to fill in and runs well past one screen, so Save used to scroll out of reach exactly when it was wanted. The header keeps what describes the document rather than changes it — the review verdict, the version comparison, the secondary menu — and no longer repeats the document's name in the breadcrumb, which the title field directly below already shows.

- 018255c: `@mention` now picks a real person.

  Typing `@` in a document opens the same autocomplete `[[` uses, listing everyone who can reach the nest, and picking one writes their address into the text. An `@name` matching nobody on the nest is drawn muted and dashed with a "no member named X" tooltip, the same way a broken `[[wiki link]]` is, so a typed name is no longer indistinguishable from a real reference.

  "Everyone who can reach the nest" is a wider set than the collaborator roster: the owner, the members of a team the nest is shared with, stewards, and holders of a document or folder grant all reach a nest without holding a collaborator row. `GET /nests/:id/collaborators` now returns that union alongside the roster as `people`, each entry carrying the path that lets them in. The roster itself, and the Collaborators tab that manages it, are unchanged.

  Being mentioned now tells you. Saving a document drops an inbox row — the same place review requests and invites land — for everyone the save newly names: "someone mentioned you in "Doc"", opening straight to the document. Only new names notify, so the same mention surviving a dozen saves is one event; a name matching nobody notifies nobody; authors don't hear about mentioning themselves; and a mention only reaches someone who can actually open the document.

- 5505c0f: **Archive a nest instead of deleting it.** Delete was the only way to get a finished nest off the dashboard, and it takes the documents and the whole version history with it — so people either kept the clutter or destroyed something they might still need.

  Archiving is the reversible middle ground. The nest keeps every document, version and steward assignment, and leaves every surface it used to appear on: the dashboard grid, cross-nest search, the work inbox, My Drafts, the MCP nest index — and MCP by id too, so a pinned nest id or a nest-scoped key stops answering rather than quietly feeding an agent from a nest you put away. Published `/p/` links stop resolving, trigger hooks stop firing and schedules stop creating runs, so an archived nest genuinely stops working rather than only disappearing from view. It stays readable in the web UI, so you can check what is in there before restoring or deleting, and nothing at all can be written to it — the owner included, in both key and open auth modes.

  A new **Archived** tab on the dashboard lists them and restores them, after a confirmation. Restoring puts everything back exactly as it was, links included.

  Archive sits inside the delete dialog rather than in a menu of its own: someone reaching for Delete is deciding whether they still need the nest, and that is where the reversible option belongs. Editors, who cannot delete a nest, can now ask for one to be archived from the same request dialog they use to ask for it to be deleted — same queue, same reviewers, and honouring it archives rather than destroys.

- b736d7b: **Pin the nests you actually use.** On an account with many nests, the same few get opened over and over, and the only way to reach them was to sort or search for them every time. Any nest you can see now takes a pin, and pinned nests lead the dashboard grid under either sort — so they are always in the first screenful, whatever the page size.

  A pin belongs to a person, not to a nest: two people sharing one nest keep their own, and nobody can see anyone else's. It needs no write access either — a read-only collaborator is the likeliest person to be watching a handful of nests they cannot edit, so pinning is the one card action everybody gets.

  Pins follow the account rather than the browser, so they are there on your laptop too, and `⌘K` orders its nest rows the same way — pinned matches first, though a pin never promotes a nest that did not match what you typed.

### Patch Changes

- 13c7eaa: Seven UX fixes across search, tags, deep links, publishing, stewardship guidance, workflow errors, and nest names.

  **Esc closes Search from anywhere in the overlay.** The overlay advertises the shortcut but only honoured it while the search input held focus, so clicking the scope toggle or the "search all nests" link left Esc doing nothing.

  **An accented tag keeps its word.** `café` was stored as `caf` — the accented letter was dropped whole rather than folded to its base. It now becomes `cafe`, and the rewrite is still stated inline. Tags remain ASCII, because that is what the engine stores, so a script with no ASCII base is still refused rather than mangled.

  **A nest link that doesn't resolve no longer sticks in the address bar.** The dead id stayed in the URL behind the error screen, so refreshing — or sharing the address off it — landed on the same dead end. The error screen keeps its retry.

  **Publishing says it worked.** The new link appearing was the only signal, and on a long form it was easy to miss.

  **The stewardship note links to the setting it names.** The Collaborators tab told readers to turn on the approval workflow in nest settings without a way to get there; owners and admins now click through, and everyone else is told who can.

  **A rejected workflow connection names the cards, not their ids.** A cycle was reported as a list of internal node identifiers that appear nowhere on the canvas; it now reads as a trail of document titles.

  **Nest names are capped at 100 characters.** Any length was accepted, and a long one broke the card and list layouts that render it. The limit is enforced wherever a nest is named — created, renamed, or imported — and stated in the create form as the name is typed.

- ee9ba7a: Surface `ctx vault add` everywhere, pass the CLI key through the environment, and make MCP `context_search` as fast as REST search.

  **The ctx CLI is a first-class way in.** CLI 2.2+ can read a hosted nest directly — `ctx vault add <alias> --url <server>/nests/<id>/mcp --bearer-env CONTEXTNEST_API_KEY`, then `ctx query "#tag" --vault <alias>` — but nothing in the product said so. The Connect dialog now shows that snippet on both the MCP and CLI tabs (key placeholder only, never key material), `/llms.txt` gains a "From the ctx CLI" section covering the server-level `/mcp` alias and the per-nest form, the README's agent-serving bullet mentions it, and the "Set up an agent" prompt (`nestSetupPrompt`) adds the alias under its shell bullet. A new pure helper, `ctxCliConnectSnippet(serverUrl, nestId, alias, openMode)`, builds the lines; in open mode there is no `--bearer-env` at all.

  **The key never goes on argv.** The setup prompt told agents to run `push … --key <key>`, on the strength of a stale note that ctx read no API-key env var (true of CLI 1.2.1, not since). The CLI's own README says the opposite, and a key on the command line lands in shell history. The prompt, and the CLI tab's push snippet, now use `CONTEXTNEST_API_KEY=<key> npx -y @promptowl/contextnest-cli@latest push …`. `allNestsChatPrompt` is unchanged.

  **MCP `context_search` no longer times out on a large governed nest.** `ctx search --vault <remote>` hit the CLI's 30s `REMOTE_TIMEOUT` on a 444-node nest while `GET /nests/:id/search` answered instantly. The tool was resolving the access-gated, approved body of _every_ document in the nest — a permission lookup, an approved-version read and a version-chain reconstruction per node, all at once — before matching a single term. It now runs the exact REST path: match against the cached discovery set (title hits ranked first, like REST), gate only the hits with `filterAccessible`, and resolve gated bodies for the returned page alone. Same documents, same order, same access rule as REST. The tool takes an optional `limit` (default 20, max 200) and returns `count` alongside `results`, so a capped page can't read as the whole answer. Bodies stay gated exactly as before: under stewardship a hit with no approved version is listed (REST lists it) but carries no body.

- 8b533f0: **Search inside a nest waits for a query instead of listing the nest.** Opening the palette in a nest immediately listed every document in it, which read as a search that had already run — and the same overlay in a nest with nothing in it read "No matches" on an empty query. Both scopes now invite a term first, the way the all-nests scope always has.
- Fixes across the editor, publishing, tags, workflows and imports that shipped without a changeset of their own.

  **Leaving a dirty document always asks.** The unsaved-changes dialog was wired only to the editor's own back arrow and breadcrumbs, so the app header — logo, nav tabs, account menu — walked away from unsaved edits in silence, and browser Back fell through to the browser's own alert. Every view change now routes through a nav guard the mounted screen registers, and the editor parks a spare history entry while dirty so Back arrives as a popstate it can answer with the same dialog. `beforeunload` still covers reload and tab close, which no page can style.

  **A restored local draft says so.** Reopening a document put parked edits back with nothing to distinguish them from the saved version. A banner now names when they were parked and offers to discard them.

  **The editor listens for permission changes.** Assigning a steward, changing a collaborator or toggling stewardship did not reach an open editor until the page was reloaded — it had copied the three permission reads into state on mount, so it kept whatever rights the caller held when the document was opened. Those reads are subscriptions now, and an invalidation repaints the editor.

  **Publishing can't mint a dead link.** The dialog minted a link for a document with no approved version and the reader got "Link unavailable", because `/p` serves the approved snapshot and there was nothing behind it. `createPublish` refuses that case — covering the API and MCP callers too — and the dialog disables Publish with the reason. Where an approved version exists but the working copy is ahead, the dialog names which version readers get; in a stewardship-enabled nest, publishing a document that never went through review carries a warning.

  **Tags describe one document one way.** A document carrying `#GTM` and `#gtm` showed both on its card while the editor, which keys tags case-insensitively, showed a single `gtm`; the nest's tag facet keyed its counts by the raw stored tag, so the chip labelled 2 returned 3 documents because clicking it filters case-insensitively. The node response every surface reads now normalizes and dedupes, and both facets key by the normalized tag, counted once per document. A tag the engine cannot store — `café` reached `TAG_PATTERN` deep in the write — is now a 400 that names the tag rather than a generic server error with the document unsaved in the editor, and the editor folds the offending characters out inline before Save.

  **Workflow wire labels are readable.** A condition longer than the ~90px gap between two cards was cut at a fixed 34 characters with no ellipsis and centred on the wire, so it ran off both ends and under the cards, which paint after the wires. Labels are now their own pass drawn after the cards, sit in the empty row gap just above the cards' top edge on a background plate, ellipsize at 46 characters, carry the full rule on hover, and still select the wire on click.

  **Bulk approve collects a comment.** Approving from the review queue confirmed with no way to say anything while approving the same document from its own page collected one, and the My Work inbox ran the same `bulkReview` call through a confirm-only dialog — so an identical batch approved with or without a note depending on where it came from. The server already accepted a shared note for the batch.

  **Imports and names.** A second import of the same folder skipped the duplicate-slug guard `createNest` and `renameNest` run and surfaced `UNIQUE(user_id, slug)` as a 500; all three share one `assertSlugFree` helper now. Reserved vault filenames (`context.md`, `Readme.md`, `Index.MD`) match case-insensitively, since on a case-insensitive filesystem those are the same file. A nest name holding a run of whitespace rendered shorter than it was stored, so the name copied off the delete dialog never equalled it and Delete stayed disabled — both sides are compared with whitespace collapsed. Tag-shaped text in a nest name is refused with a message instead of being stripped, which had silently eaten "Roadmap <2026> plan" down to "Roadmap plan".

  **Smaller things.** The hosted artifact preview URL named its `nodes/` segment twice and now emits it once, resolving either spelling so existing links keep working; resolving a hosted node id reads the nest's layout instead of a probe read that always failed on a structured nest. Creating an empty folder toasts on success, the way it already did on failure. The Collaborators tab's stewardship requirement is its own labelled line rather than an aside, and points at the Stewards tab.

## 1.20.0

### Minor Changes

- 1d65b12: Agent SSO: exchange an IdP ID token for a short-lived MCP bearer.

  `POST /auth/token-exchange` (RFC 8693-shaped) lets an external agent, acting for a user your IdP (Microsoft Entra / Google) has already authenticated, trade that IdP's ID token for a scoped MCP bearer — no second login, no static API key. **Off by default**, and it stays off until a superadmin enables it in Settings → Single sign-on → Agent SSO (or sets the env vars).

  Because the endpoint trusts a token minted elsewhere and hands back access, the verification is the feature. The inbound `subject_token` is checked for signature (the provider's JWKS, `RS256` pinned), issuer (exact per provider — the tenant-scoped Entra issuer or Google's), audience (your configured client id, so a token minted for another application cannot be replayed here), and expiry, then the same `email_verified` + domain-allowlist policy as browser login before the user is resolved or JIT-provisioned.

  Provisioning **fails closed**: auto-provision with an empty `OIDC_ALLOWED_DOMAINS` is refused at mint time (`no_account`) and refused at save time by `/admin/settings`, because that combination would otherwise let anyone with an account at a public IdP sign themselves up and walk away with a bearer.

  Minted bearers are signed with a dedicated `MCP_SIGNING_SECRET`, distinct from the PromptOwl shared secret, so self-hosted deployments can issue their own; the `/index` and `/mcp` acceptor verifies a ticket signed with either secret via independent constant-time checks. Clearing that secret revokes every outstanding bearer — turning the master flag off only stops minting.

  Unlike the browser flow there is no session to bind, so the OIDC `nonce` binding is deliberately dropped; trust rests on signature + issuer + audience + expiry + `email_verified`. `scope: "mcp"` is a route allowlist, not a reduced permission set — the bearer carries the user's full stewardship rights, so keep `MCP_TOKEN_TTL_SECONDS` short. Both tradeoffs are written up in `CONFIGURATION.md → Agent SSO (token exchange)`.

  Alongside it: the OIDC discovery cache holds one entry per issuer instead of one entry total, so OIDC login and the two token-exchange providers no longer evict each other and refetch JWKS on every alternating request.

- 6f0be95: Public Docs Reader Mode, and an acknowledgement before a nest goes public.

  **Reader Mode** is a superadmin switch (`PATCH /nests/:id/reader-mode`) that changes how a nest reads for people who can only read it. With it on, a viewer gets a clean three-pane docs reader — navigation, the document, and a persistent home pane — instead of the authoring shell, and the board, ontology graph and definitions tabs disappear. Owners, editors, reviewers and admins are unaffected and keep the full tabbed UI, so the same nest is a docs site to its readers and a workspace to its stewards. An optional home node names the landing document; unset, it resolves by convention.

  Reader Mode is presentation only. It hides authoring surfaces from people who already could not use them — it grants nothing and gates nothing, and access control is unchanged.

  **Making a nest public now takes an explicit acknowledgement.** `PATCH /nests/:id/visibility` with `visibility: "public"` returns `409 requires_acknowledgement` unless the request also carries `acknowledge_public: true`; the UI asks first, in the same words the server answers with — the nest becomes readable by anyone on the internet, outside your organization. Going back to private is unguarded.

  **Breaking, for API callers:** an existing integration that flips a nest to public with `{ "visibility": "public" }` alone now gets a `409` and no change. Add `"acknowledge_public": true` to that request. Reads, private-visibility calls, and every other nest endpoint are untouched.

- 17627f5: Publish: host one document as a standalone page at a gated `/p/<slug>` link.

  A **Publish** action on any document (owner/admin, from the document menu or the editor) mints a stable, unguessable link that serves that document full-screen to people with no account. Distinct from nest visibility, which opens a whole nest, and from grants, which share with an authenticated user: a publish exposes exactly one node and no other, and the public surface is mounted outside the `/nests` auth chain so no node API is reachable from it.

  Four gates. **Public** serves immediately. **Passcode** takes one shared code — bcrypt-hashed, because a human-chosen secret gets the password treatment rather than the fast hash reserved for high-entropy tokens — with a show/hide toggle on the field, since a code read off a slide is easy to mistype. **Email** and **invite** mail a one-time link; invite additionally holds an allow-list. Both issue an `HttpOnly` session cookie scoped to `Path=/p/<slug>`, so clearing one link's gate never opens another.

  **Only the approved version is ever served.** The page reads through the same snapshot reader the hosted artifact viewer uses, so an in-progress edit does not reach the open web the moment it is saved, and a document that has never been approved 404s rather than exposing its draft. That is the point of publishing from a governance product rather than a file host.

  Per-link overlays: **expiry** and **revoke** (both enforced on every route, so revoking kills live sessions, not just new ones), **watermark**, which stamps the viewer's email across the page, and **no-download**, which blocks copy, cut, right-click, drag, printing and the save/print/copy/view-source shortcuts. Those last two are deterrents and are labelled as such in the UI: the document has already been delivered to the reader's machine, so screenshots, developer tools and `curl` still return it. Watermarking is a no-op on the public and passcode gates, which identify nobody — attribution is the lever that actually deters, which is why it needs an identified viewer.

  **Comments**, per link. A reader opens a modal on the page itself and posts without navigating away; the comment lands as an unanchored annotation thread on the document, in the same list stewards already read, and never renders on the published page. Every comment carries an identifying email — the gated viewer's where one exists, otherwise one they supply, which is self-asserted on public and passcode links. Because the document runs under the artifact sandbox, which blocks forms and network calls and propagates those restrictions to any popup it opens, the comment UI cannot live inside it: the page frames the document in a same-origin iframe and keeps the controls on the outer shell, leaving the document's sandbox intact.

  Markdown documents are rendered server-side, so a published note reads like the editor instead of showing its own `##` and `**` source.

  On the security posture: slugs are 64 bits of randomness behind a unique index; magic-link tokens are single-use, stored hashed, and re-checked against the allow-list when redeemed rather than only when sent; the gate answers an invited and an uninvited address with the same page _and_ the same database work, so it cannot be timed into an allow-list oracle; the gate is rate limited per link per IP; and a revoked, expired or unknown slug all produce one identical notice, which never confirms that a given slug was real.

  Email and invite links are refused on a server with no mail transport configured, and the dialog disables those two gates, because their only way in is a link that could never be sent. **Set `PUBLIC_BASE_URL` on any deployment using them** — unset, the mailed link is built from the request's `Host`, so a proxy forwarding an attacker-supplied host would send the recipient a one-time access token pointing somewhere else.

  Every served view is logged with the viewer's email where the gate identifies one, visible to the owner in the dialog's "who viewed" panel.

- Bulk approve/reject, in the review queue and in the cross-nest inbox.

  Clearing a folder import meant opening, deciding and going back once per document — which is what keeps queues from being cleared. `POST /nests/:id/review-queue/bulk` takes up to 50 node ids and runs each one through the same approve/reject the single-document routes use: same permission resolution, same state validation, same history and notifications, no override path. It reports per item, so a refusal on one leaves the rest applied.

  Both surfaces get the selection. The in-nest review queue grows a checkbox per reviewable row, a select-all bar, and a confirmation that demands a reason for a rejection exactly as the single flow does. The cross-nest inbox — where a reviewer actually meets a batch — gets the same, with deletion rows left out since they carry their own two-way decision. An inbox selection can span nests while the endpoint is per-nest, so it is grouped by nest and each nest gets one call; different vaults, so those run together, while items inside a nest stay sequential. Whatever failed stays selected for a retry.

  **The batch path is a steward action, not a write.** The nest middleware bumps every non-GET to `write` unless the path is on the steward-action allow-list — approve, reject, submit-review and cancel-review are on it precisely because a reviewer normally holds `read` collaborator access plus a reviewer steward row. The new path was not, so single-row approve worked while the batch answered `your permission: 'read'`. It joins that list and grants nothing extra.

  Selection state is pruned rather than trusted: it is dropped as the inbox reloads (a page turn or a row that resolved on its own otherwise left the bar counting rows the batch would find nothing to act on, then reporting "0 approved" as success), and reset when the nest changes, since the nest view is reused rather than remounted and could have carried one nest's ids into another nest's batch. The 50-item cap is enforced where the selection is made as well as on the server, and batch ids pass through the same node-id containment guard every other id-taking route uses.

### Patch Changes

- App shell: an honest boot, an honest empty nest, and a dead link that explains itself.

  **The boot screen is branded.** A full reload showed a bare "Connecting…" on an empty page, which reads as a connection fault rather than a normal boot; it now shows the nest logo, the product name, and a loading line. Opening a document also flashed "Untitled" in the header and title while the fetch was in flight — that placeholder is a fact about a saved document, so it only appears once loading has finished.

  **An unresolvable `?nest` link explains itself.** A deleted nest, a mistyped id, or access that was revoked all landed silently on the Dashboard, so a stale bookmark looked like it had simply opened the app. The deep-link probe now separates "no nest requested" from "the requested nest didn't resolve"; the second renders an explicit message with a retry and a way back to the Dashboard, which clears the dead parameter from the URL. An unauthenticated visitor still sees Login, unchanged.

  **An empty nest reads as empty, not as governed.** With zero documents the Overview still subtitled Total Documents "Auto-approved, AI-ready" and the AI Ready card "Approved for AI", implying governed content that does not exist; both now read neutrally. The graph's coverage panel showed the amber warning icon beside "No documents yet" for the same reason — it is informational while the graph is empty, and the warning stays for real gaps such as unstewarded categories and orphans.

  **Stewardship guidance follows the setting.** Share and Collaborators told people to assign stewards, but the Stewards tab only exists once Stewardship & Approval Workflow is enabled — and new nests default it off, so the guidance sent readers looking for a surface that isn't rendered. Both now name the setting that unlocks stewards when the workflow is off, and point at the Stewards tab when it is on.

  **New Nest opens as a modal**, like Import Folder, so Escape, the backdrop and Cancel behave identically across two actions that do the same kind of thing. The create handler and its validation are untouched.

  **Keyboard shortcuts are documented.** `?` was inert and the account menu had no reference. A shortcuts dialog lists the global, search-palette and editor bindings, opened with `?` or from the account menu; the handler ignores the key while an input, textarea or the editor has focus, and the modifier label follows the platform.

- bbbeb18: Six Community bug fixes across stewards, tables, annotations and definitions.

  **Assign Steward no longer opens on an unsubmittable form.** In a nest with no tags the dialog defaulted to the tag scope, whose picker had nothing to offer — the only way through was to discover the scope selector. It now falls back to the nest-wide scope once the tag list comes back empty, and the tag scope is unselectable while there are no tags.

  **Commenting on an artifact is no longer authoring a document.** The annotation projection an artifact comment mints counted as a first-class document everywhere: documents list, board, graph, search, tag facets and the nest's total. It is still a real node — that is how an agent reads the feedback back on the next iteration — but every user-facing surface now leaves it out. MCP still sees it.

  **Replacing a definition keeps its linked tag.** Re-defining an existing term from the add form also cleared the tag it already carried, because an empty tag box was sent as an explicit "remove". Blank now means "not specified" when replacing, and still means "remove" when editing a row whose tag field was prefilled.

  **Typed table columns are checked.** The CSV preview rendered duplicate `:key` values and non-numeric `:number` cells as ordinary rows, so a typed header looked enforced when nothing checked it. The preview now says what disagrees with the header. Advisory rather than a save gate: a human-maintained fact store with one bad cell is still worth saving, and blocking would break saving already-imported tables.

  **Version compare renders a table as a table.** In Rendered mode a table document's CSV went through the markdown renderer and collapsed into a single run-on paragraph with no sign of what changed. Each version now renders as the grid the reader sees, with the rows the other version lacks tinted.

  **The documents type filter reads in title case.** The newer table and tool types had no display label and fell through to the raw type name, in both the dropdown and the active filter chip.

- 666585d: Eight Community improvements across the markdown renderer, the inbox, reviews, the graph, search, sharing and folders.

  **Math and footnotes render.** `$…$` and `$$…$$` are typeset with KaTeX, and inline math that starts or ends with whitespace is left as text so prose like "costs $5 and $10" is unaffected. Footnotes already parsed, but the editor escaped the reference bracket on save, storing `[^1]` as `\[^1\]` — that escape is now undone alongside the wikilink one.

  **Notifications can be cleared one at a time.** The inbox only offered "Mark all read"; each row now carries its own mark-as-read control.

  **A pending submission can be withdrawn.** Review rows under "Waiting on others" offer Withdraw, cancelling the review and returning the document to Draft — previously the only exit was Delete. The endpoint existed but was unreachable and unauthorized; it now admits the submitter, and otherwise requires approve rights.

  **The graph navigates.** Coverage-gaps orphan entries open their document, the selected-node panel gains an Open document action, and double-clicking a document node opens it. Single click still selects the node, so the neighborhood highlight and copyable query are unchanged.

  **An empty nest no longer looks fully governed.** With no documents, Coverage gaps showed "Every category has a steward" and "No orphans" — vacuously true. It now says there is nothing to evaluate yet.

  **Search says what it is searching.** The ⌘K palette searched one nest or every nest depending on where it was opened, with nothing indicating which. It now names its scope and, inside a nest, offers This nest / All nests.

  **Nest access is one surface.** The Collaborators tab and the Share dialog duplicated each other, with the tab sending users to the dialog for visibility. Visibility moves into a control both render, the tab now covers visibility, people and teams, and the nest's Share button opens that tab.

  **New folders start empty.** Creating a folder seeded a real "Overview" document that then counted as content everywhere, including the AI-eligible set of an auto-approved nest. A folder is a directory in the vault, so creating one now creates that directory with only the generated INDEX.md in it; folder listings merge the vault's directory shape with the index's counts, and deleting a folder removes its directory.

- Documents, viewer and team sharing.

  **A filtered document list shows only the folders that matched.** A filter matching a single document still rendered every folder in the nest above it, one indented row per level. The tree is seeded with all known folders so a folder whose documents were never fetched still has a row to expand — but a filtered list is answered from the whole nest, so that seeding only added folders holding no match and suppressed the component's own chain compaction. The seed is dropped while a filter is on, leaving the folders that actually matched, each deep chain reading as one `Content / Drafts / Blog` row. Unfiltered browsing keeps its lazy expansion unchanged.

  **Wiki links render as «Title».** They were distinguishable only by link colour; the display text is now wrapped in guillemets, matching Hootie's renderer, so a wiki link is recognisable at a glance and in a screenshot. The click target and hover preview still use the bare title.

  **Sharing a team notifies its members in the app.** A direct collaborator invite already dropped a `nest_invite` row in the invitee's inbox, but sharing a team onto a nest only sent email — members had no in-app signal. The team-share fan-out now writes the same inbox row per member, naming the team the access came through and the role in collaborator terms (Viewer/Editor/Admin), never the raw permission. The person doing the sharing is skipped, as on the direct path.

- Editor: the preview shows what the reader sees, and markdown survives the round trip.

  **Preview renders the reader view.** The preview toggle only locked the editor and collapsed the toolbar, so the body stayed in TipTap's own editing model — anything TipTap has no node for (math, footnotes) showed as raw source and the preview misrepresented the document. It now renders the current markdown through the same reader the view and comment modes use. The editor stays mounted behind it, so toggling back keeps caret position and undo history.

  **The preview toggle is labelled.** It was an unlabelled eye icon, so math and footnotes — which stay raw source in the editor — looked unsupported to anyone who never found it. The control now reads "Preview", and its counterpart in preview mode reads "Edit"; the rest of the toolbar strip stays icon-only.

  **LaTeX commands survive the serializer.** `prosemirror-markdown` escapes backslashes and underscores in every text node, so a saved `$\frac{1}{2}$` reached KaTeX as `\` + `frac` — a line break followed by a bare word, rendering "frac12". Markdown specials inside math spans are now unescaped on the way out of the editor, alongside the existing wiki-link and footnote unescapes, so fractions, roots, integrals, sums and Greek letters render. Documents saved before this land correctly on their next save.

  **Every heading level round-trips.** The editor schema capped headings at H3, so `#### Heading Four` stayed literal text when typed, and was silently flattened when a document written elsewhere was opened. The schema accepts H1–H6, and the toolbar renders one button per accepted level — driven by the same level list the editor is configured with, so the two cannot drift.

  **The markdown-source toggle sits on the Content label.** Switching between the rich editor and raw markdown is something you do while writing, so it sat oddly in the header's overflow menu among document actions (version history, sharing, delete) and took two clicks to reach. It is now a small labelled button naming the mode you switch to, and is gone from the overflow menu. Tool and table nodes, which have no rich editor, still show no toggle.

- Folder import and nest names.

  **Derived vault files stay out of the document list.** `INDEX.md`, `CONTEXT.md`, the agent configs and `README.md` are regenerated on every write, so an edit to one is thrown away by the next mutation — yet they listed as editable documents: the engine excludes `CONTEXT.md` at the vault root only, so a nested copy read as a real document, and `README.md` was excluded nowhere on imported nests. One shared `isMetaFile()` replaces the three drifting copies of that list, applied at the discovery cache — the chokepoint every listing, search, folder count, graph query, index rebuild and import registration reads through. The files still sync to disk verbatim; only their visibility changes.

  **One oversized file no longer kills an import.** The uploader splits between files, never inside one, so a file over the chunk budget shipped alone in a body the server answered `413` to — aborting the whole import and deleting the half-built nest. Such a file is now skipped and reported by name alongside the paths the server refused, and the rest of the folder lands.

  **Nest names are stored as plain text.** A name went to the database exactly as typed, so `<img src=x onerror=alert(1)>` was accepted with `201` and stored verbatim. The list renders it escaped, but any surface that does not — export, email — would inherit the markup. Tag-shaped markup is stripped in the one helper the create, rename and import paths share. Because stripping leaves an empty string, a name that is nothing but markup used to come back as "Name cannot be empty" — accurate about the stripped value, confusing about what to do; the refusal now names the real problem, in the client mirror that gates the submit button and on the server, which keeps refusing the same names for callers that skip the UI.

  **The submit-for-review dialog keeps its space.** JSX drops the whitespace of a line break following an expression, so the confirmation read "Version 1will move to pending review".

- Search: one entry point, grouped results, and a scope you can reach from the keyboard.

  **One control, everywhere.** The Dashboard carried its own field-styled "Search nests & documents" button while every other page used the header's Search control, so one feature read as two. The header control now shows wherever the palette works, the Dashboard duplicate is gone, and the tooltip names the scope for that page. It no longer hides on small screens either — only the ⌘K hint does.

  **Results are grouped.** Nest and document matches shared one undivided list, so telling them apart meant reading the small icon or the right-hand label. Results already arrive nests-first, so a header before each run labels them without reordering rows or disturbing the keyboard selection index.

  **The dead end offers the way out.** A scoped search that found nothing said only "No matches", which reads as "that document does not exist" even when it lives in another nest. The empty state now names the nest that was searched and carries a "Search all nests" action.

  **The scope is keyboard-reachable.** Switching between This nest and All nests needed the mouse, in a palette that is otherwise keyboard-first. Tab flips the scope from the query field — there is one input, so nothing else was worth tabbing to — the scope row shows the key, the tabs take a visible focus ring when focused directly, and Escape closes the palette from anywhere in it rather than only from the input. Shift+Tab stays inside the palette instead of escaping to the page behind it.

- Tags: the field stops promising what the store will not keep.

  **Each tag is capped at the real limit.** The Tags field accepted 120 characters while a tag is truncated to 40 on commit, so users typed characters that were silently discarded. The cap applies per whitespace/comma-separated token rather than to the whole field, which keeps a multi-tag paste (`api, v2, docs`) intact while stopping any single tag from growing past what will be stored.

  **`#bug` and `bug` collapse.** Duplicate detection compared a normalized candidate against the raw stored value, so a legacy `#bug` and a newly typed `bug` coexisted on one document with inconsistent chips. Both sides now key through the same normalizer, and the editor canonicalises a document's tags on load — chips read consistently and the next save migrates the legacy values.

  **A paste that normalizes several tags says so once.** Committing a pasted multi-tag value fired one transient toast per rewrite, so the feedback scrolled past before it could be read. The batch is summarized in a single longer-lived toast naming every affected value; a lone rewrite still reads as its own message.

## 1.19.0

### Minor Changes

- bb7a11e: Cite source node URLs in `POST /nests/:id/context`.

  The one endpoint that grounds both "Chat with the nest" and "Set up agent" now carries each node's source URL, so answers can cite inline and consumers can render clickable citations. Two additive changes to the response shape: every `nodes[]` entry gains a `url` deep link (`<base>/?nest=<nestId>&doc=nodes/<slug>`), and every context block gains a `_source: <url>_` line alongside the existing `_tags:` line. The `_source:` line is built before the token estimate, so it counts against `max_tokens` rather than silently overflowing the budget.

  URLs are built in one place — `resolveNodeUrl(node, { nestId, baseUrl })` in `src/governance/title-resolver.ts`, wrapping the existing `docLink()`. That is the seam the public `/p/:slug` URL will swap into once the publish/hosting work lands, rather than every call site.

  The base is `PUBLIC_BASE_URL` when set, falling back to the request origin. When neither resolves, `resolveNodeUrl` returns `undefined`, so `url` is omitted from the payload and the `_source:` line is left out — no empty `href=""` reaches a consumer. **Set `PUBLIC_BASE_URL` on any deployment whose citations reach users**: without it the cited origin comes from the incoming `Host` header, which a proxy that forwards an untrusted value would let an attacker influence.

- Curated tag columns on the board, and a pass over the edges the UI kept getting wrong.

  **The tag board is user-curated.** It starts empty and shows only the columns you add — no tag auto-appearing as a column the moment one document carries it, and no Uncategorized catch-all collecting everything else (`ui/src/lib/board-dimensions.ts`, `ui/src/components/MaturityBoard.tsx`). Folder and status boards are unchanged and still auto-populate. Dragging a card between tag columns now retags the document: the source column's tag comes off, the target's goes on, in one `updateNode` write. The old "tag columns are read-only" limitation was written against a PATCH that unioned tags; PATCH replaces the tag set, so a swap has been expressible for a while.

  Tag column keys are the bare value, but tags are stored with a leading `#`. Every crossing of that line goes through one strip/add pair, and a layout saved under the old `#`-prefixed spelling is migrated on read (`migrateLayout`) — a curated board repairs itself instead of rendering a row of columns that match nothing.

  **An unknown node type is a 400, not a 500.** `POST /nests/:id/nodes` with a type the server does not know slipped past the create choke point and threw an opaque "Something went wrong" from deeper in the write path, telling the caller nothing about which field was wrong. An allow-list guard at the same point that already gates the disabled types now rejects it with a `ValidationError` naming the accepted types (`src/nodes/service.ts`).

  **`context_list` no longer 500s on the storage-side filter key.** `listNodesForCaller` built one filter object for two consumers that spell "include retired" differently — `includeRetired` for the engine's `filterDocuments`, `include_retired` for the `context_list` operation. The camelCase key rode along into the operation call, harmless while the engine stripped unrecognized parameters and a hard error now that it rejects them. Every listing that crawls for bodies was returning a 500, taking `/runnables`, `/changes`, the node index, annotations and `context_overview` with it (`src/nodes/query-routes.ts`).

  ### Documents

  - **Tags are case-insensitive.** `Bug`, `bug`, `TAG` and `tag` produced four chips for two tags; input is lowercased on entry, and de-duplication is case-insensitive so documents saved before this change behave too (`ui/src/lib/tag-policy.ts`).
  - **The tag field previews what it will add** while you type, with the rewrite note, instead of truncating and normalizing on commit and explaining it in a toast afterwards. It carries a `maxLength` the way Title does. Preview and commit read the same `newTags` function, so the line cannot promise a tag the commit will discard as a duplicate.
  - **The Compare picker shows version dates** — relative time beside the author, absolute on hover — so picking a past version isn't guesswork (`ui/src/components/DocumentEditor.tsx`).
  - **Backing out of a document lands on the Documents tab**, not the nest's Overview.
  - **New folder… is separated from the folder destinations** in the Move dropdown, rather than reading as one more destination.

  ### Dashboard

  - **The filter applies to unsynced folders.** They were rendered off the raw list and ignored it entirely: selecting "Public" showed one matching nest beside every unsynced folder on disk, with a result count that contradicted the grid. An unsynced folder is a directory, not a nest — no owner, no collaborators, no visibility — so every access scope hides it and the text query matches its label or path. Two sync-state scopes are added, offered only when a folder is actually waiting to sync (`ui/src/lib/dashboard-scope.ts`).
  - **Clear filters is available while the grid still has results**, not just from the empty state, and it now resets the sort order along with the scope and query.

  ### Runs

  - **Run rows fit their card at any nesting depth.** Cancel and Spawn sub-agent collapse into the shared overflow menu, the depth badge and child count move off the title line, the indent stops compounding, and the row clips rather than overflowing.
  - **The run list marks a truncated ID** with an ellipsis and the full value on hover — the same run appeared to carry two different IDs between the list and the detail view.
  - **An overflow-menu action can animate its icon** again, so a cancel in flight spins instead of looking hung.
  - **The tool source editor highlights its code** in a preview pane beside the textarea, reusing the lowlight component the read view already had. The preview reads a deferred copy of the body, so auto-detection runs on a spare frame rather than on the typing path.
  - **Table CSV source and preview sit side by side** on large screens instead of stacked.

- 3fc9c76: Pick up the engine's per-vault write lock, and retire the last legacy write path.

  Engine 2.4.0 ships a cross-process write lock (PromptOwl/ContextNest#78): every mutation through the operation catalog serializes on it, and a writer that cannot acquire it within 20s fails with `VaultLockTimeoutError`. The engine pin moves to `^2.4.0` to take it. Two things had to be true here before that upgrade was safe:

  **Every wire surface now maps the lock timeout to a retryable error.** REST returns `503` with a `Retry-After` header (via a new `VaultBusyError`); MCP returns an `isError` tool result whose `structuredContent` carries `code: "VAULT_BUSY"` — never a generic 500. Detection matches the error by `name`/`code` rather than `instanceof`, so it survives the package boundary — and, because it keys on the error rather than the class, it was already correct against the engine versions that predate the lock.

  **`POST /nests/:nestId/publish` no longer writes documents by hand.** It was the last pre-catalog write path — hand-built frontmatter, its own slugify, direct `writeDocument` — invisible to any engine-side locking. It now routes each document through the same `createNode` path as every other create surface. One behavior change: a document whose title slugs to an **existing id is skipped and reported** in a new additive `skipped` response field, instead of silently overwriting the existing document and restarting its version history.

  Going through `createNode` also means a single document can now be refused on its own merits — an unusable title, a type the engine does not know. The batch is not a transaction, so a row that fails is reported in a new additive `failed` field and the remaining documents still publish, rather than aborting the batch and leaving the earlier writes on disk with nothing in the response naming them. The one error that still stops the batch is the lock timeout itself: it answers `503`, and retrying is safe because everything the first attempt created comes back under `skipped`.

  One gap stays open on purpose: the `context_md` half of that same endpoint has no operation in the catalog to route through, so it remains a direct write and will not be covered by the lock. It cannot answer a retryable `503` either — there is no timeout to map. Closing that needs an engine-side op for `CONTEXT.md`, which is Phase B work.

  Also removed the dead `safePublishDocument` wrapper, and added the concurrent-writes regression for the MCP surface (the REST surface already had one): a burst of concurrent `context_update` calls must land as a contiguous, duplicate-free, fully reconstructable version history with nothing staged by a drift scan.

## 1.18.0

### Minor Changes

- Connect gives you a working setup, not a wall of client tabs.

  Connecting an agent meant picking among five client tabs, copying a JSON block, and guessing which fields your key went in. The new flow leads with a one-shot setup prompt you paste into the assistant itself, plus a downloadable `.env`, and pushes the per-client configs and the export/portability/nest-id details behind an advanced toggle (`ui/src/components/ConnectModal.tsx`, `ui/src/lib/connect.ts`).

  The prompts are aware of the server they were generated from: open-mode instances don't advertise a key, the described write scope matches what the credential actually permits, and the CLI snippet uses the flag the current `ctx` release takes. An all-nests landing surface (`ui/src/components/AllNestsBar.tsx`) carries the same quick-start inline, so the first connection doesn't require opening a nest first.

- Finding and moving documents without leaving the page you're on.

  - **The nest grid filters, sorts, and pages** (`ui/src/components/Dashboard.tsx`). Past a couple of dozen nests the dashboard was a scroll, and a truncated name told you nothing — the full name and description now surface on hover.
  - **Move a document to another folder from inside it** (`ui/src/components/DocumentEditor.tsx`), and the Move dialog can create the destination folder it needs instead of sending you off to make it first. Folder paths are validated and previewed before creation.
  - **Folder trees show levels that hold only folders** — a branch whose documents all live one level down used to render as empty.
  - **The board can add folder columns** (`ui/src/components/MaturityBoard.tsx`), and run details open beside the selected run rather than at the bottom of the list.

- Large nests open from a DB node index instead of a vault walk.

  Opening a nest used to read every document off disk to answer questions the listing only needed metadata for — title, folder, tags, status. On a nest with a few thousand documents that meant a full crawl per request, and the page either crawled or timed out.

  Now each nest keeps a `node_index` table (`src/nodes/node-index.ts`) holding one row per document, kept current on write, move, and delete, with `nests.index_synced_at` recording the last full sync. Listings, folder trees, and cross-nest search read the index; the vault is only touched when a caller actually wants a body. Folder deletes clean their index rows, moves regenerate them, and the drift scanner no longer marks every nest stale on a cold start.

  The Postgres schema gets `nests.index_synced_at` through an explicit `ALTER` rather than a table rebuild, so an existing deployment migrates in place.

- Several API keys per account, so a client can be rotated without cutting off the rest.

  One key per account meant one credential shared by every editor, agent, and CI job — and rotating it because a laptop went missing revoked all of them at once.

  An account can now hold multiple named keys (`src/auth/keys.ts`, `ui/src/components/ApiKeysPage.tsx`). Each name must be unique within the account so a key is identifiable after the secret is hidden, and rotate is a true replacement: it issues the new secret and retires the old one in a single transaction, so two concurrent rotations can't leave the account with two live keys or none.

### Patch Changes

- v1.18.0 — nests that open at size, one credential per client, and a long sweep through the editor and review surfaces.

  ### Governance and review

  - The review modal shows the document body again, and Approve/Reject are back for reviewers who have the authority to use them.
  - A reviewer's rejection reason appears in version history, and rejected external edits are recorded there instead of vanishing.
  - Compare diffs against the selected version's real body, not a stale copy.
  - Sharing refuses a grant to someone who already reaches the target by another path, and says so when a document is already shared with that person.
  - Steward pickers for documents and tags are searchable, scroll inside their dialog, and stay pinned to the field width.
  - Invite and connector emails use the user-facing role names rather than raw permission strings.

  ### Editor

  - Unsaved state is visible, and a save that would do nothing is no longer offered.
  - Document tags have a length and character policy.
  - A missing document renders a not-found state instead of a blank editable page.
  - International document titles are supported.
  - Table and artifact drafts get live previews, with the tool source highlighted.
  - Toasts and dialogs stay inside the window, and the viewport clamp no longer stretches every dialog to full width.

  ### Workflows and definitions

  - The workflows view restores from a cold deep link.
  - Unclaimed runs show as queued and can be cancelled.
  - Defining a term warns before it overwrites an existing one.
  - The definitions endpoint sits behind a developer disclosure.

  ### Performance

  - Cross-nest search no longer pays for a cold crawl.
  - A nest summary is read once per nest rather than once per folder.

## 1.17.0

### Minor Changes

- f2a1a78: Deletion requests are editor-only — viewers no longer see the action at all.

  Flagging something for deletion used to be read-tier, on the reasoning that whoever notices dead content usually can't delete it. In practice that handed the action to everyone who could merely _see_ a document — read-only collaborators, viewer stewards, and now anyone holding a read share grant — and produced requests from people with no stake in the content. Someone who cannot change a document has no standing to propose destroying it.

  Now: `POST /nests/:id/nodes/:nodeId/request-deletion` and `POST /nests/:id/request-deletion` require **editor** authority, meaning any of the three paths that already let someone change the target — nest-wide `write`, an editor steward row covering it, or a `write` share grant on it. A folder or nest flag additionally wants a **nest**-scope steward row: a row scoped to one document is no mandate over everything around it. Below that the answer is `403`, after the existing read check, so the gate never doubles as an existence oracle. Deleting outright is unchanged (owner/admin, or the document's author).

  The rule lives in one predicate (`canRequestDeletion`) shared by the REST routes and the `context_request_deletion` MCP tool, so the agent surface can't become the way around it.

  In the UI the action is withheld rather than offered and refused: no Delete entry on a document's ⋯ menu or list row for a viewer, no request affordance on a folder row, and no nest-level Delete for viewers or reviewer-only stewards.

- v1.17.0 — narrower sharing, a review queue that reads the same everywhere, and an editor that stops inventing versions.

  ### Governance

  - **Withdraw your own pending deletion request** — a requester can retract a flag they raised without waiting for a reviewer to reject it. The withdraw path sits at read tier deliberately: the person who filed it can always unfile it, even after the editor-only gate on _raising_ one (`src/governance/review-service.ts`, `src/governance/routes.ts`, `ui/src/components/DocumentEditor.tsx`).
  - **My Work reject requires feedback**, and both approve and reject now route through the shared `ReviewActions` component, so the dashboard and the document surfaces stop disagreeing about what rejecting means (`ui/src/components/Dashboard.tsx`, `ui/src/components/governance/ReviewActions.tsx`).
  - **One word for the negative action** — "Reject", replacing the three different names the same button carried across review surfaces (`ui/src/components/governance/ReviewActions.tsx`).
  - Reviewers opening a pending-review document land with comment mode already on, and authoring controls are withheld from viewers and reviewers rather than shown and refused.

  ### Search

  - **Viewer-accessible nests are covered by global search.** A nest reachable only through a viewer role was silently absent from cross-nest results — the search path resolved access differently from every other read (`src/nodes/search.ts`, `src/nests/service.ts`, `src/governance/access-guard.ts`, `src/app.ts`).
  - **Quick-open shows the matching snippet**, not just the title, so a hit in the body is legible without opening the document (`src/nodes/search.ts`, `ui/src/components/QuickOpen.tsx`).

  ### Editor

  - **A no-op Save no longer creates a version.** Pressing Save without edits used to mint a new document version; it now short-circuits and toasts instead (`ui/src/components/DocumentEditor.tsx`).
  - **Agent Schedule is validated per cron field position** and echoed back as a human-readable interpretation, instead of accepting anything and failing later (`ui/src/lib/schedule-validation.ts`, `ui/src/components/DocumentEditor.tsx`).
  - **Text color persists to markdown** and renders in both the viewer and the editor — it was previously an editor-only preview that was dropped on save (`ui/src/components/DocumentViewer.tsx`, `ui/src/components/MarkdownEditor/MarkdownEditor.tsx`).
  - The ``` code-fence shortcut fires on a blank line (`ui/src/components/MarkdownEditor/extensions/CodeBlock.ts`); the wiki-link popup has an empty state; New Document focuses Title and warns on Type reinterpretation.

  ### Performance

  - **The discovery cache stays warm across nest writes** instead of being dropped on every publish (`src/nodes/engine.ts`, `src/mcp/tools.ts`, `test/discovery-cache.test.ts`).

  ### Fixes

  - Folder share targeted the wrong path and broke the dialog layout; a write grant is now honoured in the UI rather than rendered read-only.
  - Doc/folder grantees can read the nest's Definitions glossary; viewer-role collaborators can export the portability `.zip`.
  - Root is excluded from the Overview folder count; nest summary card titles clarified; publication is confirmed after a new document auto-publishes.
  - My Work no longer flashes its empty state during the initial load.

- 45e11a6: Share a single document or folder from the UI — the human half of the grants model.

  Grants (share one document, or everything under one folder, with one person) already existed on the server and in MCP as `context_grant`, but the only way to use them was an API call. Sharing something narrower than a whole nest meant either handing over nest-wide collaborator access or writing a request by hand — the wrong thing was the easy thing.

  Added:

  - **Share this document** on a saved document's ⋯ menu, and a share icon on every folder row in the nest view. Both open one dialog: add someone by email, see who the target is already shared with, and revoke. Owner/admin only, matching the `/nests/:id/grants` routes. Sharing from the UI is **view-only** and has no role picker — the API and `context_grant` still accept `write`, and a grant made that way is labelled as editable in the roster, but nobody hands out edit rights by leaving a dropdown where it was.
  - **The recipient can now find it.** A grantee holds no nest-wide permission, so the nest was absent from their dashboard — being shared a document only worked if someone also sent the direct link. The nest is now listed for them as a viewer (`permission: "read"`, `roles: ["viewer"]`, `grant_only: true`), with the card scoped to their slice: `document_count` counts only the documents their grants cover, and the collaborator/steward roster comes back empty, so a one-document share never reveals the nest's size or its people. Grant-only nests stay out of the work inbox and `/stats` — those are governance surfaces over documents the grantee cannot read.
  - **Fixed: "Nest not found" when opening a shared nest.** Following the link failed even with a valid grant — the middleware admitted the caller, then `GET /nests/:id` rejected them for holding no nest-wide permission, and the nest page's review-queue read surfaced the same 404 as an error toast. The grant check now lives in the one permission helper every nest route shares, so the nest resolves once for all of them instead of being patched per handler, and the page skips the governance reads a grantee was never allowed to make (seven wasted 404 round-trips per load). Authority is unchanged: rename, delete, import and settings-write still demand `owner`/`admin`, the governance paths still refuse a grantee, and `resolveNestPermission` — what the per-node grant checks key off — still answers `none`.
  - `/llms.txt` now names `context_grant` and its arguments, so an agent reading the public manual can find the one-call path instead of inferring it.
  - `API.md` documents `GET/POST/DELETE /nests/:nestId/grants` — resolution rules, the bare-`nodes`-root rejection, and how grants behave on move/delete/export.

  Access is not stewardship: a grant lets someone reach exactly the granted document (or folder subtree) and nothing else in the nest, and confers no approval rights. Nothing was loosened — `resolveNestPermission` still returns `none` for a grantee, and every read past the card runs through the same grant checks as before.

### Patch Changes

- a0eaebc: Hide the definitions editor from viewers instead of refusing them after the click.

  The Definitions page rendered the full "Define term" form, plus per-row edit and delete buttons, to everyone who could open the nest — including read-only collaborators, public readers, and share grantees. Writes were already refused server-side (`POST`/`DELETE /nests/:id/definitions` are write-tier), so a viewer could fill in a term and a definition, press the button, and get a toast telling them it wasn't theirs to do. The page even documented that as the design.

  Viewers now get the glossary read-only: no form, no row actions, and an empty state that doesn't invite them to write one. The gate is derived from `deriveNestCaps` on the nest read every other nest screen already makes, and is deliberately `canManage || collabCanWrite` rather than the looser `canEditDocs` — the steward-editor bypass in the middleware covers `/nodes` routes only, so a nest-scope editor steward without a write collaborator row is refused here by the server too, and the UI now says so up front.

  No server change: the existing read-tier denial is unchanged and still covered by `test/definitions.test.ts`.

- 4be85f9: Resolve nest permissions in one query instead of six.

  Every node read, every MCP tool call and every dashboard card resolves the caller's permission, and `resolveNestPermission` did it a query at a time: the nest row, the caller's email, the collaborator row, the steward row, the shared teams, then one query **per team**. `isPublicReader` then asked the same questions over again for its own answer. Three of those round trips were the identical `SELECT email FROM users` — the license-admin check ran its own copy.

  Both now derive from `resolveNestAccess`, a single statement that left-joins the caller, their collaborator row, and existence probes for a steward row and a share grant onto the nest row. With the caller's email in hand, both admin checks (`isLicenseAdminEmail`, `isSuperAdmin`) are pure functions over it and cost nothing. Team membership can't be joined — it lives as JSON in `teams.members` — but `shared_teams` rides along on the same row, and the per-team loop became one `IN (…)` query, consulted only when the answer isn't already settled at admin/owner.

  Measured, collaborator on a private nest and steward on a public one:

  | call                                           | before | after |
  | ---------------------------------------------- | ------ | ----- |
  | `resolveNestPermission` (collaborator)         | 6      | 1     |
  | `resolveNestPermission` (steward, public nest) | 6      | 1     |
  | `isPublicReader` (steward, public nest)        | 5      | 1     |

  The middleware and the nest routes now read `hasGrant` off that same row rather than issuing their own lookup, so `hasAnyGrant` is gone; `effectiveAccess` returns the facts alongside the permission so the nest list and single-nest handlers stop re-resolving to answer "is this caller grant-only?".

  No policy change: resolution order, the highest-wins merge across collaborator/team/steward/public sources, the anon-commons rule and the `admin` short-circuit all behave exactly as before, and `resolveNestPermission` / `isPublicReader` keep their signatures for their ~40 call sites. A new `test/nest-access-resolution.test.ts` pins the merge per caller shape — owner, collaborator, steward, grantee, stranger, public reader, missing nest — and asserts both wrappers still agree with the fetch they now share.

- 5d5de0d: Remove the duplicated CLI/plugin surface — it now lives in the ContextNest repo.

  The `ctx` CLI and the agent plugins are consolidating upstream in [PromptOwl/ContextNest](https://github.com/PromptOwl/ContextNest) (`packages/cli`, `plugins/`, `.claude-plugin/`). The community server carried its own copy of that contract — install commands, a `ctx push` snippet, and a CLI section in the public agent manual — which is exactly the drift the Engine & CLI Sync Discipline in `CLAUDE.md` exists to prevent. Every published `ctx` invocation was a second place the CLI's flags and command surface had to stay correct.

  Removed:

  - The **CLI** tab in the nest Connect dialog (the `ctx push --server … --nest …` snippet and the `npm i -g @promptowl/contextnest-cli` install line).
  - The **CLI** client hint on the dashboard.
  - The `CLI (ctx)` row in the Guide's surfaces table, which pointed at the now-removed Connect tab.
  - The `## ctx CLI` section and the CLI package entry in the `/llms.txt` agent manual, plus the CLI scaffolding block in `README.md`.

  No server behavior changes. MCP and the REST API — the community server's own surface — are untouched, and remain the documented way for an agent to read and write a nest remotely. Anyone wanting the CLI installs it from upstream, where its documentation is now the single source of truth.

## 1.16.1

### Patch Changes

- Drop four MCP catalog divergences that engine 2.1.0 resolved upstream.

  The catalog-conformance guard is exact in both directions: an undocumented mismatch fails, and so does a documented one that stops happening. Engine 2.1.0 tripped the second half. `context_create` and `context_update` now have `status` and `checkpoint` in the catalog output, `context_delete` declares the echoed `title`, and `NODE_TYPES` covers `table` and `agent` — all four were recorded here as divergences with a note that upstream needed to decide. It did.

  The entries are gone. The remaining divergences are untouched: `external_edit_pending` is still outside the engine's status enum, and `context_versions` still has no keyframe/content-hash/chain-hash model to report. The `table` and `agent` fixture nodes stay seeded so the widened type enum keeps being exercised rather than assumed.

## 1.16.0

### Minor Changes

- 10fc217: Hand folder import to the engine, and upload it in batches instead of a stream.

  Importing a folder failed with a bare "Import failed" and no reason, and spent a long time apparently doing nothing before it started. Three separate causes.

  **The failures had nowhere to surface.** Import streamed NDJSON progress over `POST /nests/import?stream=1`, which commits HTTP 200 _before_ any of the work runs. Every real failure therefore arrived as a successful response carrying an error line the client often never reached, and a buffering proxy would swallow the progress lines the stream existed to deliver in the first place. The streaming endpoint is gone. The upload now goes up in ~4MB chunks as ordinary JSON requests, each with a real status code and a real message — which also keeps a large folder under the request-size limits a single body was hitting. `registerImportedDocuments` used to `return 0` when the vault scan failed, which reported a broken vault as a successful import of an empty folder; it now throws.

  **The server did the engine's job, twice.** Import scanned the vault itself, then rewrote every document to stamp the importing user as `author`, and only then asked the engine to publish — which rewrites each document again. On a Cloud Storage mount that is two extra network round trips per document before publishing has even started. The engine's `context_import` now owns the whole flow: the community server writes nothing to the vault, it hands files to the engine (`files[]`), stages each chunk without publishing, and makes one `discover` call at the end that scans, stamps, publishes under a single checkpoint and returns the per-document detail needed for governance rows.

  **The browser read files one at a time.** Scanning a picked folder awaited each `file.text()` in sequence, which is the delay users saw _before_ an import appeared to begin. Reads are now batched, and sibling directories are walked in parallel.

  **Importing a folder no longer publishes documents that never asked to be published.** Previously a file with no `status:` in its frontmatter — an ordinary hand-authored note — was published on import and became AI-visible. Now only files that explicitly say `published` or `approved` are published; everything else is imported as a draft and waits for a human to approve it, with `status: draft` written down rather than left implied. Importing a plain Obsidian vault therefore yields drafts, not a published nest. Nests exported from ContextNest are unaffected: their documents carry an explicit status, so a round-trip still comes back published.

  Two further behaviours worth calling out:

  - An imported vault's `.versions/` history is preserved. A document whose version chain will not reconstruct now registers as a draft with its history intact, instead of having that history deleted so it could be republished from a fresh keyframe.
  - A failed upload deletes the half-filled nest rather than leaving it on the dashboard with silently missing documents.

  Requires `@promptowl/contextnest-engine` 2.1.0 for the `files[]` / `publish` / `discover` inputs on `context_import`.

- Converge the MCP and REST surfaces on the engine's operation catalog, cache the UI's reads, and make the board and dashboard usable at scale.

  ### MCP & engine convergence

  - **`structuredContent` on the eight tools `ctx` drives** (`src/mcp/tools.ts`, `src/mcp/routes.ts`, `src/mcp/server-routes.ts`) — tool results now carry a machine-readable payload alongside the prose, so a client no longer has to parse a human sentence to learn what happened. A conformance test pins every emitted shape to the engine's operation catalog (`test/mcp-catalog-conformance.test.ts`), so a drift between this server and the engine fails the suite instead of reaching a client.
  - **Denials and misses are errors, not prose** (`src/mcp/tools.ts`) — a permission denial and `context_get`'s not-found now set `isError`, which an agent can act on; previously both arrived as an ordinary successful result whose text happened to say no.
  - **`context_update` and `context_versions` accept `id`** (`src/mcp/tools.ts`) — an agent that already holds a node id no longer has to round-trip through a title, and a call that sends both echoes the resolved title rather than the one it guessed with.
  - **`context_get` stops pairing draft frontmatter with an approved body** (`src/mcp/tools.ts`) — the two came from different reads, so a document mid-review could be returned describing itself as a draft while carrying approved content.
  - **`context_overview` respects stewardship** (`src/mcp/tools.ts`, `test/overview-access.test.ts`) — the overview listed nodes the caller had no read grant on.
  - **Create, update, read, list and query run through the engine** (`src/nodes/service.ts`, `src/nodes/engine.ts`, `src/mcp/tools.ts`) — the community server no longer keeps its own copies of these operations. Document creation, updates, single-node reads, browsing and selector queries all go through the engine's canonical ops, which is what keeps the CLI, MCP and REST surfaces answering the same way. Requires `@promptowl/contextnest-engine` 2.1.0.

  ### Search & performance

  - **Search nests and documents from the dashboard** (`src/nodes/search.ts`, `src/app.ts`, `ui/src/components/QuickOpen.tsx`, `ui/src/lib/nest-search.ts`) — quick-open used to work only inside a nest; it now spans every nest the caller can read, and is no longer armed on pages where there is nothing to open. The cross-nest search fans out instead of walking nests in sequence, and logs the nests it had to skip rather than silently returning short results.
  - **A shared read cache for the UI** (`ui/src/lib/queries.ts`, `ui/src/lib/query-provider.tsx`, `ui/src/lib/api.ts`) — navigating back and forth re-fetched everything. Every structural GET and every document body now goes through one cache, with writes invalidating only the scope they touched (`test/nest-ui-cache.test.ts`).
  - **Discovery is cached and nest deletes are async** (`src/nodes/service.ts`, `test/discovery-cache.test.ts`) — a vault scan per request was the floor on every read; deleting a large nest no longer holds the request open.
  - **Import publishes in one batch** (`src/nodes/service.ts`, `src/shared/batch.ts`) — importing a folder paid one engine round trip per document. Publishing is batched behind a single shared helper, and a throw mid-batch no longer wipes healthy history.
  - **Filter the node listing over REST** (`src/nodes/query-routes.ts`, `test/list-filters.test.ts`) — the client was fetching a whole nest to show a filtered slice of it.

  ### Security

  - **CSP `frame-ancestors` clickjacking guard** (`src/app.ts`, `src/config.ts`, `src/shared/artifact-sandbox.ts`) — responses now carry a frame-ancestors policy, configurable for deployments that legitimately embed the UI, and served artifacts are sandboxed.
  - **Unmatched routes return a JSON 404** (`src/app.ts`, `test/spa-fallback-404.test.ts`) — the SPA fallback answered every unmatched path with the HTML shell, which broke MCP remote auth discovery: a client asking for a JSON discovery document got a page of markup and no way to tell it had missed.

  ### Board & workspace

  - **Reorderable, remembered board columns** (`ui/src/components/MaturityBoard.tsx`, `ui/src/lib/board-dimensions.ts`) — column order survives a reload, tag columns can be added and removed, and layout is scoped to the dimension it was arranged for instead of leaking across status/folder/tag views.
  - **The board uses the page width** (`ui/src/components/NestPageHeader.tsx`, `ui/src/components/MaturityBoard.tsx`) — the shell was narrow enough to force horizontal scrolling with columns to spare, and the external-edit status column was unlabelled.
  - **Helper text reads as points, not paragraphs** (`ui/src/components/MaturityBoard.tsx`, `ui/src/components/WorkflowsView.tsx`) — long continuous lines are split one point per line.
  - **Unloaded stats show a skeleton, not `0`** (`ui/src/components/ui/count-skeleton.tsx`, `ui/src/components/Dashboard.tsx`) — a dashboard mid-load claimed the user had nothing.

  ### Governance & documents

  - **"Reject" is the word for every negative verdict** (`ui/src/components/governance/ReasonDialog.tsx`, `ui/src/components/governance/ReviewQueue.tsx`) — "Decline" and "Reject" were used for the same action in different places. The review queue's empty state is also scoped to the reader's own review work, so an empty queue no longer reads as though the nest has nothing pending.
  - **`PATCH` on tags replaces instead of merging** (`src/nodes/service.ts`, `test/node-tag-removal.test.ts`) — a removed tag reappeared as soon as the document was reopened, because the write merged the incoming list into the stored one.
  - **Names are validated before they are submitted** (`ui/src/lib/nest-name.ts`, `src/nodes/service.ts`, `test/node-title-length.test.ts`) — a nest, folder or document title consisting only of punctuation is refused at the form rather than accepted and rendered blank.
  - **Rejected and unpublishable imported documents unstick** (`src/nodes/service.ts`, `test/rejected-node-edit.test.ts`) — a document whose version chain would not reconstruct could not be edited back into a publishable state.
  - **The vault re-indexes on delete, and approvals publish through the engine** (`src/nodes/service.ts`, `test/delete-reindex.test.ts`) — a deleted document lingered in query results until the next full scan.
  - **The approved-only view is reachable** (`src/nodes/service.ts`) — and approved versions are scanned once rather than per document.

  ### Fixes

  - Duplicate workflow edges are refused, and parallel wires between the same two nodes fan out instead of drawing on top of each other (`src/workflow/edge-routes.ts`, `ui/src/components/WorkflowsView.tsx`).
  - Coverage-gap tags in the ontology graph are clickable (`ui/src/components/OntologyGraphView.tsx`).
  - Duplicate Postgres connections are no longer opened per request (`test/db-postgres.test.ts`).
  - Notification digest batching windows widened so a burst stays one digest instead of fragmenting (`src/notify/email-render.ts`, `test/notify-digest.test.ts`).

### Patch Changes

- 1857c24: Record the verdict when an external edit is approved or rejected.

  Rejecting a direct filesystem edit left no trace. The document's history showed the approval of such an edit — the engine commits a version for it, and the server mirrors that into `node_versions`, which is what the history panel reads — but a rejection commits nothing, so the reviewer, the time and the reason were unrecoverable from the audit trail.

  The record already existed and was being discarded. `approveSuggestion` and `rejectSuggestion` each build a chain event carrying the acting reviewer, a timestamp, and the rejection reason or approval comment, return it, and persist nothing; this server read only the event id for its response. The verdict is now appended to the engine's own append-only chain-event log, so it survives without a new table, a migration, or a version number.

  A rejection still mints no version — it changes no content, and numbering one would renumber the chain for an event that never touched the document.

  `GET /nests/:nestId/nodes/:nodeId/versions` gains `externalEditVerdicts` alongside `versions`, and the version-history panel lists rejected external edits above the versions. The approve and reject endpoints now return `historyRecorded`, so a verdict that failed to reach the audit log is not reported as a clean success.

  The rejected content itself is unchanged: the engine keeps it permanently under `_archive/rejected/`. Surfacing that diff in the UI needs a read API the engine does not expose yet.

## 1.15.0

### Minor Changes

- a6661ff: Native PromptOwl connection: accept the short-lived `scope: "mcp"` service ticket on the per-nest `/nests/:id/mcp` transport (in addition to `/index`, server-level `/mcp`, `POST /context`, and `GET /nodes`), so a PromptOwl block granted read & write on one nest can reach that nest's write tools. Add two server-level bootstrap writes — `nest_create` and `context_create` — to the cross-nest `/mcp`, each gated by the same per-user write checks, suspend kill-switch, and license gate the per-nest path enforces. The MCP ticket and the one-click SSO login ticket are now mutually exclusive: `/auth/sso` refuses an `mcp`-scoped ticket and the MCP middleware refuses a ticket carrying a `jti`.
- e675f73: Prime documents: a per-document and per-tag review gate, so a nest no longer has to choose between reviewing everything and reviewing nothing. A **prime** document always goes through draft → pending → approved — it is the one thing `allow_self_approve` does not bypass, so even an owner's edit to the sales playbook lands as a draft.

  Whether a document is prime resolves in the existing steward scope order, **document → tag → nest**: a Prime switch in the document editor (owner/admin only, where `false` exempts one doc from an otherwise-prime tag), then the nest's configurable prime tags (`prime-document` by default), then not prime. A new per-nest `prime_only_review` setting flips a governed nest's default to self-publish so only prime documents queue for review; it is off by default, so existing nests keep their current posture on upgrade. Prime documents carry a badge in the nest's document list, and both settings are exposed on `GET`/`PATCH /nests/:id/settings` alongside `prime` on node create/update.

- Deletion requests as a first-class governance flow, a configurable maturity board with a reworked nest workspace, and MCP delete/move tools backed by a node-create path that no longer races itself.

  ### Deletion requests

  - **Request deletion of a document, folder or nest** (`src/db/migrations.ts`, `src/db/migrations.postgres.ts`, `src/governance/review-service.ts`, `src/governance/routes.ts`, `src/app.ts`) — a member without delete rights no longer has to ask an admin out of band. A new `deletion_requests` table keyed by target type carries the request through the same approve/reject vocabulary as a review, with the target resolved segment-aware so a folder named `policy` never matches `policies/` (`src/governance/title-resolver.ts`). Honouring the folder on approval is gated behind owner/admin, so a reviewer can clear a request without cascading a delete they were never entitled to.
  - **One Delete action, permission picks the dialog** (`ui/src/components/NestView.tsx`, `ui/src/components/DocumentEditor.tsx`, `ui/src/components/governance/ReasonDialog.tsx`, `ui/src/components/Dashboard.tsx`) — the same button either deletes or opens a reason prompt depending on what the caller may do; authors can delete their own documents outright, and a target with a request already open shows a pending badge to the requester instead of appearing untouched.
  - **Notifications on both ends** (`src/governance/notify-service.ts`, `src/notify/dispatch.ts`, `src/notify/email-render.ts`, `src/db/backfill.ts`) — admins hear about a new request, requesters hear the verdict. A one-shot backfill fills in notification titles that predate the change so old rows don't render blank.
  - **Same flow from an agent** (`src/mcp/tools.ts`) — a deletion an MCP client isn't permitted to perform is filed as a request rather than refused.

  ### Nest workspace

  - **Configurable maturity board** (`ui/src/components/MaturityBoard.tsx`, `ui/src/lib/board-dimensions.ts`) — a per-nest board that groups documents by lifecycle status, folder, or tag, with drag-to-move on the folder dimension. Columns come from the real lifecycle statuses rather than an invented set, and folder keys drop the `nodes/` prefix so the headers read as paths a user recognises.
  - **View switcher and a shared page header** (`ui/src/App.tsx`, `ui/src/components/NestPageHeader.tsx`, `ui/src/components/NestView.tsx`) — Documents, Board, Graph, Definitions and Workflows share one header and one spacing scale instead of each page inventing its own.
  - **Search moved into the header** (`ui/src/App.tsx`) — reachable from every nest page instead of only from the Documents list.
  - **Clickable tags and breadcrumbs** (`ui/src/App.tsx`, `ui/src/components/DocumentEditor.tsx`, `ui/src/components/OntologyGraphView.tsx`) — a nest-scope enabler lets a tag or breadcrumb segment navigate back into a filtered document list.
  - **Documents default to "Recent activity"** (`ui/src/lib/node-sort.ts`, `ui/src/components/NestView.tsx`) — the list opens on what changed last rather than alphabetical order.

  ### MCP & node integrity

  - **`context_delete` and `context_move`** (`src/mcp/tools.ts`, `src/nodes/service.ts`) — agents can delete and move documents through the same permission checks the REST routes enforce; an ambiguous title is refused rather than resolved to a guess. Resolving a node by id now hits the record directly instead of scanning the vault.
  - **Create no longer collides with itself** (`src/nodes/service.ts`) — creates serialize per node id and fail closed on the id check, a create that would collide with an existing node is refused, node-keyed rows no longer outlive the document they described, and the move-destination and duplicate-title races are closed.
  - **Approvers can move and delete a node under review** (`src/nodes/service.ts`) — the review lock stopped the one role able to resolve the review.
  - **Authors can find their own unsubmitted drafts** (`src/governance/version-service.ts`, `src/app.ts`, `src/mcp/tools.ts`, `ui/src/components/Dashboard.tsx`) — a draft that was never submitted was invisible to everyone including the person who wrote it.
  - **Document titles bounded at 120 characters** (`src/nodes/service.ts`, `ui/src/components/DocumentEditor.tsx`) — an unbounded title overflowed the breadcrumb and every list that rendered it.

  ### Fixes

  - The write path records why it skipped review instead of guessing a reason (`src/nodes/service.ts`, `src/nests/service.ts`).
  - Wiki links resolve by id, title or slug inside the review modal, matching the editor (`ui/src/components/NestView.tsx`).
  - Server timestamps without a zone read as UTC rather than local time (`ui/src/lib/dates.ts`).
  - The document title field is labelled and marked required instead of looking like static text (`ui/src/components/DocumentEditor.tsx`).
  - Long board card titles wrap instead of overflowing their column (`ui/src/components/MaturityBoard.tsx`).
  - Entering a nest folder-scoped opens Documents rather than the last view (`ui/src/components/NestView.tsx`).

- ba11aba: Per-version change logs instead of full-body copies. The version list (`GET /nests/:id/nodes/:nodeId/versions`) now returns each version's stored unified diff rather than reconstructing every body — opening the history panel of a long-lived document no longer replays the whole chain once per row and ships N full copies of the text. One body is fetched on demand from the new `GET /nests/:id/nodes/:nodeId/versions/:version`, which answers `200` with `content: null` when a version's chain can no longer be replayed, so one unreadable row doesn't fail the panel.

  Three fixes ride along. Draft saves now number through the engine's `nextVersion()` instead of the SQLite row count, closing the case where a DB lagging `history.yaml` grafted a second chain onto the first (duplicate versions, overwritten keyframes, "(no content)" from the graft point on) — a gated one-shot startup pass re-anchors documents already in that state and moves inline patches out into standalone `v{N}.diff` files. A duplicate `/versions` handler that shadowed the governance route is removed, so `resolvedBy` reaches the UI. And the diff viewer's line numbers no longer skip two, having learned to read the engine's `Index:` / `===` preamble as a header.

  Both version endpoints now take the same node-level read check as the document itself (`403` when the caller can't read the node). The list handler never had it, so on a public nest an anonymous reader could pull the change logs — and, through the new per-version endpoint, the reconstructed body — of a document that never cleared review, bypassing the approved-only rule public reads are otherwise held to.

  Requires `@promptowl/contextnest-engine` 1.3.0.

### Patch Changes

- 9447efe: Moving a document that isn't published no longer fails. A document stored with an empty tag list reads back with an undefined `tags` value, which the YAML serializer refuses to write — so every draft and pending-review move errored out while published documents (already cleaned by the publish path) moved fine. The same clean now runs on every write of a document that came from storage, which also covers the two import paths that reset a broken version chain or persist import metadata. The Documents list stops hiding "Move to folder" on a document awaiting review: owners, admins, and reviewers assigned to it are the callers the server already lets move one, and they now see the action.

## 1.14.0

### Minor Changes

- v1.14.0 — Microsoft Teams notifications, direct email to the people an event concerns, portable nest export/import, drag-and-drop document moves, and authors editing their own pending reviews.

  ### Notifications

  - **Microsoft Teams connector** (`src/notify/msteams.ts`, `src/notify/webhook.ts`, `src/notify/dispatch.ts`, `ui/src/components/SettingsPage.tsx`) — a second server-wide connector at full parity with Slack: the same governance events (review requested / approved / rejected, collaborator added, per-nest burst digests) post to a Teams channel as Adaptive Cards, configured via `MSTEAMS_WEBHOOK_URL` or the Settings card. Per-nest connector rows accept `channel: "teams"` with the same per-event filtering and `env:KEY` URL indirection as Slack. Delivery is fire-and-forget with a short timeout so a Teams outage never slows or fails the action that triggered it, and every user-controlled string in a card is escaped so a nest or document name cannot inject markup or links. The setting is named `msteams_*` because "teams" already means user groups in this product. `CONFIGURATION.md` documents creating the webhook through the Workflows (Power Automate) app, since Microsoft retired the classic Office 365 incoming-webhook connectors.
  - **Send test on the connector cards** (`src/app.ts`, `src/notify/webhook.ts`, `ui/src/components/SettingsPage.tsx`) — new `POST /admin/settings/test-notification` posts a message to the saved Slack or Teams webhook and reports whether it landed (200, 502 with the webhook's own reason, 400 for an unknown channel), so an admin can confirm a hook without waiting for a real governance event. The test renders through the same `formatBody` the live paths use, so what you see in the test is the real wire format. The route is gated on `serverAdminAllowed` — the same guard as reading and saving the webhook — instead of the license-admin-only check that previously 403'd a superadmin who could edit the URL but not test it.
  - **Emails go to the person the event concerns** (`src/notify/email.ts`, `src/notify/email-render.ts`, `src/governance/notify-service.ts`, `src/auth/routes.ts`, `src/nests/sharing-service.ts`, `src/governance/stewardship-service.ts`) — until now every notification email went to the shared `NOTIFY_EMAIL_TO` team inbox. A new direct-recipient send path emails the individuals involved: the invitee gets their nest invite (plus a Hootie inbox row surfaced by ContextNest Desktop), a new teammate gets their sign-in email carrying the one-time temporary password, every newly-assigned steward is told their role and scope, reviewers are emailed on submit, the submitter is emailed the verdict, and team members are emailed when their team is shared onto a nest. The per-status email copy collapsed into one status-keyed template table and the "shared" copy now addresses the recipient in the second person. All sends are best-effort — a dead SMTP never fails the invite, share, or review. The SMTP path gained a connection pool, a per-second rate limit, and backoff retry on provider throttle replies so a reviewer fan-out cannot trip a "too many emails" 550.
  - **Email sign-off** (`src/notify/email-render.ts`) — the "Automated governance notification" footer is gone and emails sign off as Community Nest.

  ### Nest portability

  - **Export a nest as a portable bundle** (`src/nests/bundle-service.ts`, `src/nests/routes.ts`, `ui/src/components/ConnectModal.tsx`) — `GET /nests/:id/export?format=bundle` (owner/admin) streams a `.zip` of the nest's documents plus engine version history (`.versions`) and nest config, so a nest can move to another ContextNest host. Documents are serialized from their approved/published state so they re-import published rather than as drafts; `?includeDrafts=1` also ships unapproved drafts, offered as an "Include draft documents" toggle in the Connect dialog's new Export dialog. Identities, attribution, and the governance overlay (stewards, reviews, comments, definitions, edges, grants) deliberately do not travel — the importer owns and re-governs the new nest. When an approved version cannot be reconstructed the document is skipped rather than shipping working-copy bytes stamped `status: published`.
  - **Import a bundle through the existing importer** (`ui/src/components/ImportFolderModal.tsx`, `ui/src/lib/markdown-split.ts`, `src/fs/vault-import.ts`) — the Import dialog gains a source selector (folder vs file) whose file picker accepts an exported nest `.zip` (expanded client-side), loose markdown/text files, or a whole-nest "Export as markdown" file split back into individual documents. Everything routes through the existing `POST /nests/import`; there is no second endpoint. `.context` is allowed alongside `.versions` through the import path so nest config and version history survive the round trip.

  ### Governance

  - **Authors can revise their own pending-review submissions** (`src/nodes/service.ts`, `src/governance/review-service.ts`, `src/shared/node-write-lock.ts`, `ui/src/components/DocumentEditor.tsx`) — submitting a document used to lock its own author out with a 423 until a steward ruled, forcing withdraw-and-resubmit to fix a typo. The author may now keep editing: the edit lands as a new draft version through the engine's normal hash-chain append and the open review repoints onto it — same review row, no re-notify, no duplicate — so the steward reviews the final edited version. Non-authors stay locked, and an auto-publishing owner editing their own pending review stays in review rather than self-approving past it. The repoint runs in a single transaction so the review pointer and version status can never disagree, and the editor shows the author a "still under review" notice while they revise.
  - **Review resolution serialized against author edits** (`src/shared/node-write-lock.ts`, `src/governance/review-service.ts`, `src/governance/routes.ts`, `src/mcp/tools.ts`) — approve/reject/cancel now take the same per-node write lock as `updateNode` and read the current version inside it, instead of resolving against a version read in the route before the operation ran. A concurrent author edit can no longer land between the read and the resolution, orphaning the fresh revision. REST and MCP approve/reject also echo the version actually resolved rather than a stale pre-read.

  ### Documents

  - **Drag-and-drop documents into folders** (`ui/src/components/NestView.tsx`) — drag a document onto a folder to move it, with a loading toast that swaps to success carrying an Undo action, and a keyboard-accessible "Move to folder" menu item and dialog behind the same mover so the flow is not drag-only. Document rows act as drop proxies for the folder they sit in, hovering a collapsed folder for ~600ms springs it open so nested targets are reachable mid-drag, and invalid targets (a document's current folder) show the no-drop cursor instead of highlighting. Move permission mirrors the edit gate exactly — stewardship scope plus the pending-review lock. Folder-onto-folder is intentionally not implemented: the server moves one document per call, so it would be N non-atomic moves.

  ### Fixes

  - **Discard actually discards** (`ui/src/components/DocumentEditor.tsx`, `ui/src/lib/draft.ts`) — blur-autosave wrote to the server, and blurring a field to click the back arrow fired that write before the "Unsaved changes" dialog appeared, so Discard only navigated away and left the edit saved (and spun up one version per field exit). Blur now parks edits in localStorage; the server is written only on an explicit Save or Save-and-leave, and Discard clears the parked draft and reverts to the loaded snapshot. Reopening a document restores its draft only when it was taken from the version just loaded — a newer server copy wins — and the draft store evicts the stalest other draft to fit, reporting failure so the editor can warn that a reload would lose the edits.
  - **Toggle blocks render a working disclosure control** (`ui/src/components/MarkdownEditor/editor-styles.css`, `ui/src/components/MarkdownEditor/extensions/Toggle.ts`) — TipTap renders a `div[data-type="details"]` rather than a native `<details>`, so the CSS targeting `.ProseMirror details` never matched: the chevron had no styling and the summary fell back to a list-item disc, reading as a stray bullet with no way to expand. The CSS retargets the data attribute, the chevron rotates on open, and a single click on the summary header toggles the block (double-click still edits the header text).
  - **Slack review events no longer post twice** (`src/notify/dispatch.ts`) — review events fired down both the immediate dispatch path and the debounced digest, and both hit the same server-wide Slack webhook. The implicit server-slack connector now carries the same digest guard Teams already had, so the digest owns review events and dispatch keeps only `run_failed`.
  - **Direct-recipient emails stay out of the team digest** (`src/notify/notify.ts`) — the email opt-out was all-or-nothing per debounce window, so an invite or verdict sharing a window with a non-skipped event still had its line folded into the team digest. The digest body is now built from non-skipped events only; Slack and Teams still receive everything.
  - **Multi-recipient emails use Bcc** (`src/notify/email.ts`) — a reviewer fan-out or team share put every address in the To header, leaking the roster to every recipient. Two or more recipients now go out via Bcc; a single recipient is unchanged.

  ### CI

  - **Auto-deploy dev on merge to development** (`.github/workflows/deploy-dev.yml`) — a workflow that builds the image and deploys the `community-nest-dev` Cloud Run service when a PR merges into `development`, mirroring the manual `deploy-dev.ps1` step for step (service account, GCS nest volume, Cloud SQL, VPC, scaling, public access). Secrets moved out of the script into `DEV_*` repository secrets, leaving `PROD_*` free for a later main pipeline; deploys serialize rather than cancelling in flight so a second merge cannot interrupt a docker push or Cloud Run rollout mid-way.

## 1.13.0

### Minor Changes

- v1.13.0 — dashboard cleanup, faster My Work, governance auto-publish, and safer email/upload handling.

  ### Governance

  - **Auto-publish owner & admin edits** (`src/nodes/service.ts`, `ui/src/components/NestSettingsModal.tsx`) — the nest "Allow self-approve" flag is redefined as an owner/admin governance bypass: with it on, create/update by an owner or admin publishes immediately instead of landing as a draft awaiting review. Editors and reviewers are unchanged (still draft → submit → review). Applies across REST and MCP via the shared node service, respects the pending-review edit lock, and the setting is renamed to "Auto-publish owner & admin edits".
  - **Approval inbox hidden from non-approvers** (`src/governance/review-service.ts`) — the `/me/work` "waiting on me" bucket previously listed pending reviews from nests where the caller was only an editor or viewer, showing an Approve/Reject affordance the server would reject. It is now filtered to nests the caller can actually approve in, resolved per distinct nest and cached briefly so the polled inbox stays cheap.

  ### Dashboard & My Work

  - **Nests and My Work in tabs, faster load** (`ui/src/components/Dashboard.tsx`, `ui/src/lib/api.ts`) — dashboard annotate runs in parallel and My Work uses a single visible-nests query with a scoped review queue and paginated inbox.
  - **Delete unwanted unsynced folders** (`src/nests/unsynced-service.ts`, `src/nests/routes.ts`, `ui/src/components/Dashboard.tsx`) — new `DELETE /nests/unsynced/sync` (server-admin gated, same safe-name and live-nest-root guards as sync) plus a confirmed Delete button on each unsynced card, so leftover imports can be removed instead of only synced.
  - **Importer + date on imported nest cards** (`ui/src/components/Dashboard.tsx`) and the stray "0" / duplicate Overview stat tiles on non-imported cards are gone.

  ### Teammates & nests

  - **Teammate list polish** (`ui/src/components/TeammatesPage.tsx`) — a "You" badge, search, and role filter.
  - **Private nests stay private** (`src/nests/service.ts`) — admins no longer see other users' private nests in the list.

  ### Fixes

  - **Email validation hardened** (`src/config.ts`, `src/auth/routes.ts`, `ui/src/components/*`) — `isEmailish` delegates to zod's email validator (rejecting junk like `*'/*'/8////@gmail.com`) while keeping the explicit CR/LF reject to close header-injection shapes; the UI validates email before adding a collaborator, steward, or team member.
  - **Video upload cap** (`src/config.ts`, `src/nests/asset-routes.ts`) — default 30 MB, configurable via `VIDEO_MAX_MB`, kept under Cloud Run's request-body limit so oversized videos fail with a clear message instead of a bare 413.
  - **Editor** (`ui/src/components/MarkdownEditor/MarkdownEditor.tsx`) — usable "Turn into Toggle" and the block menu survives paste.
  - **Draft publish-in-place** (`src/nodes/service.ts`) — upsert the version on publish-in-place to avoid a UNIQUE clash.
  - **Postgres counts** (`src/governance/review-service.ts`, `src/nests/service.ts`) — review-queue and nest-list totals are coerced to `Number` so counts are correct on Postgres.

## 1.12.0

### Minor Changes

- v1.12.0 — reliable external MCP connections, a tabbed dashboard, and a UI read cache that ends the constant reloading.

  ### MCP & connections

  - **Collaborator MCP connections unblocked** (`src/app.ts`, `src/mcp/tools.ts`, `src/auth/routes.ts`, `ui/src/components/ConnectModal.tsx`) — external clients (PromptOwl, Claude Desktop, Cursor) intermittently showed "no tools found" for users with valid access. The per-nest transport gate now runs at read tier (MCP Streamable HTTP is always POST; mutating tools re-check their own permission inside `runTool`), middleware denials on the MCP path return a proper JSON-RPC error envelope with an actionable reason instead of plain `{error}` JSON, and the Connect dialog mints a user-level key instead of silently nest-scoping the account's single key (rotate accepts `nest_id: null` to clear a stale scope). Backed by a full role-permission matrix suite (`test/mcp-permission-matrix.test.ts`).

  ### Dashboard

  - **Nests and My Work split into tabs** (`ui/src/components/Dashboard.tsx`) — with a large review backlog the stacked My Work list pushed the nest grid below a huge scroll; nests stay the default tab.
  - **Faster dashboard load** (`ui/src/components/Dashboard.tsx`, `ui/src/lib/api.ts`) — banner counts derive from the nest list's `document_count` instead of the slow `/stats` round-trip, and `/unsynced` + `/me/work` no longer gate the page loader; they stream in as they land.
  - **AI Ready card no longer shows 0 for live documents** (`ui/src/components/Dashboard.tsx`) — the count now includes `published` alongside `approved`, matching `LifecycleStatusBadge`.

  ### UI read cache

  - **Structural nest reads cached** (`ui/src/lib/api.ts`) — a 30s in-memory cache with in-flight dedupe for the slow-changing GETs (`listNodes`, `listNests`, `getNest`, `getNestSettings`) stops large nests from re-fetching everything on every navigation. True stale-while-revalidate (expired entries paint instantly and revalidate in the background), a generation counter closes the stale-after-edit race, and any successful mutation under `/nests/{id}` — including streaming import and folder sync — busts the affected cache plus the nests list. The cache clears on every auth transition so a user switch is never served the previous identity's data (`ui/src/auth/AuthContext.tsx`). Live document bodies, search, and feeds are intentionally uncached.

  ### Fixes

  - Invited badge cleared on every sign-in flow — PromptOwl device flow, SSO ticket, and OIDC logins left `is_invited=1`, so a stale badge lingered and a later re-invite could clobber an active account; the clear moved into `createSession`, the one point all browser sign-ins route through (`src/auth/sessions.ts`).

## 1.11.0

### Minor Changes

- v1.11.0 — teams as shareable member groups with PromptOwl sync, OIDC SSO, a governance activity feed, superadmin management from the UI, video assets, and type-appropriate editors.

  ### Teams & sharing

  - **Teams — shareable member groups with per-member roles** (`src/governance/teams-service.ts`, `src/governance/team-routes.ts`, `src/nests/nest-team-routes.ts`, `ui/src/components/TeamsPage.tsx`, `ui/src/components/TeamShareManager.tsx`) — teams as first-class member groups, attachable to nests from the share dialog with per-member roles and team-aware access resolution. Management is role-gated, roster writes are atomic against the resolved account email, and sharing a team onto a nest requires editor+ plus a relationship to the team (view-only members can no longer attach a team the owner can't undo).
  - **PromptOwl team import + one-click sync** (`src/governance/promptowl-teams.ts`, `ui/src/components/PromptowlTeamsPanel.tsx`) — import PromptOwl teams into Community and keep them synced with one click, gated behind a `PROMPTOWL_TEAMS_ENABLED` settings flag with live-refreshing settings.

  ### Authentication

  - **OIDC SSO — Microsoft Entra ID + Google** (`src/auth/oidc.ts`, `ui/src/components/Login.tsx`, `ui/src/components/SettingsPage.tsx`) — superadmin-configurable OIDC sign-in with issuer presets, RP-initiated logout, graceful JIT provisioning, RS256 pinning, an `email_verified` policy, per-endpoint rate limits with fetch timeouts, and an SSO-only sign-in configuration.
  - **Department auto-tagging** (`src/config.ts`, `src/nodes/service.ts`) — optional department tags sourced from the OIDC department claim, with case-insensitive dedupe; claim capture never fails login.

  ### Governance & admin

  - **Activity feed in the review queue** (`src/governance/feed-service.ts`, `ui/src/components/governance/ReviewQueue.tsx`) — comments join changes in the review queue, with a counts-driven chip, load-more paging, parallel `canReview` resolution, and a feed license gate.
  - **Superadmin management from the UI** (`src/app.ts`, `ui/src/components/TeammatesPage.tsx`) — DB-backed grant/revoke of superadmins inline on the user card; superadmin peers are protected from reset/remove, grant races return 409, and revoke is hidden on your own row.

  ### Documents & editor

  - **Video assets + editor media upload** (`src/nests/asset-routes.ts`, `ui/src/components/MarkdownEditor/MarkdownEditor.tsx`, `ui/src/components/DocumentViewer.tsx`) — nest assets accept mp4/webm video alongside images with per-type size caps (images 10 MB, video 100 MB) enforced without raising the global request cap; the editor's Upload menu becomes "Image or video" with drag-drop, and both editor and read view render same-origin asset video URLs as an inline player. Asset serving sends `X-Content-Type-Options: nosniff`.
  - **Type-appropriate editors** (`ui/src/components/TableSourceEditor.tsx`, `ui/src/lib/csv-table.ts`) — source editing for tool and table nodes, with spreadsheet paste, CSV/TSV upload via a shared upload helper, and the editor locked during in-flight uploads.
  - **Raw node fetch** (`src/nodes/routes.ts`, `src/shared/artifact-sandbox.ts`) — `?format=raw` returns node bodies directly, with artifact responses sandboxed and `nosniff` on every raw path.
  - **Author + collaborators on documents** (`ui/src/components/AuthorshipChips.tsx`) — author and collaborator chips on document cards and details; the roster is withheld from public readers.
  - **Nest rename** (`ui/src/components/RenameNestDialog.tsx`) — rename a nest from the dashboard or nest view; the dialog sends only dirty fields and no longer clobbers an in-flight inline rename.

  ### Settings

  - **Per-type content toggles** (`src/config.ts`, `ui/src/components/SettingsPage.tsx`) — enable/disable content types server-wide, enforced on the bulk publish path and noted in the MCP `context_create` description; the workflow plane is labeled Beta (`ui/src/components/ui/beta-badge.tsx`).

  ### Fixes

  - Folder import recovers unpublishable docs, drops stale governance state, and shows progress; recovered docs land as `pending_review` without a refetch flash (`src/fs/vault-import.ts`, `ui/src/components/ImportFolderModal.tsx`).
  - Shared safe-copy clipboard util with a fallback for insecure contexts, applied everywhere including `CodeBlock` (`ui/src/lib/clipboard.ts`).
  - Workflow canvas shelf reflows to the visible width instead of clipping right-side cards (`ui/src/components/WorkflowsView.tsx`).
  - Nest description fields use a textarea and expand for long text; the nest Overview shows the real edited-this-week count; Overview and External Edits tabs show a loader while fetching (`ui/src/components/NestView.tsx`).
  - Collaborator chips are coloured per person so initials stop colliding; the redundant creator avatar beside the full email is dropped.

## 1.10.0

### Minor Changes

- v1.10.0 — a live workflow canvas with schedules and claimable runs, a data-driven connector/trigger layer, governed CSV tables, documents-as-a-repo folders, artifact version history, and configurable trace retention.

  ### Workflow orchestration

  - **Live workflow canvas** (`ui/src/components/WorkflowsView.tsx`) — an n8n-feel canvas wired to the edges API, with a 2-tab model (Canvas | Activity), a canvas shelf search, and grab-as-context commands. Replaces the standalone Runs and Edge-Types pages, which are folded into the canvas surface.
  - **Schedules** (`src/workflow/schedule-routes.ts`, `src/workflow/scheduler.ts`) — a Schedules tab separate from Runs, backed by a server-side scheduler.
  - **Claimable run queue** (`src/workflow/run-routes.ts`) — `?unclaimed=true` plus `GET /runs/:id/bundle` let external runners claim and pull work; run inputs, review-verdict notifications, and failed-run errors surface in the list.
  - **Sub-agent controls** — a dedicated Run tab with a sub-agent tree and upfront cap validation, a richer parent-run picker on the Run trigger form, and admin-editable sub-agent recursion caps driven from the server (`src/config.ts`, `ui/src/components/SettingsPage.tsx`).
  - **Tool node type + HITL watchers** (`src/workflow/run-routes.ts`, `src/workflow/env-routes.ts`) — a tool node type, a per-nest env store, and human-in-the-loop watcher notifications.

  ### Connectors & triggers

  - **Connector dispatch engine** (`src/notify/dispatch.ts`, `src/notify/connector-routes.ts`) — channels modeled as data, one brick per direction, surfaced as a connectors card in Activity and on the agent panel.
  - **Inbound trigger hooks** (`src/workflow/hook-routes.ts`) — tokenized listener URLs with platform presets for inbound triggers.
  - **Email connector** (`src/notify/email.ts`) — SMTP dispatch with credential verification before save.

  ### Governed tables

  - **Table content type** (`src/tables/service.ts`, `src/tables/query.ts`) — CSV as a governed, deterministically queryable fact store.
  - **CSV/TSV input** (`ui/src/lib/csv-table.ts`, `ui/src/components/TableViewer.tsx`, `ui/src/components/MarkdownEditor/TableControls.tsx`) — table input via CSV/TSV paste and file upload, with CSV round-trip and a large-table fallback.

  ### Documents as a repo

  - **Folder tree + move API** (`src/nodes/service.ts`, `ui/src/components/FolderTree.tsx`) — documents as a real repo: folder tree with drag-and-drop, a move API that relocates a document (and everything under it) to another folder, a breadcrumb folder picker, type-icon chips, and a nestable New Folder dialog.

  ### Artifacts

  - **Artifact version history** (`ui/src/components/ArtifactViewer.tsx`, `ui/src/components/governance/VersionHistoryModal.tsx`) — version history, preview, rollback, and source editing, with preview cache-busting on restore.

  ### Telemetry

  - **Configurable trace retention** (`src/telemetry/trace-log.ts`) — configurable retention plus a per-nest steward trace view, backed by an `api_events(nest_id, id)` index for per-nest trace queries.

  ### Settings & configuration

  - **Server settings in the database** (`src/db/settings.ts`, `src/config.ts`) — every server option lives in Settings (Anthropic key, Slack connector, public base URL); server settings and the license key persist to the DB instead of an ephemeral `.env`. A `MANUAL_SIGN_IN` flag gates email/password sign-in separately from PromptOwl.

  ### Engine convergence (Phase 0)

  - **Engine sync + MCP guard** (`src/mcp/tools.ts`, `scripts/check-mcp-schemas.mjs`) — engine 1.2.1 bump with the engine/CLI sync discipline, a per-node access gate enforced on MCP retrieval (`resolveLlmBody`), and a divergence guard against new inline MCP schemas.

  ### Guide

  - **In-app manual** (`ui/src/components/GuidePage.tsx`) — a "How it works" page from the user menu covering concepts, the governed loop, and the APIs.

  ### Fixes

  - Proper email validation with field-keyed errors on notification config; SMTP credentials verified before saving.
  - Dropped a misspelled Vercel automation bypass-cookie header.
  - Hierarchical folder tree keeps indenting past level 6.
  - Save on blur instead of every keystroke, with a Save/Saved state; per-node writes serialized so versions stay consistent.
  - `[[` autocomplete stays on-screen and instant; table controls stay inside the editor viewport; version-history content stays on-screen in a wider dialog.
  - Pinned LinearRouter for upstream routing parity.

## 1.9.0

### Minor Changes

- v1.9.0 — the workflow plane (typed edges, edge-type registry, governed runs, sub-agent runs), an email connector with per-nest digests, glossary definitions, markdown image uploads, and a unified document/folder sharing model.

  ### Workflow plane ("turing" track)

  - **Typed edges + edge-type registry** (`src/workflow/edge-routes.ts`, `src/workflow/edge-type-routes.ts`, `ui/src/components/EdgeTypesPage.tsx`) — a steward-articulated vocabulary of relations (`next`, `on-failure`, `derives-from`…). Flow edges (`is_flow`) participate in control flow and are DAG-validated; cycles are rejected with a 409 naming the path. Edge conditions run in three modes: `structured` (JSON predicate, a `term` resolves against the definitions glossary), `nl` (LLM-judged at execution, rationale logged), and `open`. Whole plane is off by default behind `FEATURE_WORKFLOW_PLANE`; every plane route 404s until enabled.
  - **Governed runs** (`src/workflow/run-routes.ts`, `src/workflow/run-service.ts`, `ui/src/components/RunsPage.tsx`) — the server never executes; external runners do. `POST /nests/:id/run/:agent` returns the complete executable bundle (agent node instructions, reachable flow-edge subgraph with conditions and referenced glossary definitions, and a `run_id`) in one round-trip. Steps are logged via `POST /runs/:id/steps` with server-assigned monotonic `seq`; terminal state is final (further steps/PATCH 409). Runs are replayable — recorded deterministic reads reproduce the identical read-set.
  - **Sub-agent runs** (`src/workflow/run-service.ts`, `test/subagent-runs.test.ts`) — a run can spawn nested runs via `parent_run_id`, gated separately behind `FEATURE_SUBAGENT_RUNS` because recursion is the risky surface. Bounded by `SUBAGENT_MAX_DEPTH` (height, clamped 1..32, default 8), `SUBAGENT_MAX_CHILDREN` (width, default 16), and `RUN_MAX_STEPS` (default 10000) so a runner can't fork-bomb the DB. Turning the plane off forces sub-agent runs off too.
  - **Workflow MCP tools** (`src/mcp/workflow-tools.ts`) — build + execute tools thread request origin into the plane so agents can drive edges and runs over MCP.

  ### Email connector + notification digests

  - **SMTP governance notifications** (`src/notify/email.ts`, `src/notify/email-render.ts`) — structured HTML notifications for review/approval/share events over `smtp://`/`smtps://` (nodemailer 9.0.3, exact pin). Requires `SMTP_URL` + `NOTIFY_EMAIL_FROM` + `NOTIFY_EMAIL_TO`; empty = off; also configurable in Settings.
  - **Per-nest digests** (`src/notify/notify.ts`) — events buffer per nest for `NOTIFY_DEBOUNCE_MS` (default 15000) so bursts (e.g. sharing a nest with a whole team) collapse into a single message instead of one per event.

  ### Glossary definitions

  - **Table-based ontology + real-time lookup** (`src/definitions/routes.ts`, `ui/src/components/DefinitionsPage.tsx`) — per-nest glossary of defined terms with a rename-collision guard and transaction-scoped reads; terms resolve inside structured edge conditions.

  ### Document authoring

  - **Images in markdown docs** (`src/nests/asset-routes.ts`, `ui/src/components/MarkdownEditor/MarkdownEditor.tsx`) — per-nest asset upload, serving, and editor insert.
  - **Ontology graph structure layer** (`ui/src/components/OntologyGraphView.tsx`, `src/nodes/graph-service.ts`) — nest + folder structure surfaced in the ontology view; slug-form wikilinks resolve into edges.
  - **Tabbed server settings** (`ui/src/components/SettingsPage.tsx`) — server settings reorganized into tabs with a single global save.

  ### Sharing & governance

  - **Unified document/folder sharing (grants model)** (`src/governance/grants-service.ts`, `src/nests/grant-routes.ts`) — one grants model for humans and agents; grants are honored under stewardship and on retrieval routes.

  ### Fixes

  - **Reject bare-root folder share targets** (`src/nests/grant-routes.ts`) — a bare-root folder target would have shared the whole nest.
  - **Imported document title derived from filename** (`src/governance/title-resolver.ts`, `test/import-nest.test.ts`).
  - **Edge traversal hardened** — node-id traversal guarded and the DAG check made atomic; edge flag gated per-route (not via `use("*")`) to unwedge the router; corrected seed call, cycle-path 409, and term-validation catch.
  - **Workflow-plane UI gated on the server feature flag for all users** (`ui/src/App.tsx`) so plane surfaces stay hidden until enabled.
  - **Shareable deep-link params for nest sub-pages** (`ui/src/App.tsx`); inline version diff in the governance diff viewer (`ui/src/components/governance/DiffViewer.tsx`).
  - **Notification hardening** — digest email line breaks preserved; empty `NOTIFY_DEBOUNCE_MS` guarded; admin-set SMTP timeout query param no longer duplicated; email envelope fields validated at the config boundary.

  ### Configuration & docs

  - New `FEATURE_WORKFLOW_PLANE`, `FEATURE_SUBAGENT_RUNS`, `SUBAGENT_MAX_DEPTH`, `SUBAGENT_MAX_CHILDREN`, `RUN_MAX_STEPS`, `SMTP_URL`, `NOTIFY_EMAIL_FROM`, `NOTIFY_EMAIL_TO`, and `NOTIFY_DEBOUNCE_MS` documented in `.env.example` and `CONFIGURATION.md`; `API.md` updated for the new endpoints; new `WORKFLOW_PLANE.md` documents the runner contract and guardrails.

## 1.8.0

### Minor Changes

- v1.8.0 — a server-level agent entry point, an activity trace, an external-sync primitive, scheduled agent/skill nodes, and a Slack connector.

  ### Agent entry point

  - **Connect once to the server instead of per nest** (`src/mcp/server-routes.ts`, `src/app.ts`) — a new server-level surface: `GET /llms.txt` (public agent manual covering endpoints, MCP, selector grammar, hop/skip retrieval, the `ctx` CLI and npm packages), `GET /index` (the caller's grounded nest index as markdown or json), and a stateless `ALL /mcp` endpoint exposing `nest_index` plus cross-nest read tools that take a `nest` id-or-name argument. Reads are gated per call via `resolveNestPermission` and nest-scoped API keys are honored; write tools stay on the per-nest `/nests/:id/mcp` endpoint so cross-nest mutation through one socket can't slip past authz.
  - **Agent docs page** (`ui/src/components/AgentDocsPage.tsx`, `ui/src/App.tsx`) surfaces the manual in-app.

  ### Superadmin activity trace

  - **One row per API request / MCP tool call** (`src/telemetry/trace-log.ts`, `ui/src/components/ActivityTracePage.tsx`) — an operator audit surface (who / what / where / outcome / duration) covering every API and MCP call in one place, with pagination. Writes are best-effort fire-and-forget with a rolling 14-day retention window pruned opportunistically. Distinct from product telemetry: it never leaves the server and ignores `TELEMETRY_ENABLED`. Postgres parity and MCP audit coverage added in review.

  ### External sync primitive

  - **`GET /nests/:id/changes?since=`** (`src/nodes/query-routes.ts`) — a change-feed endpoint for external mirrors that uses approval time as the change signal for public readers, so downstream copies only ever see approved content.

  ### Scheduled agent / skill nodes

  - **Agent and skill node types with a schedule** (`src/nodes/service.ts`, `src/nodes/routes.ts`, `ui/src/components/DocumentEditor.tsx`, `ui/src/components/NestView.tsx`) plus a `GET /runnables` orchestrator API that lists runnable nodes with their schedules. Schedule is string-coerced at the API boundary and surfaced in the UI.

  ### Slack connector

  - **Admin-configured incoming-webhook notifications** (`src/notify/slack.ts`, `ui/src/components/SettingsPage.tsx`) — optional team notifications for governance/review events (Settings → Slack webhook URL; empty = off). Deliberately minimal: a plain fetch with a short timeout, fire-and-forget so a Slack outage never slows or fails the triggering action. Notifications include the document title and folder; Slack mrkdwn control chars are escaped, the webhook input is masked, and a bad URL warns once then goes quiet. No new dependencies.

  ### Security & fixes

  - **Path-traversal guard on node ids** (`src/shared/node-id.ts`, `src/nodes/routes.ts`, `src/mcp/tools.ts`) — a centralized traversal guard applied across every node router, closing cross-tenant read/write/delete via crafted node ids.
  - **MCP nest-name resolution scoped to the caller** (`src/mcp/tools.ts`, `src/governance/title-resolver.ts`) — colliding nest names no longer resolve across tenants.
  - **Foldered node sub-routes served correctly** (`src/app.ts`) — `/hosted`, `/annotations`, and sibling sub-routes now resolve for documents in nested folders.
  - **Postgres schema/migration parity** (`src/db/migrations.ts`, `src/db/migrations.postgres.ts`) — `node_deletions` added to the Postgres schema with a migration-parity guard so the two backends stay in lockstep.

  ### Configuration

  - New `DB_*` / Slack-related settings documented in `.env.example` and `CONFIGURATION.md`; `API.md` updated for the new endpoints.

  ### Tests

  New/expanded coverage: `test/admin-trace.test.ts`, `test/agent-entrypoint.test.ts`, `test/changes-since.test.ts`, `test/migration-parity.test.ts`, `test/node-id-traversal.test.ts`, `test/runnables.test.ts`, `test/slack-connector.test.ts`, `test/wiki-node-filter.test.ts`, plus additions to `test/annotations.test.ts` and `test/db-postgres.test.ts`.

## 1.7.0

### Minor Changes

- e187c6d: v1.7.0 — anchored inline comments, delegated nest admins, nested folders, and a documented deterministic-retrieval API.

  ### Comments → anchored inline annotations

  - **Replaces the comment modal with anchored inline threads** (`ui/src/components/AnnotationsPanel.tsx`, `ui/src/lib/anchor-highlight.ts`): highlight text in a markdown doc to pin a comment to that quote (W3C TextQuote anchor), painted via the CSS Custom Highlight API; click/hover a highlight to focus its thread in a sticky rail. A new comment-mode toggle forces the rendered read view so select-to-comment works without TipTap stealing focus. `CommentsPanel.tsx` and its modal trigger are deleted — no backend/schema change, reuses the existing `/annotations` service.
  - **Postgres-safe annotation ordering** (`src/annotations/service.ts`) — `ORDER BY rowid` (a SQLite-only pseudo-column) replaced with `ORDER BY id`, a portable deterministic tiebreak.
  - **`context_comments` gated on approval** (`src/mcp/tools.ts`) — the MCP tool resolved threads directly, bypassing the approved-only gate `context_get`/`context_export` enforce; an unapproved draft's quoted text and paraphrased comment bodies could leak through this side door. Now refuses with the same "no approved version yet" message as the other content tools.
  - **Document list — sort by name, recency, or comment count** (`src/nests/routes.ts`, `ui/src/components/NestView.tsx`) — new `countThreadsByNode` aggregate and `GET /nests/:nestId/comment-counts` power a "Most comments" sort option alongside name and recently-edited.

  ### Delegated nest administration

  - **Nest owner/admin collaborators can manage stewards, settings, and MCP sharing** (`src/governance/stewardship-service.ts`, `src/app.ts`, `src/mcp/tools.ts`, `ui/src/components/TeammatesPage.tsx`) — `canManageStewards` is now nest-aware (server admin OR nest owner/admin) instead of requiring the license admin; `PATCH /nests/:id/settings` and MCP `context_share_nest` now follow the same rule as REST, closing a prior TODO.
  - **Follow-up hardening** (`f865dad`): the steward roster endpoint (`/nests/:id/stewards`) is excluded from public/anonymous read (was leaking steward emails/roles on anon-owned nests); disabling stewardship (which hard-deletes stewards and pending reviews) stays owner/server-admin-only so a delegated admin can't wipe governance state. Dead `canManageWith` removed from `src/governance/roles.ts`.

  ### Nested folders

  - **Documents can be created at any depth under `nodes/`** (`src/nodes/service.ts`, `src/nodes/routes.ts`, `src/mcp/tools.ts`) — creation previously flattened everything to `nodes/<slug>`; `createNode` now accepts a per-segment-slugified `folder` (traversal chars collapse, empty segments drop, max 8 levels) via REST `POST /nodes` and MCP `context_create`.
  - `DocumentEditor` gets a Folder field (datalist of existing paths); `NestView` groups its Contents list by full folder path with depth-indented headers instead of only the first path segment.

  ### Deterministic retrieval API

  - **Connect modal — new API tab** (`ui/src/components/ConnectModal.tsx`) documents the previously-unlisted `POST /nests/:id/context` endpoint (selector + hops + max_tokens → assembled markdown with a hops_used/nodes_traversed trace), the selector grammar (`#tag`, `type:`, `[[Title]]`, `scope:`, `+AND`/`|OR`/`-NOT`), and 1-hop vs multi-hop semantics; the CLI tab cross-references it. MCP tab now lists all 21 registered tools (was undercounting at 18); snippets wrap instead of truncating, and open-mode snippets drop the now-unneeded auth flags.
  - **`context_query`/`context_resolve` take a caller-set `hops`** (default 2, was hardcoded) with matching REST support, then hardened: `normalizeHops` treats `null`/`undefined` as the default instead of `0`, and caps depth at `MAX_HOPS=10`. Both tools are now routed through `resolveLlmBody` so hop-expanded neighborhoods can no longer surface unapproved/draft bodies — previously only `context_get`/`search`/`export` enforced that gate.
  - **Graph click-to-query** (`ui/src/components/OntologyGraphView.tsx`) — clicking a node in the ontology graph surfaces its engine selector (`[[Title]]` / `#tag`) with a copy button and a 0-3 hop picker that drives both the highlighted neighborhood (BFS over visible links) and a matching copyable `POST /context` curl.
  - **`[[Title]]` selector + hop-expansion hardening** (`src/nodes/query-routes.ts`) — a pure `[[Title]]` selector sent alongside `prompt` no longer gets silently overwritten; hop expansion now checks document status so drafts can't leak in via a neighbor 1+ hops from a matched title when `include_drafts` is off; id-style `[[nodes/some-id]]` wikilinks resolve in hop adjacency the same way the graph builder does.

  ### Accounts & auth

  - **`POST /auth/invite` issues a temporary password, not an API key** (`src/auth/routes.ts`, `ui/src/components/TeammatesPage.tsx`) — invited teammates previously got an unusable placeholder password and could never log in with email + password. Re-inviting an unclaimed user now refreshes the temp password; an already-claimed user gets `409` (use Reset password) so a real login can't be clobbered.
  - Login normalizes email via trim + lowercase, so autofill whitespace no longer 401s. Admin password reset no longer revokes the user's API key (independent credentials); sessions are still cleared.
  - **Auth invite flow ported to the async DB adapter** (`src/annotations/service.ts`, `src/auth/routes.ts`) so it works against Postgres, not just SQLite.
  - **Migration 012 — merge case-colliding user rows** (`src/db/migrations.ts`, `src/db/migrations.postgres.ts`) — pre-existing `Bob@x.com`/`bob@x.com` collisions (left behind by migration 009's NOCASE-unique constraint) resolved to different rows, so password resets and logins targeted the wrong account. The migration merges each case-insensitive email group into one winner and repoints every FK and email-keyed reference, then canonicalizes emails to lowercase. A follow-up fix corrected the steward dedup, whose correlated `EXISTS` self-matched every row in a collision group and deleted _all_ active steward grants for the email instead of collapsing duplicates — a governance regression hidden inside the login fix.

  ### Nest dashboard

  - **`GET /nests` tile metadata actually works** (`src/nests/routes.ts`) — was 500ing (`db.prepare` doesn't exist on the async DB adapter) and, once fixed, always reported 0 documents (missing `await` on `engineCache.get()`). Per-nest filesystem scans replaced with grouped queries over `node_versions`/`nest_collaborators`/`stewards`, so `Dashboard.tsx` nest tiles show accurate document/collaborator/steward counts with no per-load fs I/O.

  ### Tests

  New/expanded coverage: `test/annotations.test.ts`, `test/context-endpoint.test.ts`, `test/db-postgres.test.ts`, `test/delegated-admins.test.ts`, `test/invite.test.ts`, `test/key-mode.test.ts`, `test/mcp-routes.test.ts`, `test/merge-colliding-users.test.ts`, `test/nest-tile-metadata.test.ts`, `test/nested-folders.test.ts`.

## 1.6.0

### Minor Changes

- v1.6.0 — configurable nest storage and a PostgreSQL/Cloud SQL backend for durable Cloud Run deployments.

  ### Storage

  - **Configurable `NEST_STORAGE_ROOT`** — nest vault files (markdown + version history) can now live outside `DATA_ROOT`, e.g. on a GCS volume mount on Cloud Run, while the DB stays on `DATA_ROOT`. Path resolution is centralised so the root is set in one place (`src/config.ts`, `src/shared/paths.ts`, `src/nests/service.ts`). Defaults to `<DATA_ROOT>/nests`, so existing deployments are unchanged.

  ### Database

  - **PostgreSQL / Cloud SQL backend** — an async DB adapter lets the server run on PostgreSQL alongside the existing SQLite backend, with Cloud SQL Auth Proxy (unix socket) and TCP+TLS connection support for durable Cloud Run deployments (`src/db/adapter.ts`, `src/db/adapter.postgres.ts`, `src/db/adapter.sqlite.ts`, `src/db/migrations.postgres.ts`, `src/db/sql.ts`, `src/db/client.ts`). New `DB_*` env vars: `DB_DRIVER`, `DATABASE_URL`, `CLOUD_SQL_CONNECTION_NAME`, `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`, `DB_POOL_MAX`, `DB_SSL`, `DB_SSL_CA`. SQLite stays the default when no connection is configured, so existing deployments keep working untouched (`CONFIGURATION.md`, `.env.example`).

  ### Fixes

  - **Security** — the admin guard on `/admin/settings` is now correctly awaited, closing a window where the async check did not gate the request (`src/app.ts`).
  - **AdminLoginModal** — now respects `PROMPTOWL_SIGN_IN_GATE` (`ui/src/components/AdminLoginModal.tsx`).
  - **Drift scanner toggle** — `DRIFT_SCAN_INTERVAL_MS=0` now disables the drift scanner (`src/index.ts`).
  - **Nest-root seam** — the unsynced-service no longer risks deleting live nests when `NEST_STORAGE_ROOT` is nested under `DATA_ROOT` (`src/nests/unsynced-service.ts`, `src/nests/service.ts`).

## 1.5.0

### Minor Changes

- v1.5.0 — AI-assisted context authoring, drag-and-drop ingestion, editor power tools, and a dedicated Server settings page.

  ### Authoring & AI

  - **"Add with AI"** — generate structured context from a prompt and push it straight into the nest; the assistant interviews and organizes the material rather than dumping raw text (`ui/src/components/GenerateContextModal.tsx`, `ui/src/components/NestView.tsx`, `ui/src/lib/api.ts`).
  - **Drag-and-drop file ingestion** — drop files directly onto a vault to import them, with a discoverable import button and an empty-state drop zone (`ui/src/components/NestView.tsx`).

  ### Document editor

  - **Raw markdown toggle** — switch the document editor between rich and raw markdown views (`ui/src/components/DocumentEditor.tsx`).
  - **Inline version diff** — view a highlighted diff against a prior version from inside the editor, with an unsaved-changes indicator and diff reset (`ui/src/components/DocumentEditor.tsx`, `ui/src/components/governance/VersionHistory.tsx`).
  - **HTML artifact markers** — documents containing HTML artifacts are flagged in both the document list and the recently-edited views (`ui/src/components/NestView.tsx`).

  ### Server settings

  - **Dedicated Server settings page** with admin controls for logo, telemetry, base URL, and upload size limit, backed by new `/admin/settings` GET/PATCH endpoints (`ui/src/components/SettingsPage.tsx`, `src/app.ts`, `ui/src/lib/api.ts`).
  - **Admin sign-in gate toggle** — admins can set the PromptOwl sign-in gate (`open` / `admin-only` / `disabled`) from the user menu (`ui/src/App.tsx`, `ui/src/lib/api.ts`).

  ### Fixes

  - `/admin/settings` PATCH is now atomic, with test coverage (`src/app.ts`, `test/admin-settings.test.ts`).
  - Whitespace-only passwords are rejected at registration/login (`src/auth/routes.ts`, `test/password-validation.test.ts`).
  - The document list reappears after clearing a no-result search in the Link-to-Document modal (`ui/src/components/DocumentPickerModal.tsx`).

## 1.4.0

### Minor Changes

- v1.4.0 — collaboration, hosted artifacts, ontology graph, and one-click SSO.

  ### Collaboration & sharing

  - **Standalone collaboration comments + activity log** — contributors can comment on documents independent of the review workflow, and a per-nest activity log records governance events (`src/governance/comment-service.ts`, `CommentsPanel.tsx`).
  - **Granular share permissions** — collaborator invites are now escalation-capped instead of admin-only, so an editor can invite another collaborator without exceeding their own permission tier (`src/nests/sharing-service.ts`).
  - **Shareable document URLs** — documents now have stable deep-link URLs that open the target document directly.

  ### Hosted artifacts & annotations

  - **Hosted artifacts + threaded annotations** — non-markdown artifacts can be hosted and viewed in-app, with threaded annotations anchored to artifact text (`src/annotations/*`, `ArtifactViewer.tsx`, `ui/src/lib/artifact-text.ts`).

  ### Ontology graph

  - **Ontology graph view** — an interactive canvas of nodes, `[[wikilinks]]`, and stewardship overlay that surfaces coverage gaps. Supports pan, zoom, and fit-to-view; steward emails are masked for the read tier and the drawn-node count is capped for large graphs (`src/nodes/graph-service.ts`, `OntologyGraphView.tsx`).

  ### Auth

  - **One-click SSO auto-login** — users can sign into ContextNest Community directly from PromptOwl via a short-lived SSO token (`src/auth/sso-token.ts`, `test/sso-route.test.ts`, `test/sso-token.test.ts`).

  ### Fixes

  - Hyperlink / wiki-link navigation now resolves to the configured target.
  - Comment and annotation projection conflict resolved.
  - Editors can add new collaborators in the UI.

## 1.3.0

### Minor Changes

- v1.3.0 — server super-admins, license-persistence hardening, document history pass, and internal-folder sync.

  ### Governance & access

  - **Server super-admins** (`access.yaml: super_admins`) now administer every nest — change visibility, manage collaborators, manage stewards — without being added per-nest. Owner-only operations (delete, transfer) still require the owner. Surfaced server-side in `src/governance/stewardship-service.ts`, `src/shared/access.ts`, and the nest routes.
  - **Public/private visibility toggle** is now on the nest header itself, not buried in a dialog. Reads as the source of truth for who can see the nest.
  - **Review queue surfaces submitted-for-review edits** so reviewers see the pending versions a contributor staged, not just net-new documents.

  ### License & onboarding

  - **`PROMPTOWL_KEY` now persists under `$DATA_ROOT/.env`** (was: `$cwd/.env`, which is root-owned `/app` in the official image and silently lost the key on container recreate). Surfaces write failures on the License Setup Page instead of failing silently. Override via `ENV_FILE_PATH`.
  - **Case-insensitive email** across registration, login, invite, and access checks — dedupes existing accounts on migration, fixes "I can't log in because I capitalized my email", and unblocks access-guard / lockout mismatches.

  ### Document workflow

  - **Version history + highlighted diffs** in the document detail view — every saved version is browsable, and an inline diff highlights what changed between any two versions.
  - **Nest Overview / index landing** — a grouped table-of-contents plus a "recently edited" strip lands every nest on a navigable index instead of a flat list.
  - **Hyperlink navigation fix** — hyperlinks in the editor / viewer now navigate to their configured target URL correctly.

  ### MCP & telemetry

  - **Internal-folder sync** (`src/nests/unsynced-service.ts`, new MCP tools): an external client can list the unsynced folders under a nest's filesystem vault and pull them into the nest on demand. Covered by `test/unsynced-folder.test.ts` and `test/mcp-unsynced.test.ts`.
  - **Telemetry batch_id + user email**: usage events now carry a stable `batch_id` (de-duped on the receiver) and the authenticated user email alongside the user id, so the `TheOwl` ingest bridge can meter credits to the right account.

  ### Repo / DX

  - **`CLAUDE.md`** added at the repo root with project-specific guidance for Claude Code (engine-boundary rule, command index, architecture map, key patterns).
  - **GitHub Actions** — `claude.yml` (PR assistant) and `claude-code-review.yml` (auto review on PRs) workflows shipped.

## 1.2.0

### Minor Changes

- bcd9fdf: Community usability + editor pass.

  Admin & auth (in-platform — no email server):

  - **Admin password reset** (`POST /auth/admin/reset-password/:userId`): set a user's password or generate a temporary one returned once for the admin to share; revokes the user's API keys + sessions. A self-service **Change password** action was added to the user menu so the recipient can set their own.
  - **Remove users** (`DELETE /auth/users/:userId`): revokes api keys, sessions, steward + collaborator rows, then deletes the account. Blocks self-delete and users who still own nests.
  - **`PROMPTOWL_SIGN_IN_GATE`** (`open` / `admin-only` / `disabled`): restrict "Sign in with PromptOwl" to the admin; everyone else uses email/password. Enforced server-side; the admin reaches it via `?admin=1`.

  Agents & governance:

  - **Plain-text view for agents** — `?format=markdown` on a node returns frontmatter + body as `text/markdown`.
  - **Steward version revert** (`POST .../revert`) restores an earlier version as a new one; a pending-review document is now editable (saving withdraws the review, matching server behavior).

  Editor: always-editable surface, selection bubble toolbar, turn-into, in-doc find & replace, wiki/code-safety fixes, and rich blocks (tables, callouts, toggles, syntax-highlighted code, columns).

- 73a022c: Wiki usability pass — the nest reads like a real wiki.

  - **Backlinks**: every document shows "Linked from N documents" (client-side reverse index over `[[wiki links]]`; zero server changes).
  - **Outline/TOC**: docs with 3+ headings get a clickable outline that scrolls to the section.
  - **Hover-preview**: hovering a `[[wiki link]]` in the read view shows the target's title + snippet, resolved from the already-loaded list.
  - **Multi-tag filtering**: tag chips on document rows are clickable and combine into an AND filter with a clear bar.
  - **Sharing clarity**: the document view's share button now says "Share nest" and the dialog states sharing applies to the whole nest (stewards restrict individual docs). New "Copy link" button produces a `?nest=&doc=` deep link, and the app's deep-link probe opens documents directly.
  - **Rename safety**: retitling a doc warns which `[[Title]]`-form links would break (slug links survive).
  - **Link health**: the document list reports broken links and orphan docs, each clickable.
  - **Recently edited**: a quick-access strip appears once a nest outgrows a glance (5+ docs).

### Patch Changes

- Post-changeset bug fixes rolled into v1.2.0.

  - **Editor toolbar overflow** — top content toolbar no longer overflows on narrow widths; bubble toolbar (selection format-on-highlight) is no longer obscured by the top toolbar on first/top blocks.
  - **Drag handle** — black dropcursor line no longer lingers briefly after release.
  - **Wiki links** — visible visual styling beyond underline (color + hover state); hover preview now triggers reliably; internal navigation path cleaned up.
  - **Change password modal** — UX polish; password change flow now blocks reuse of the current password.

## 1.1.0

### Minor Changes

- v1.1.0 — sharing, vault import, and governance release. Adds the ability to bring existing markdown into a nest, share nests with collaborators or the public, and brand the UI, alongside a governance and editor pass.

  ### Vault import

  - **Import an existing folder / vault** (`src/fs/vault-import.ts`, `ui/src/components/ImportFolderModal.tsx`): create a new nest from a folder of markdown files in one step — from the dashboard ("Import folder") or via the API. Frontmatter, `[[wiki links]]`, and folder structure are preserved. Covered by `test/import-nest.test.ts`.

  ### Sharing & visibility

  - **Per-nest sharing + collaborators** (`src/nests/sharing-service.ts`, `sharing-routes.ts`, `ui/src/components/ShareNestDialog.tsx`, `CollaboratorManager.tsx`): set a nest's visibility and add collaborators with read or write access. A Share affordance is now inline in the document view.
  - **Public read-only nests** (`visibility=public`): flip a nest to public to serve it to unauthenticated readers. The bypass applies to GETs only — write actions still require a valid key.

  ### Governance & stewardship

  - **Owner self-approve** — a nest owner can approve their own changes, replacing the previous per-nest toggle.
  - **Auto-approve toggle** — new per-nest option to auto-approve incoming changes.
  - **Role-based action gating** — UI buttons and actions now reflect the viewer's role; non-permitted actions are hidden rather than failing on submit.
  - **Steward scope editing** — stewards can edit scope during a role change; fixes the case where a steward role update did not allow scope modification.
  - **Stewardship service overhaul** (`src/governance/stewardship-service.ts`, `roles.ts`, `title-resolver.ts`): consolidated role handling, manage-own-record restriction, and a shared title resolver.
  - **MCP tools control logic** (`src/mcp/tools.ts`): reworked collaborator access actions and tool exposure to match the new permission model.

  ### Editor & UI

  - **Wiki linking** — `[[wikilink]]` autocomplete; clicking a broken link creates a new doc with the title pre-filled; tag chips filter the nest list.
  - **Document view** — Notion-style H1 title, click-to-edit, breadcrumb back navigation, and an unsaved-changes warning.
  - **Custom logo / branding** (`LOGO_URL`) — show your own logo in the UI header and login screen; invalid schemes fall back to the bundled icon.
  - **Error boundary** (`ui/src/components/ErrorBoundary.tsx`) — a render error in one view no longer blanks the whole app.

  ### Auth & fixes

  - Auth / license refactor (`src/auth/license.ts`, `routes.ts`, `keys.ts`) and login-flow fixes for external editors and public readers.
  - Review queue card now binds to the reviewable count instead of the raw queue.
  - Rate-limit, access-guard, and key-mode handling hardened; covered by expanded `test/governance.test.ts`, `security.test.ts`, and new `key-mode.test.ts`.
  - Bumped `uuid` to 14; added `@tailwindcss/typography`.

  ### Docs

  - README: new "What's new in 1.1.0", import / sharing / public-read / branding in the feature table.
  - CONFIGURATION.md: documented `LOGO_URL`.
  - `.env.example`: corrected `AUTH_MODE` default to `key`.

## 1.0.1

### Patch Changes

- 9d8d45a: v1.0.1 — bug-fix and polish release. Pulls in the new `@promptowl/contextnest-engine` document-hashing pipeline (external-edit detection, safe-publish, version diff), and clears a backlog of auth, license, governance, and UI issues found while dogfooding v1.0.0.

  ### Engine integration — document hashing

  Updated `@promptowl/contextnest-engine` integration to use the engine's content-hashing pipeline for change detection, conflict-aware saves, and AI-readable publish gating:

  - **External-edit detection** (`src/governance/external-edit-service.ts`, `ui/src/components/governance/ExternalEditBanner.tsx`): server compares the stored content hash against the on-disk hash on every read; when they diverge (file edited outside the UI), the editor shows an "External edit detected" banner with a side-by-side diff and a single-click "Adopt external edit" / "Keep my version" choice.
  - **Safe-publish** (`src/governance/safe-publish.ts`): publish actions now hash the candidate content and refuse to overwrite a newer base version. Replaces the previous "last-write-wins" path.
  - **Version diff** (`ui/src/components/governance/DiffViewer.tsx`, `VersionHistory.tsx`): version-history rows now render an inline diff against the previous hash.
  - **Lifecycle badge** (`LifecycleStatusBadge.tsx`): doc list/header surfaces the live lifecycle state (draft / under review / approved / external-edit) driven by engine hashes.
  - New backfill (`src/db/backfill.ts`) computes hashes for pre-existing documents on first boot of v1.0.1 — no manual migration required.

  ### Authentication & sessions

  - **Session not invalidated across tabs after logout** — `AuthContext` now broadcasts logout via `storage` events; every open tab clears its session immediately instead of holding a stale user object until the next refresh.
  - **PromptOwl login stuck on "Waiting for approval" after denial** — `Login.tsx` / `AdminLoginModal.tsx` now consume the denial response, surface a clear error, and reset the polling state so the user can retry without reloading.
  - **Login screen — password field missing show/hide (eye) icon** — added password-visibility toggle to the login form.
  - **Logout has no confirmation or success feedback** — added confirm dialog before logout and toast on success.

  ### License

  - **License revocation does not immediately block write actions** (`src/auth/license.ts`, `src/index.ts`) — the long-poll watcher now flips an in-process "writes blocked" flag synchronously on revoke, so the next non-GET request returns `503` instead of completing against a revoked license.
  - **Removed `PROMPTOWL_DEV_LICENSE_BYPASS` env var** — the bypass was added as a test-helper escape hatch, then leaked into production code paths. Tests now mint a real test license via `test/helpers.ts`; the bypass is gone from `src/config.ts` and `src/app.ts`.

  ### Governance & stewardship

  - **Manage delete event + user-role permission** — extracted nest-delete into a dedicated `DeleteNestDialog`, wired it through `App.tsx` / `Dashboard.tsx` / `NestView.tsx`, and tightened the steward / collaborator permission check in `src/nests/service.ts` so non-owners can no longer trigger destructive operations from a stale UI state.
  - **Removed folder-scope and approve/reject checkboxes from steward assignment** — the matrix UI implied per-action permissions that the server never enforced. Simplified `StewardAssignmentModal` / `StewardList` to role-only assignment; updated `API.md` and `STEWARDSHIP.md` to match.
  - **Document status management** — fixed `review-service.ts` so a doc moves to `approved` (not stuck in `under_review`) when stewardship is toggled off mid-flight; `NestView` re-fetches the lifecycle badge after the transition.

  ### UI / editor

  - **Render markdown nodes properly (`DocumentViewer` + view/edit toggle)** — new `DocumentViewer` component (react-markdown + remark-gfm + a small wikilink plugin) renders CLI/MCP-authored markdown correctly. Existing docs open in view mode; new docs in edit mode; toolbar toggles between them. Resolves "the nest should render markdown properly, and handle wiki cross-linking, today it does not."
  - **Correct edit and view mode** — fixed `DocumentEditor` so the view/edit toggle preserves unsaved changes and reflects the active mode in the toolbar.
  - **`MarkdownEditor.setContent` — pass `SetContentOptions` object** — adapted to TipTap v3 API; clears a console warning and a subtle cursor-jump bug.
  - **Clarify "publish" semantics in document editor + stewardship copy** — "Submit for Review" → "Publish (requires approval)" when stewardship is on; "Auto-published" badge when off; modal + settings help text aligned. Wording-only, no behaviour change.
  - **Connect modal — API-key rotation warning persists after rotation** — the stale warning is now cleared the moment the rotation succeeds.
  - **"Claim as Admin" button visible in OPEN mode** — hidden in open mode where the concept doesn't apply.
  - **Dashboard summary card now shows nests / documents / users** — new top-level `GET /stats` endpoint (`src/app.ts`) returns counts scoped to the caller's visible nests; dashboard renders three tiles instead of one, with `"—"` fallback when `/stats` is unavailable (older server / license gate).
  - **`NestSettingsModal` — Danger Zone (type-to-confirm delete)** — initial UI affordance for the already-existing `DELETE /nests/:nestId` route; superseded later in this release by the extracted `DeleteNestDialog`.
  - **Improvement — model list scroll + nest version display** — model picker is now scrollable on long lists; nest header shows the correct engine/community version pair.

  ### Docker / build

  - **Dockerfile: use npm to match shipped lockfile + bump to `node:22`** — the previous Dockerfile copied a non-existent `pnpm-lock.yaml`, breaking `docker build` immediately. Install now goes through npm against the shipped `package-lock.json`. Base image bumped to `node:22-slim` because the build script's pnpm step requires Node ≥ 22.
  - **`package-lock.json`** updated to reflect the engine and dev-dep changes; verified `npm ci` clean.

  ### Tests / infra

  - **Fix 14 broken integration tests on `main` (license + helpers)** — three stacked causes (license-gate 503s on every non-GET, `/auth/register` no longer returns `api_key`, `POST /auth/keys` now `409`s on duplicate). Helpers register and mint via `/auth/keys` explicitly; key-mode assertions realigned. Result: open-mode 13/13, key-mode 12/12, full community suite 118/118 passing.
  - **Fix governance test case** — corrected stale fixture data after the status-management fix above.

  ### CI / release

  - Added `Release` GitHub Actions workflow + Changesets configuration. (Auto-publish disabled until `NPM_TOKEN` is provisioned; this release was cut by `npm publish` locally.)

## 1.0.0

### Major Changes

- 032c7d2: v1.0.0 — first stable release of ContextNest Community Edition.

  **License & setup**

  - New **License Setup Page**: server boots into setup mode when no PromptOwl license is installed. Operator pastes a `pk_...` key in the browser; the server validates against PromptOwl, persists it to `.env`, and exits setup mode. Reads stay available while unlicensed; writes return `503` until activation.
  - **Live license revocation**: long-poll watcher against `app.promptowl.ai/api/license/listen` flips the server back into setup mode within seconds of a revoke — no restart required.
  - **Admin identity derived from license**: the admin user is whichever PromptOwl account owns the currently-installed license, resolved live per request. Transferring the license to a new account immediately promotes the new owner and demotes the old one (replaces the previous static `users.is_admin` flag).

  **Auth**

  - **Cookie-based web sessions**: browser auth now uses an `httpOnly` session cookie set on `/auth/register`, `/auth/login`, and `/auth/promptowl`, and cleared on logout. Replaces the previous localStorage-token flow. CLI / Claude Desktop / MCP clients continue to use Bearer API keys — unchanged.
  - **Invited-user claim flow**: emails added via nest-share or steward-assignment create a placeholder user row (`is_invited = 1`). When that email later registers, the existing row is claimed in place, so all pre-assigned nests and stewardship roles carry over.
  - New `AuthContext` provider on the frontend with stale-fetch protection so rapid login/logout cycles cannot clobber state.

  **Editor**

  - New **Document Editor** page (TipTap markdown) replacing the old textarea. Adds:
    - Tags and conflict-aware save (`409` with rejected content preserved when base version is stale).
    - Internal wiki links via `[[` and a Document Picker modal, rendered as `nest://...` references.
    - Mentions and interactive task checkboxes.
    - In-editor governance actions (Submit for Review / Approve / Reject) when stewardship is enabled on the nest.

  **Governance**

  - **Steward = collaborator**: assigning a steward now also creates the matching `nest_collaborators` row so the assigned user can see the nest in their dashboard. Editors get `write`, reviewers/viewers get `read`.
  - Fixed folder-scope steward resolution so a folder pattern at the nest root matches the document at that exact path, not only nested sub-paths.

  **API & docs**

  - New top-level `API.md` (~520 lines) documenting the full REST surface, request/response shapes, and error codes.
  - Clearer error messages across auth, license, and conflict responses.

  **Internal**

  - Switched build script from `pnpm` to `npm` to align with the package-lock-based toolchain.
  - Added `@changesets/cli` + `@changesets/changelog-github` and the `Release` GitHub Actions workflow for npm publishing.
