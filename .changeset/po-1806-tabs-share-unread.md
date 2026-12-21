---
"@promptowl/contextnest-community": patch
---

With live updates on, several open tabs in a busy chat no longer hit the unread-count limit (60 requests a minute) and freeze the chat badge. The tabs of one browser now share one read of `GET /me/chat/unread`: when one tab has read the count in the last 1.5 seconds, the other tabs use that answer and do not ask the server. The server limit is unchanged.
