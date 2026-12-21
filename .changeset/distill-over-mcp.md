---
"@promptowl/contextnest-community": minor
---

Distill from your agent, all of it. `context_distill` now works on a nest's own MCP address too, and takes any `source` that the Distill page takes. Two new tools: `context_distill_jobs` (your runs and their progress) and `context_distill_schedules` (list, create, update, delete, restore, run). A key for one nest can distill into that nest over MCP. Hootie has the three tools, and asks before it starts or changes anything; in a channel it has only `context_distill`. Its card for a removal can now say how to undo it.

Changes to know about:

- **A server admin who was not added to a nest** can no longer distill into it, or see its schedules. An admin who was added has the rank they were added with. An active schedule of such an admin pauses at its next check. This lists the active schedules whose owner has no collaborator row on the nest; the ones of a server admin who is also in no team and no nest steward there will pause: `SELECT s.id, s.nest_id, u.email FROM distill_schedules s JOIN users u ON u.id = s.user_id JOIN nests n ON n.id = s.nest_id WHERE s.enabled = 1 AND s.deleted_at IS NULL AND s.user_id <> n.user_id AND NOT EXISTS (SELECT 1 FROM nest_collaborators c WHERE c.nest_id = s.nest_id AND c.user_id = s.user_id)`.
- **A distill follows the approved ontology only.** An edit to the nest's distill ontology takes effect once it is approved; until then the approved version, or the built-in text, is used. An ontology that is archived, or whose file cannot be read, counts as not approved. Agent mode no longer writes the ontology document into the nest.
- **40 schedules for each person, deleted ones included**, besides the 20 that are not deleted. The caps are checked before the source is read.
- **On `/mcp`, a refused `context_distill` is now a tool error** with a `code`, not plain text. `url` is no longer required, because `source` can take its place.
