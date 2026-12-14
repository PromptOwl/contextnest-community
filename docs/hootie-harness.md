# Hootie harness: one loop, pluggable tool providers

Hootie is a thin harness over what the server already has. It adds no
service of its own: every read and write it makes is an existing operation
(an MCP op, `resolveContext`, `buildMyWork`) run as the signed-in person.

## The shape

```
route (routes.ts)            one handler for a nest's Hootie and Home's
  │  principal (principal.ts)  who asks, which nests they may ask about — once per turn;
  │                            stillAllowed() is the one live re-check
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
  mcp-provider.ts   the MCP registry, generated: list_nests, and find_tools /
                    call_tool for every op no document binds. Home and a
                    nest's panel alike: in one nest, `nest` defaults to it
  tool-docs.ts      ("docs") tools as DOCUMENTS in the system nest's tools/:
                    each binds an MCP op (`mcp:<op>`) or an app primitive
                    (`primitive:<name>`); a document never widens
  app-files.ts      the app primitives that read (app_files, app_read)
  app-provider.ts   the app primitives that write (app_write, app_edit):
                    proposed with run "app", applied again at Confirm
  task-provider.ts  ("task") hand work to a helper (agents/ documents and a
                    nest's `subagent` skills) as a child turn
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

- **Principal once.** The turn's principal (one nest, or every nest the person reads) is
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

## Interfaces other modules plug into

Keep these small. A change to one is a change to every provider.

### `principal.ts`

```ts
resolvePrincipal(userId, email, baseUrl, { nestId?, sessionAlive? }): Promise<Principal>

class Principal {
  userId; email; baseUrl;
  nestId: string | null;                  // a nest's panel; null on Home
  nests: ReadonlyMap<string, ReadableNest>; // id, name, permission, pinned, document_count
  resolveNest(ref): ReadableNest | null;  // id or exact name; the turn's nest when unnamed
  ranked(): ReadableNest[];               // pinned first, then fuller
  stillAllowed(nestId = this.nestId): Promise<boolean>; // THE live re-check (session + nest)
  permissionNow(nestId): Promise<NestPermission>;      // live, not the snapshot
  member(nestId): Promise<boolean>;       // once per turn
  chatOn(nestId): Promise<boolean>;       // once per turn
}
```

Resolved once per turn (one index query on Home, one access query in a
nest). Providers never query permissions themselves: they read
`principal.nests` for the snapshot and ask `principal` for anything live.
Confirm asks `canStillAsk` (access.ts, the one query behind `stillAllowed`)
for each action's nest right before it runs.

### `providers/index.ts`

```ts
interface ProviderContext extends RegistryContext {
  // RegistryContext: principal, turn, client, seen, names?, proposals?, people?, request?
  message: string;     // verbatim
  question: string;    // without @names
  gathered: Gathered;  // what context.ts read before round one
}
interface Provider {
  id: string;
  enabled?(ctx): boolean;                    // feature switch / surface; default on
  tools(ctx): HootieTool[] | Promise<HootieTool[]>;
  promptLines?(ctx): string[] | Promise<string[]>;  // only when the round may use tools
}
PROVIDERS(): Promise<Provider[]>             // the one list
toolsFor(ctx, list?): Promise<{ tools, lines }>
```

A new provider is one module exporting `provider` plus one line in
`PROVIDERS`. Its prompt lines live with it; `prompt.ts` keeps only the rules
every surface shares (grounding, citation, the data fence, the confirm rules
when the turn can propose, no machinery in answers). A tool declares its
budget bucket (`kind`: "search", "read", or its own, which gets the
`lookups` allowance) and, optionally, the `budgetRefusal` the model hears
when it is spent; the loop has no per-tool copy.

### `context.ts`

```ts
assemble({ principal, message, nodeId?, client? }): Promise<Assembled | null>
  // { gathered, anchor, first, question, standing }; null = open document not readable
broaden({ principal, question, first, gathered, client? }): Promise<void>   // one nest
acrossNests(principal, f: (nest) => Promise<T>, { max?, ms?, all? })
  : Promise<Array<{ nest, value: T }>>     // THE fan-out: ranked, ≤ MAX_NESTS, ≤ PRELOAD_MS each
mayNameSomeone(message): boolean           // gate for reading rosters before round one
```

Every pre-first-token read goes through `assemble` or `acrossNests`. A nest
slower than `PRELOAD_MS` (4 s) is left out of the first look, never waited
on. The rosters (`people.ts`) are read before round one only when the
message may name someone.

### `confirm.ts`: `propose()`, the one write gate

```ts
propose(ctx: { proposals?, request?, turn }, p: Proposal): ToolOutput
interface Proposal {
  tool; args; nest: { id, name, permission } | null;
  title; fields; recipients?; diff?; caution?;
  effect?;            // default: effectOf(tool, args)
  run?: string;       // the executor; default "mcp"
  ref?: object;       // what the executor needs besides the args
  readerMay?: boolean // a reader may ask for this (a message)
}
registerExecutor(run: string, (args, { who, tool, nestId, ref, batch }) => Promise<string | { text, isError }>)
Proposals.commit(): Promise<ConfirmCard | null>   // stored in hootie_batches
confirmBatch({ who, batch, approve, strong, stillInScope })
```

Every write a turn wants goes through `propose()`: it owns the checks
(writing not offered here, a read-only nest, an access change nobody asked
for, a full card) and the fixed copy the model hears. Nothing runs in the
turn. A proposal is data: the executor is named, not captured, so a batch
lives in the database (`hootie_batches`) for 30 minutes, bound to the
person, and confirms the same after a restart or on another instance.
Executors in code: `mcp` (the same MCP op, write capability), `message`,
`external` (found again by name, only while the person still manages the
nest) and `mention` (the exchange as a comment). An @mention in a nest's
panel is a proposal on the same card.

### `system-nest.ts`: Hootie's documents, one loader

```ts
systemDoc(rel): Promise<{ meta, body }>   // approved version in the system nest, else the seed
systemDocNow(rel): { meta, body }         // the same, sync, after the turn's refreshSystemDocs()
refreshSystemDocs(): Promise<void>        // one query for approved versions; rebuilds only what changed
systemFolder("tools" | "prompts" | …)     // every live document in a folder (seed + admin-added)
systemPrompt(nodeId): Promise<{ text, version }>   // body only, cached by approved version
```

The served set is exactly the approved documents plus the seeds, rebuilt
by every `refreshSystemDocs()`: a document deleted from the nest is gone on
the next turn (and its seed, if it had one, is back). To retire a seed,
approve a version of it whose settings say `disabled: true`; `systemFolder`
leaves such a document out. A tool document whose `name` is taken — by a
tool a provider's code brings, or by an earlier document — is dropped and
logged where the turn's tools are put together (`toolsFor`,
`admitDocTools`). The system nest itself can't be deleted or archived
(`nests/service.ts`), and a stored id that no longer names a nest is
replaced by a new, seeded nest (`ensureSystemNest`).

What Hootie is told and which tools it gets are documents in the system
nest (created once, admin-owned, governed; kept out of the nest list and
reached from Settings → Hootie → "Prompts and tools"). `seeds/_hootie-system/` in
the repo is only the first-run seed, and the fallback for a document with no
approved version.

- `prompts/answering`, `prompts/tool-results`, `prompts/proposing`: the rules
  (`prompt.ts` only assembles them, around the cache break).
- Provider lines are prompt documents with `requires: [tool]`, `{searches}`
  and `{reads}` filled per turn. A provider writes no prompt text in code
  unless it is computed (skills, helpers).
- `tools/*` (`tool-docs.ts`, the format): `binds_to: mcp:<op>` or
  `primitive:<name>`, `writes`; the body is the model's description (empty:
  the op's own). A document never widens. An admin adds a tool by adding and
  approving a document; no deploy.
- `agents/*`: helpers for the `task` tool. `prompts/*` with `requires`: lines
  added when the turn has those tools.

Settings (frontmatter in a seed; a leading ```yaml block in the nest) are in
`meta`. Not yet bound: `outside`, `webhook` and `compose` tool documents.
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

`taskProvider.load(ctx, skills, systemHelpers, kit)` takes a `TaskKit` (wired as the `task` provider in `providers/index.ts`; the route sets `ctx.helper`):
`toolsFor(ctx)` (the turn's tools for a child context), `run(...)` (the
turn's loop on its model route) and an optional `onRun(run: HelperRun)`,
called on start, after each step and at the end with
`{ run_id, parent_turn_id, user_id, agent, started_at, steps[], status,
result }`. Show a run only to its `user_id`.

## runner.ts: how every turn reaches the model (step 4)

Home and a nest's panel (`routes.ts`), a conversation thread and MCP ask
(`agents/ask-nest.ts`), and a helper's child turn (`task-provider.ts`) all go
through one module. Each caller keeps only what it does with the events: its
sink.

```ts
hootieRoute(): Promise<{ picked; route: ModelRoute } | null>   // the one model setup (po-1419 fallback)
loop(hr, { system, cacheBreak?, turns, tools, turn, fenceTag, signal, stillAllowed }): AsyncGenerator<AgentEvent>
runTurn(hr, { prompt(canSearch), turns, tools, turn, fenceTag, signal, stillAllowed,
              sink(ev), refused?(), again?(answer), proposed?(), timedOut?() }): Promise<{ answer; toolsRefused }>
HELPER_RESERVE_MS   // what a helper leaves its parent to answer (TaskKit.until)
```

`runTurn` runs the rounds every caller had its own copy of:
- tools first;
- without tools when the model or its gateway refuses them (`refused` looks
  further first);
- again without tools when `again` says the first answer should be re-done
  (the panel's thin-retrieval broadening);
- the stopped-looking line when the budget or the clock ended the looking.

An answer is never re-run for what it says. A retry for "said it proposed,
proposed nothing" was removed (PO-1720): only the answer's wording could
trigger it, so "Dana proposed the new pricing" did, and the second round
could put a card in front of the person that nobody asked for.

A helper's clock is the lesser of its own budget and the parent's `until`,
so a helper never spends the time its parent needs to answer.

## One tool stack (F2)

A nest's panel and a channel's @hootie run on Home's providers with a
one-nest principal: the `mcp` provider and the tool documents, reads only
(no `proposals` in the panel; a channel's writes are proposals on the one
card). There is one allowlist (`allowNestNodes`) and one status copy (the
tool's title and the nest's name). What the old eight tools did that the
ops don't, the provider does once for every surface:

- `admitCall`: `nest` defaults to the turn's nest; a document named by its
  exact title (in `id`, `node_id`, `node`, or an op's `title` lookup) is the
  one allowed node with that title in that nest, else refused; schema enums
  and prototype keys are checked before anything runs.
- `runEntry`: a page the call names is checked right before it is read
  (`principal.mayOpen`, the per-page share check); `context_search` hands
  the model the hits as documents through `Gathered.take`, only what's new.
- `callAs`: in a nest's own turn the op runs as that nest's MCP endpoint
  runs it, so someone who reaches the nest through a document share reads
  what the share gives; the board ops are not offered to them
  (`principal.grantOnly`).

## A channel's writes are on the one card

`@hootie` in a channel (`agents/ask-nest.ts`) gets the same `Proposals` as
Home. A write the model calls becomes a proposed action. When the answer is
posted, the turn's actions are committed as one stored batch bound to the
asker, and the answer's message carries the card under the server-only
client key `confirm` (`agents/reserved.ts`). The timeline
(`channel-service` `toMessages`) reads it back as `{ open, count, card }`:

- `card` is shown only to the person the batch is bound to, while it is
  open;
- everyone else sees the count and whether it is still waiting.

The asker confirms through `POST /hootie/confirm`, as on Home, and the op
runs as them. An answer that isn't posted (`post: false`) stores nothing and
lists what it would have proposed. Hootie never files a document under
`nodes/channels/` (`admitCall`), so no write can squat on a channel's name.
The review-queue proposal path (`proposal-tools.ts`, `proposals.ts`) is gone.
Old proposal cards still read back with their review's live status.

## The Agents room (PO-1655)

Several in-house agents can take one task in a channel thread. Nothing here
is a second turn driver, confirm flow or mention path:

- **Nest agents are documents.** A published `agent` document under
  `agents/` (or tagged `subagent`) is `@<its-slug>` in chat
  (`agents/nest-agents.ts`). Its body is guidance added after the standing
  instructions; it runs the ordinary channel turn (`ask-nest.ts`, on the
  runner) as the person who tagged it, with their reads, and its writes are
  proposals on the one confirm card like Hootie's.
- **A crew orders turns, it doesn't run them** (`agents/crew.ts`). The
  first agent tagged leads and gets one more provider, `hand_off`
  (`agents/handoff-provider.ts`), naming only the other agents the person
  tagged. Handoffs are posted with the existing `handoff` mark; handed-to
  agents run next with the brief, and get no `hand_off` (depth 1).
- **Every turn after the first passes the wake fence** (`agent-wake.ts`
  `relayHeld`), so in-house relays stop where outside agents tagging each
  other stop; the asking message carries `wake_paused`.
- **One run registry** (`agents/runs.ts`). The run record is the task
  tool's `HelperRun` (task-provider.ts); Home's helper runs come in through
  `TaskKit.onRun` (routes.ts passes `agentRuns.report`), channel turns start
  theirs here, and the room, REST and MCP only read. Live state is process
  memory: when an agent posts, its steps go on the message (`steps`), so the
  thread keeps the trace.
- **Tool words are documents.** `hand_off`'s description, schema words and
  prompt line are `seeds/_hootie-system/tools/hand_off.md` and
  `prompts/hand_off.md`, read with `systemDoc()` (system-nest.ts); the code
  is only the executor.

## The Control room, live in the Agents room (PO-1666)

For a nest's owners and admins, Chat > Agents opens with one line on the
nest's keep-current (metacognition) agents: running, paused, failing, next
run, cost this week, waiting for review (`chat/control-health.ts`). It is
computed on read from the metacognition store, agent stats over `runs` +
`run_steps`, the schedules rows and the ledger rollups; nothing is timed and
no model is called. Acting is Hootie's tool documents over existing ops, each
`writes: true`, so one proposal and one confirm card:
`seeds/_hootie-system/tools/pause-agent.md` (`pause_agent`:
context_metacognition_configure with only `enabled`, which switches a saved
agent on or off and keeps its settings; a tool document's `input_schema` is
also what reaches its op), `run-agent.md` (context_metacognition_run) and
`schedule-agent.md` (context_metacognition_schedule, the MCP twin of
/schedules for a metacognition agent).

## Next: metacognition on the loop (F5)

Not built yet. This is the plan, so whoever picks it up starts from the code
as it now stands.

**F5: metacognition on the one loop.** The cost is about 400–600 lines
saved, and the blast radius is higher.
1. Move model setup into `runner.ts` `hootieRoute()` and its tuned-then-plain
   fallback. `metacognition/model.ts` `createTurn` keeps only the
   whole-message call. Fold the judge's and the watcher's `new ModelRoute`
   in as well.
2. Give `runAgent` an `onRound(usage)` hook and a per-round call cap.
   Metacognition's token, step and time caps and its step notes become that
   hook.
3. Make metacognition's tools providers that act as the persona:
   - reads through `callAs`;
   - drafts through one `fileDraft()`, taken from `metacognition/tools.ts`
     the way `propose()` is shared;
   - outside tools through one pooled MCP provider, which
     `external-provider` also uses.
