---
"@promptowl/contextnest-community": minor
---

One nest shape, story 1 (PO-1627): a nest has three views, Chat, Documents and Stream, behind one switch in its header, on the nest page and on its Chat page. Each nest opens on the view its owner picks: a new `opens_on` setting (`chat`, `documents` (default) or `stream`) on `GET/PATCH /nests/:id/settings`, carried as `nest.opens_on` on `GET /nests/:id`, and the MCP tool `context_opens_on` (migration 107 adds `nests.opens_on`). Instructions, Collaborators, Settings and the activity log are no longer tabs: the header's Setup button opens them as sections, with Where it opens first; a read-only member gets the three views and no Setup. Old links keep working: `?tab=activity`, `review` and `external-edits` open Stream; `?tab=settings`, `collaborators`, `instructions`, `fields` and `stewards` open Setup on that section.
