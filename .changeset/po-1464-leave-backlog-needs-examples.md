---
"@promptowl/contextnest-community": patch
---

A nest can now refuse to move a task out of a stage until the task has the sections it needs. Set `task_rules.leave_stage_sections`, for example `{ "backlog": ["Examples"] }`, in the nest settings. A task without an `Examples` heading then stays in backlog, and the move is refused with "Add the Examples section before this task leaves backlog." The rule applies in the web app, over REST and over MCP, and to everyone. Only an owner or admin can set it. There is no field for it in the settings screen yet: set it over REST or MCP.
