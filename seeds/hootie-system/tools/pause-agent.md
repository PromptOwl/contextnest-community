---
name: context_metacognition_configure
binds_to: mcp:context_metacognition_configure
writes: true
---
Pause or resume one of a nest's keep-current agents, or change its settings: { nest, agent: its document id, ...its settings, enabled }. This replaces the agent's stored settings, so first read them with context_metacognition_list and send them all back unchanged except what the person asked for (enabled: false pauses it, true resumes it). Owner or admin only. Proposed on the card: it is a change.
