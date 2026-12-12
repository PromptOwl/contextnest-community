---
title: Run a keep-current agent
name: context_metacognition_run
binds_to: mcp:context_metacognition_run
writes: true
---
Run one of a nest's keep-current agents now, as its "Run now" does: { nest, agent: the agent document's id from context_metacognition_list }. The server runs it in the background; it never publishes, its changes go to review. Owner or admin only. Proposed on the card: running is a change.
