---
"@promptowl/contextnest-community": patch
---

Comments posted over REST now show in the web comments panel, where people can reply to them, resolve them and reopen them. REST, MCP, the panel and the activity log read one comment store. An upgrade copies existing REST comments into it and keeps their ids. A comment thread now has one status: resolving any comment resolves its thread, and a reply reopens it.
