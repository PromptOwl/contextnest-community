---
"@promptowl/contextnest-community": patch
---

The MCP tool `context_metacognition_configure` no longer takes `dry_run`. A call that sends `dry_run` (any value) is refused with `VALIDATION_FAILED`, the message names `context_metacognition_preview`, and nothing is saved. Migration: to check a config without saving, call `context_metacognition_preview` with the same arguments, then call `context_metacognition_configure` without `dry_run` to save it.
