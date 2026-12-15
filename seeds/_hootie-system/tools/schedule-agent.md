---
title: Schedule an agent
name: context_metacognition_schedule
binds_to: mcp:context_metacognition_schedule
writes: true
---
Read or change when one of a nest's keep-current agents runs on its own: { nest, agent: its document id, every_minutes, enabled }. Daily is 1440, weekly is 10080; enabled false stops the schedule but the agent can still be run now. Every scheduled run calls the model and spends the nest's budget. Owner or admin only. Proposed on the card: it is a change.
