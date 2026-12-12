---
title: Hand work to another agent
name: hand_off
binds_to: primitive:hand_off
writes: false
input_schema:
  type: object
  properties:
    to:
      type: string
      description: The agent's handle.
    brief:
      type: string
      description: What they should do, in at most 1000 characters.
  required: [to, brief]
---
Hand part of this task to another agent the person tagged. They act after your answer, in this thread.
