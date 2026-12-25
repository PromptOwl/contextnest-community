---
"@promptowl/contextnest-community": minor
---

Agent and skill documents keep their Claude Code keys (`name`, `tools`, `allowed-tools`, `reads`, `writes`, `mode`, `drive`, `source`, `runs`) in a new `construct` block. You can set it when you create, update or push a document, over REST and MCP, and read it back. A person or agent who gets the approved version of a document gets the approved block too, never the one in a pending draft. When a push waits for confirmation, the reviewer sees the block before they confirm. Creating a document, over REST, MCP or a push, now also stores its `description`.
