---
"@promptowl/contextnest-community": patch
---

PO-1555: a private channel can keep its own nest. Its readers are always the channel's members: removal, leaving, losing the parent nest, archiving and deleting the channel all apply at once. Membership changes through the channel only; invites warn first; promote saves into the channel's nest. A server admin sees the name and size only (`GET /admin/chat-nests`). A nest owner or admin can remove a person from a channel in its Members panel. A share grant on any private channel or conversation (MCP `context_grant`, an approved access request) is now refused: chat membership is managed through the chat routes only.
