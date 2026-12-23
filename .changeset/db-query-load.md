---
"@promptowl/contextnest-community": patch
---

Less database work on three busy paths. The dashboard and the MCP nest index count documents once per document instead of once per version, and only for the caller's nests; the counts do not change. Access to a nest is looked up once per request instead of up to a dozen times; any change made in the request is seen at once. A browser session's "last active" time is written at most every 5 minutes instead of on every request, so the Teammates page can show a time up to 5 minutes old.
