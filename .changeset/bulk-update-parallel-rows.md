---
"@promptowl/contextnest-community": patch
---

Bulk update (board List view, REST `POST /nests/:id/nodes/bulk-update`, MCP `context_bulk_update`) takes the nest's vault lock once for the whole batch and writes up to 8 rows at a time, instead of taking the lock for each row and writing one row after another. On nest-dev (Cloud Storage), a 100-node tag edit took 270 s and timed out over MCP at 60 s. Needs `@promptowl/contextnest-engine` with `OperationContext.vaultLockHeld`.
