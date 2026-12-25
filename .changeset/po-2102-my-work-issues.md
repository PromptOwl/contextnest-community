---
"@promptowl/contextnest-community": minor
---

My Work can list every task you are assigned to or wrote, in one call (PO-2102). Name `issues` in `sections` of `context_my_work` or `GET /me/work`. Each row has the author, parent, stage, status, created and updated dates, and the tags as stored. `include_done` adds finished tasks. `cursor` pages through them, newest first. Without `issues` the answer is unchanged. A new index on version authors (migration 130) keeps the lookup off a per-nest scan.
