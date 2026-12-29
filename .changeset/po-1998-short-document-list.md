---
"@promptowl/contextnest-community": minor
---

`GET /nests/:nestId/nodes?summary=1` returns a short document list: only the id, title, type, tags, status and completion time of each document. It lists the same documents as the full list for every caller, and does less work on the server. The full list does not change (po-1998).
