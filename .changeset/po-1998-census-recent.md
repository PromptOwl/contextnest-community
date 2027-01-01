---
"@promptowl/contextnest-community": patch
---

A nest with recent chat no longer downloads its full document list on every page to fill **Recently edited**. `GET /nests/:nestId/census` now returns the 5 newest documents in `recent` as well as any newer channels or conversations, so `recent` can hold up to 10 items (po-1998).
