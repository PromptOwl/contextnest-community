---
"@promptowl/contextnest-community": patch
---

MCP `context_update` with `status: "archived"` now archives the document, the same as `context_archive`: a steward only, `changeNote` becomes the archive reason, and the call takes no other changes. Before, the engine read "archived" as "rejected", so the document stayed in lists, search and AI retrieval, accepted a new review, and could not be published. An archived document is out of lists, search and agent reads, refuses review, and comes back with `context_unarchive`.
