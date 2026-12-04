---
"@promptowl/contextnest-community": patch
---

The `context_bulk_update` MCP tool description now says what happens when the client times out: the batch still finishes on the server, and re-running the same call is safe because nodes it would not change are not written again.
