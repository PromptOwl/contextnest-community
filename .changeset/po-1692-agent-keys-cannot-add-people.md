---
"@promptowl/contextnest-community": patch
---

Security fix: a hired agent's key can no longer add people to its nest. Before this fix, an agent hired by a writer could share the nest with any address, over REST (`POST /nests/:id/collaborators`) and over MCP (`context_share_nest`), because a writer may invite and the agent writes as an editor. Now the agent is refused with 403, and its key can only read the nest's people, settings, publishing, keys and automation routes, never change them. The person who hired it can still share the nest.
