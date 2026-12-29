---
"@promptowl/contextnest-community": patch
---

Asking a large nest what changed since a moment (`GET /nests/:nestId/changes`) no longer works through every document in it. The server first picks the documents whose dates say they can have changed, and checks access, review status and approved text for those only. The answer is the same as before.
