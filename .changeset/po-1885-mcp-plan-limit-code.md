---
"@promptowl/contextnest-community": patch
---

When an MCP tool grants a seat and the plan has no seat left, the tool error now has the code `PLAN_LIMIT` with `limit` and `max`, the same refusal REST gives as `402 plan_limit`. Before this fix, the code was `VALIDATION_FAILED`, so an agent could not tell a full plan from bad input.
