---
"@promptowl/contextnest-community": patch
---

A private channel shows its lock, not a "#", on Home and /chat, in Mentions and in the composer. `GET /me/chat/unread` channel rows carry `private`; mention rows carry `channel_private` (PO-1639).
