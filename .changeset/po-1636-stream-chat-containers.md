---
"@promptowl/contextnest-community": patch
---

Fixed (PO-1636): the document stream (`GET /me/stream`, MCP `context_stream`) listed a nest's direct messages, group conversations and private channels to every member who reads the whole nest, not only to their members. A DM or private channel now shows only to its members, in items, `total` and the facet counts alike; its members still see it on the stream.
