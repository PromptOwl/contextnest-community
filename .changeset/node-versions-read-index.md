---
"@promptowl/contextnest-community": patch
---

The document list and `context_list` read the status, author, collaborators and last editor of each document from an index, not from every version row of the nest. The output does not change. On Postgres the index is built in the background at startup, so a large server can take longer to start once after the upgrade.
