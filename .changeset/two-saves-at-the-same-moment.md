---
"@promptowl/contextnest-community": patch
---

Discarding a draft no longer deletes an edit that a colleague made just before. `POST …/discard` and `POST …/revert` now read the optional `X-Base-Version` header, as `PATCH` does. When the document changed since that version, they answer `409` and leave it as it is. Without the header, both work as before.

`POST …/approve-with-edits` now compares `baseVersion` inside the document's write lock. Before, an author's save at the same moment as the reviewer's could be replaced without a warning.
