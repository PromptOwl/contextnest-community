---
"@promptowl/contextnest-community": patch
---

A private channel shows its lock, not a "#", on Home and /chat, in Mentions and in the composer. `GET /me/chat/unread` channel rows carry `private`; mention rows carry `channel_private` (PO-1639). The same holds for message search, saved messages, the pins and members panels, chat toasts and titles, browser alerts and the agents list: search hits, saved rows and `GET /me/chat/agents` threads carry `channel_private` too.
