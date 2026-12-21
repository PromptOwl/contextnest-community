---
"@promptowl/contextnest-community": patch
---

Bulk update (board List view, REST `POST /nests/:id/nodes/bulk-update`, MCP `context_bulk_update`) writes up to 8 nodes at a time and takes the nest's write lock once per group of 25, instead of once per node with one node after another. On nest-dev (Cloud Storage), a 100-node tag edit took 270 s and timed out over MCP at 60 s. Other writes in the nest run between groups. An unexpected error on one node is reported on that node and does not stop the rest. The same id sent plain and URL-encoded is one row. Moving a task while another write to it is in progress no longer drops that write's priority, due date, assignee or custom fields. Raises `@promptowl/contextnest-engine` to 3.8.0.
