---
"@promptowl/contextnest-community": patch
---

When MCP `context_delete` refuses a caller, it now suggests `context_request_deletion` only to a caller who can request a deletion. A viewer no longer gets the suggestion, because `context_request_deletion` refuses viewers too.
