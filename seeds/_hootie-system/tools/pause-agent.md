---
title: Pause or resume an agent
name: pause_agent
binds_to: mcp:context_metacognition_configure
writes: true
input_schema:
  type: object
  properties:
    nest:
      type: string
      description: The nest's name or id.
    agent:
      type: string
      description: The agent's document id, from context_metacognition_list.
    enabled:
      type: boolean
      description: false pauses it, true resumes it.
  required: [agent, enabled]
---
Pause or resume one of a nest's keep-current agents. Only its switch changes; its settings stay as they are. Owner or admin only. Proposed on the card: it is a change.
