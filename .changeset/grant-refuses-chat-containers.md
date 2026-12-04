---
"@promptowl/contextnest-community": patch
---

PO-1622: a share grant on a private channel or a conversation is refused. Only the chat routes (invite, join, leave) add a member, so MCP `context_grant` or an approved access request can no longer let a nest admin join a private channel or a one-on-one.
