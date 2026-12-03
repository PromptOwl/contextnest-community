---
"@promptowl/contextnest-community": patch
---

A review rejection's reviewer and reason are now readable outside the review screen. MCP `context_versions` adds "changes requested by <reviewer>: <reason>" (or "rejected by …") to the rejected version's line, under the same identity and reader rules as the REST version history. The document stream, in the app and over MCP `context_stream`, shows "Rejected by <reviewer>: <reason>" on a rejected version. Public readers still see neither.
