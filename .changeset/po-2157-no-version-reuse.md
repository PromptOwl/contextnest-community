---
"@promptowl/contextnest-community": patch
---

A version number is never used twice, so a stale version check can no longer miss a colleague's draft (po-2157).

- After a draft is discarded, the next draft or published version takes a new number. Before, it took the discarded draft's number again.
- `POST …/discard` and `POST …/revert` read `X-Base-Version`, as a save does. They answer `409` when the document changed, and `400` when the header is not a whole number.
- Discard and Restore in the web app send the version on screen.
- Migration `135_node_version_marks` adds one table (SQLite and Postgres).
