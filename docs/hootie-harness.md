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
                    or editors/readers if the owner set hootie_use): read-only
                    tools run, the rest are proposed
  skills-provider.ts the nests' published `skill` documents, listed with the
                    MCP list op as the person, matched to the question by
                    title, named in the prompt; use_skill reads one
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
  (`hootie_use`), and the permission is checked again on every call.
- **Cards** for a nest's own layouts are its views (dashboards, tables and
  boards bound to data, apps), shown with the renderer a view node already
  uses. No second template language.

## The Agents room (PO-1655)

Several in-house agents can take one task in a channel thread. Nothing here
is a second turn driver, confirm flow or mention path:

- **Nest agents are documents.** A published `agent` document under
  `agents/` (or tagged `subagent`) is `@<its-slug>` in chat
  (`agents/nest-agents.ts`). Its body is guidance added after the standing
  instructions; it runs the ordinary channel turn (`ask-nest.ts`) as the
  person who tagged it, with their reads and the same propose tools.
- **A crew orders turns, it doesn't run them** (`agents/crew.ts`). The
  first agent tagged leads and gets one more provider, `hand_off`
  (`agents/handoff-provider.ts`), naming only the other agents the person
  tagged. Handoffs are posted with the existing `handoff` mark; handed-to
  agents run next with the brief, and get no `hand_off` (depth 1).
- **Every turn after the first passes the wake fence** (`agent-wake.ts`
  `relayHeld`), so in-house relays stop where outside agents tagging each
  other stop; the asking message carries `wake_paused`.
- **One run registry** (`agents/runs.ts`). The run record is `HelperRun`
  (run id, parent, agent, steps, status, result), the shape Hootie's task
  tool builds; its runs come in through the task tool's own hook
  (`kit.onRun = agentRuns.report`), channel turns start theirs here, and the
  room, REST and MCP only read. Live state is process memory: when an agent
  posts, its steps go on the message (`steps`), so the thread keeps the trace.
- **Tool words are documents.** `hand_off`'s description, schema words and
  prompt line are `seeds/hootie-system/tools/hand_off.md` and
  `prompts/hand_off.md`; the code is only the executor. A thin temporary
  reader (`agents/system-docs.ts`) reads them until the system-nest loader
  lands.

## The Control room, live in the Agents room (PO-1666)

For a nest's owners and admins, Chat > Agents opens with one line on the
nest's keep-current (metacognition) agents: running, paused, failing, next
run, cost this week, waiting for review (`chat/control-health.ts`). It is
computed on read from the metacognition store, agent stats over `runs` +
`run_steps`, the schedules rows and the ledger rollups; nothing is timed and
no model is called. Acting is Hootie's tool documents over existing ops, each
`writes: true`, so one proposal and one confirm card:
`seeds/hootie-system/tools/pause-agent.md` (context_metacognition_configure,
enabled), hootie-apps' `run-agent.md` (context_metacognition_run) and
`schedule-agent.md` (context_metacognition_schedule, the MCP twin of
/schedules for a metacognition agent).
