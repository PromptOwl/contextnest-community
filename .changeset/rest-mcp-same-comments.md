---
"@promptowl/contextnest-community": patch
---

Comments read the same over REST and MCP. A comment posted with `POST /nests/:nestId/nodes/:nodeId/comments` now shows in `context_comments`, and one posted with `context_comment` shows in `GET …/comments`.
