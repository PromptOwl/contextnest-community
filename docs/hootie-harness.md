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

## Adding to it

- A new MCP tool appears in Home's Hootie by itself (`mcpRegistry()` reads the
  registry the MCP endpoints use). Reads run; writes are not offered yet.
- A new capability is a new provider module, not a branch in the loop.
- A new card kind is a type in `cards.ts` and a case in `HootieCard.tsx`.

## Next (planned)

- Writes and messaging: the registry's write tools and the chat tools
  (`context_message`, `context_comment`) behind one confirmation policy: the
  call becomes a proposed action, the panel shows one card (nest, target,
  fields, diff), Confirm runs the same op as the person; destructive ops get a
  stronger confirm.
- External tools: a provider over the MCP client that already exists
  (`src/metacognition/mcp-client.ts`), writes behind the same confirm.
- Nest skills, tools and cards: a provider reading `skill` nodes the person
  can read, and card templates rendered with the existing view renderers.
