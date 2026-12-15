---
"@promptowl/contextnest-community": minor
---

Every nest starts ready (PO-1853). A new nest has a public #general, and everyone added to the nest is in it; migration `122_general_channels` gives existing nests one (`GENERAL_CHANNEL`, on with team chat). A nest with chat turned off gets #general when chat is turned on. Being added to a nest needs no Accept: the invite is a notice in My Work, and a shared nest card has Leave nest. A channel's Members list offers to add someone who is not in the nest. An admin can make a team from the nest's people (REST and MCP `context_nest_teams` create). Empty pages share one empty state with a next step that fits the role.
