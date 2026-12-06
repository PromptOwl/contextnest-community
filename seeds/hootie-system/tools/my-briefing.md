---
title: my_briefing
type: tool
tags: [hootie, tool, briefing]
name: my_briefing
description: >-
  What changed in this person's nests since their last visit to Home, and what
  waits on them (decisions, due and new tasks, @mentions, replies), each with
  why it is theirs. The same lines as the briefing card on Home. Use it for
  "what changed?", "what did I miss?", "catch me up".
input_schema: { type: object, properties: {} }
binds_to:
  op: context_my_work
  args: { sections: [briefing] }
writes: false
---
Home's briefing as a tool. It runs the person's own `context_my_work` with `sections: ["briefing"]`, so it reads only what they can read; it marks no visit and calls no model.
