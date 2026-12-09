---
"@promptowl/contextnest-community": minor
---

Add an agent (PO-1557): Chat > My agents, the chat @-list and a nest's Collaborators tab now add an agent by hiring it. "I already have one" gives the agent its own key, shown once with the setup for Claude Code or another MCP client, then waits for its first contact ("Connected" with the time, or what to check after 10 minutes with none). "One of ours" lists Hootie and the watcher, with the reason when one is unavailable. The Collaborators tab lists the nest's agents with their state, who added them and Let go. Writers may add an agent they run, as the hire rule already allowed; Control room > Agents keeps the ledger register form. `GET /nests/:id/hire` now returns `last_used_at` for a key agent.
