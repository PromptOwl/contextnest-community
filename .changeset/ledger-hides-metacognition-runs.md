---
"@promptowl/contextnest-community": patch
---

The decision ledger now hides a metacognition agent's runs from anyone below owner or admin of the nest, the same as the runs routes (PO-1558). `GET /nests/:id/ledger`, its export, `GET /nests/:id/rollups` and MCP `context_agent_ledger`, `context_agent_ledger_export` and `context_agent_rollups` leave those runs out of the entries and the totals. `GET /ledger/:entryId` and MCP `context_agent_ledger_trace` return 404 for one.
