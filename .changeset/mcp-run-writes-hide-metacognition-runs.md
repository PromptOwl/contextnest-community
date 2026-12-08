---
"@promptowl/contextnest-community": patch
---

MCP run writes now hide a metacognition agent's run below owner or admin, as REST does (PO-1558). `workflow_run_step`, `workflow_run_close`, `context_agent_run_step` and `context_agent_run_close` answer "Run not found" for such a run, so an editor can no longer confirm it exists, add a step to it, close it or cancel it. `workflow_run_step` and `workflow_run_close` also refuse to add a step to, or close, a server-executed run for anyone (cancel stays allowed), the same as `POST /runs/:id/steps` and `PATCH /runs/:id`.
