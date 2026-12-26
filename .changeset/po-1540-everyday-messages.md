---
"@promptowl/contextnest-community": minor
---

Team chat keeps what you type and says what became of it.

- A draft stays in its channel, direct message or thread, also after a reload and in the chat that opens beside a page. It is removed when you send it, empty the box or sign out, or when somebody else signs in. Drafts are kept as plain text in the browser's own storage and never go to the server. An expired session keeps them.
- You can go on writing while a message is on its way, and messages arrive in the order you wrote them.
- A message that fails stays in its place with the reason, Retry and Delete. It says "Not sent" only when that is certain. When the server gives no answer, the page asks again without posting the message twice, if the server supports that.
- The chat says when it has no connection to the server.
- A screen reader reads out new messages from others.
- The Up arrow in an empty box edits your last message.
- **Change to authentication:** a request with the session cookie may say whose it is (`X-CN-Sent-By: <user id>`). When somebody else is signed in by then, the server answers `409` with the code `other_person` and does nothing. The chat sends this with every message, so that a waiting message of one person is never posted as another. The header can only refuse. Without it, and with API keys and OAuth tokens, everything is as before. `GET /auth/admin-status` now gives the caller's own user id (`me.id`).
