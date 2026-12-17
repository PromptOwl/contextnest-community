---
"@promptowl/contextnest-community": patch
---

A view-only member of a governed nest no longer reads unpublished drafts. A `read` collaborator, a team viewer, a nest-scope viewer steward or a `read` share grantee now gets the approved version of each document in the reader, search, lists, the census, version history, `/context`, bundle exports, PDFs, tables, the graph, Hootie and MCP. A document that was never approved is hidden from them. They still see a draft that they can edit or that is their own. `POST /table-query` now accepts read permission, as API.md documents.
