---
"@promptowl/contextnest-community": minor
---

A channel's header now says who is listening: "<name> is listening", "is off" or "cannot run", as a button with the state in words. Its panel shows the agent's name, what it does, its last check and whose model it runs on. Any member can turn it off (proposed decision D4); only the nest's owner or an admin can turn it on. Turning it on reads only what is said after. A run that was talking to the model when it was turned off files nothing. While it is off, the channel says who turned it off and when. A person is told once, before writing, that an agent reads the channel. The nest's owner or an admin can name the nest agent (`PUT /nests/:id/nest-agent`, MCP `context_channel_watch` action `rename`); old @mentions still point to it. New server setting `CHANNEL_AGENT_DEFAULT_ON` (proposed decision D3, off by default): new public channels start with the agent on, in asks mode.
