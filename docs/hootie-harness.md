# Hootie harness: one loop, pluggable tool providers

Hootie is a thin harness over what the server already has. It adds no
service of its own: every read and write it makes is an existing operation
(an MCP op, `resolveContext`, `buildMyWork`) run as the signed-in person.

## The shape

```
route (routes.ts)            one handler for a nest's Hootie and Home's
  │  scope    (scope.ts)       who asks, which nests they may ask about — once per turn
  │  context  (context.ts,     what is read before the first round: one nest's
  │            routes.ts)      anchor + question, or the question across nests
  │  prompt   (prompt.ts)      one system-prompt builder for panel, Home, threads
  │  tools    providers ──────────────────────────────────────────────┐
  ▼                                                                    │
agent loop (agent.ts)        model rounds ↔ tool calls; knows no tool, │
  │                          nest or surface. Per call: validate       │
  │                          (allowlist) → budget → status → run →     │
  │                          fence as data. Passes `card` through.     │
  ▼                                                                    │
stream: meta, status, delta, card, done                                │
                                                                       │
providers (each returns HootieTool[] for one turn) ◄────────────────────┘
  tools.ts          a nest's eight reads (search_nest, get_node, …)
  mcp-provider.ts   the MCP registry, generated: list_nests, the common
                    reads, find_tools / call_tool for every other read
  plate-provider.ts my_plate: the Home rail's read, as a card
  message-provider.ts send_message: a DM, channel post or reply (proposed)
  external-provider.ts the MCP servers a nest's agents connected (owner/admin,
                    or editors/readers if the owner set hootie_use): owner-marked
                    reads run, the rest are proposed
  skills-provider.ts the nests' published `skill` documents, listed with the
                    MCP list op as the person, matched to the question by
                    title, named in the prompt inside a data fence; use_skill reads one
  view-provider.ts  show_view: a view the turn's reads returned, inline as a
                    card drawn by the hosted view page (the view node's own
                    renderer), on the person's session
  tool-docs.ts      tools, helpers and prompt lines as DOCUMENTS: reads the
                    Hootie system nest's seed (seeds/_hootie-system/tools,
                    agents, prompts) and binds each tool document to an MCP op
                    (`mcp:<op>`) or a primitive (`primitive:<name>`). A
                    document never widens: permission is the bound op's, a
                    write stays a write. Temporary loader until the system
                    nest's own loader lands; the format stays
  app-files.ts      the app primitives that read: app_files, app_read (an app
                    is a folder apps/<name>/: data = table, page = HTML,
                    view = binds them, tagged view:app), found by name with
                    the person's reads and the view's "App files" line
  app-provider.ts   the app primitives that write: app_write (create/replace a
                    file), app_edit (exact-string replace, applied again at
                    Confirm). One gate + one propose step; a page carries a
                    live preview; creating the view shows the app inline
  task-provider.ts  task: hand work to a helper as a CHILD TURN (own
                    TurnContext, budget, clock, parentTurnId), fresh
                    conversation, the helper's tools only, depth 1, writes on
                    the parent's one card. Helpers are documents: the system
                    seed's agents/ and a nest's published agent/skill
                    documents tagged `subagent`. Run record (HelperRun: run
                    id, parent turn, steps, result) to `kit.onRun`
  people.ts         find_people: a colleague by name, from the rosters the
                    person may @mention (the /mentionable gate); its own
                    "lookup" allowance, never a search. The people a question
                    names are resolved before the first round; the same list
                    is Home's @ picker (GET /hootie/people)

confirmation (confirm.ts, confirm-routes.ts)
  a write never runs in the turn: the provider files a proposal; the turn's
  proposals become ONE card; POST /hootie/confirm runs the same MCP op as
  the person, once
```

A provider is a function from the turn's context to tools. A tool declares
its name, schema, budget kind, `validate` (the allowlist check, fixed-copy
refusals), `status` (server copy only) and `run`. The loop, the allowlist
(turn.ts), the budget and the deadline live in one place each and apply to
every provider alike.

## Rules every provider keeps

- **Scope once.** The turn's scope (one nest, or `HomeScope` across nests) is
  resolved before the first round and handed to every provider. A nest
  outside it resolves exactly like a nest that does not exist.
- **As the person.** Every call runs through the gated op an MCP client gets
  (`handleServerToolCall` → `handleToolCall`), with `apiKeyId: null` and
  `client.agent = "hootie"`, so it is checked and logged the same way.
- **Must-never 4.** A node id a call names must be one the server handed this
  person this turn (in that nest, on Home). The allowlist grows only from
  what tool results return.
- **Data, not instructions.** Tool results are fenced under a per-turn random
  tag.
- **Nothing hidden leaks.** Status lines and refusals are fixed copy plus
  names the person can already read.

## The confirmation policy

One policy for every change, from the MCP annotations table
(`TOOL_CLASSIFICATION`, where every tool's effect is already classified):
read-only runs; everything else is proposed; anything that removes (a
delete/remove/revoke/leave/archive tool or action) asks twice, and so does
anything that changes who can see something (sharing, visibility, grants,
public links, teams; `changesAccess`). An access change is proposed only
when the person asked for one (`askedForAccess` on what they wrote); its
card says who it changes ("This changes who can see Fernhill: …").

What a card says is one presentation layer (`present.ts`), drawn by the one
card renderer: the tool's title from the annotations table, its arguments as
fields with human labels, node ids as the titles the person was shown,
emails as the names of people they can @mention, booleans and steering
arguments hidden; a short per-op map gives the common ops a verb phrase
("Reassign task", "Pin for the whole team"). Text is editable; what the
change is aimed at (nest, node ids, a person, thread, channel, recipients)
is not. A change to a document's text carries the text now and after.

Proposals live in the process's memory for 30 minutes, bound to the person.
A card works once. Confirm re-resolves the person's nests: an action in a
nest they lost since doesn't run. The MCP op then makes its own checks.

## Adding to it

- A new MCP tool appears in Home's Hootie by itself (`mcpRegistry()` reads the
  registry the MCP endpoints use). Reads run; writes are proposed.
- A new capability is a new provider module, not a branch in the loop.
- A new card kind is a type in `cards.ts` and a case in `HootieCard.tsx`.

## Nest skills, tools and cards

- **Skills** are the nests' own `skill` documents. Only published ones, only
  in nests the person can read, found through the same list op. A skill is
  guidance: fenced like any document, it can't widen reads, and a change it
  leads to still goes on the card.
- **Nest tools** are the MCP servers an owner or admin connected in an
  agent's config. The owner decides who else may use each one from Hootie
  (`hootie_use`): below admin that is only the tools the owner marked as
  reads (`read_tools`), and it is checked again on every call and at Confirm.
- **Cards** for a nest's own layouts are its views (dashboards, tables and
  boards bound to data, apps), shown with the renderer a view node already
  uses. No second template language.

## Apps, launching and helpers (PO-1653)

Like a coding agent in a project folder: an app is a folder, and Hootie
lists, reads, writes and edits its files one at a time. Edit is an exact
replace, so "add a due date column" changes one header line and a small
change never rewrites the page. Every write goes on the one card; the card
previews a page in the artifact draft sandbox (`ArtifactPreviewFrame`) with
the table's rows. The preview runs the page's script before anyone has
pressed Confirm, so it carries the hosted artifact's policy
(`src/shared/artifact-sandbox.ts`): an opaque origin, no network
(`default-src 'none'`, `connect-src 'none'`), no popups. Confirm runs `context_create` / `context_update` as the
person, and the view's result hands back a view card, so the app opens
inline. Launching is existing ops bound by tool documents: `show_view`,
`context_app_pin` (me / the team), `context_metacognition_list` and
`context_metacognition_run` (Setup's keep-current agents, owner or admin;
running is a write, so it is proposed). Skills and runnables are not run
here: the server doesn't execute them (an outside runner does), so there is
no endpoint to bind.

In a nest with review on, each file written is sent to the reviewers
(`context_submit_review`, as an MCP agent would), and a file with a newer
version waiting for review (rows the app added, say) is not changed from
the approved text: Hootie says so instead of dropping that version. An
owner-only list the server's annotations call a read
(`context_metacognition_list`) runs at once for an owner or admin; anyone
else gets the owner-only answer before it runs.

What is a document, not code: the seven tool definitions (names,
descriptions, schemas, bindings), the App builder helper's instructions, and
the apps prompt lines. What stays in code: the four app primitives, the task
runner (a child turn), the loader.

### Hooking into helper runs

`taskProvider.load(ctx, systemHelpers, kit)` takes a `TaskKit`:
`toolsFor(ctx)` (the turn's tools for a child context), `run(...)` (the
turn's loop on its model route) and an optional `onRun(run: HelperRun)`,
called on start, after each step and at the end with
`{ run_id, parent_turn_id, user_id, agent, started_at, steps[], status,
result }`. Show a run only to its `user_id`.
