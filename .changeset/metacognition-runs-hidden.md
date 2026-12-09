---
"@promptowl/contextnest-community": patch
---

A metacognition agent's runs and their cost are now hidden from anyone below owner or admin of the nest (PO-1558 access table). `GET /runs/:id` and MCP `workflow_run_get` return 404 for such a run, and `GET /nests/:id/runs` and MCP `workflow_runs_list` leave them out. Before, an editor could read a run's full trace, which for a test run holds the text the agent would have proposed. Other fixes: a schedule refuses an empty or non-string `at_time`, and a `weekday` or `time_zone` sent without `at_time`, with 400 instead of ignoring them. A time of day the clocks skip (for example 02:30 on the spring-forward day) now runs just after the gap, not an hour early. A failed test run's alert and the agent's prompt name the person who started it, not `test:<email>`.
