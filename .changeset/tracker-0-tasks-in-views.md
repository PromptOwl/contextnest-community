---
"@promptowl/contextnest-community": minor
---

Live views and apps can read and edit tasks with every field, and a click on a task opens its full page. A view `data` block with `select` returns one row per task, read as the viewer and every author of the view and its page. The app's bridge can create, update, move, rank and comment on tasks as the viewer, through the normal routes and review rules. The server checks every bridged write again (trust, kill switches, 60 writes a minute) and refuses a write to a task that is not one of the view's rows. New MCP tool `context_board_rank`; `context_update` takes `base_version` and `stage`.

Changes outside views: saving a board column's order keeps the places of cards the request leaves out, and drops cards that are no longer in the column. An edit to a prime document always goes to review, also when the edit removes the prime tag. A task write that names a parent the writer cannot read is refused with "parent not found", the same answer as a parent that does not exist. A `stage` that is not in the nest's stage list is refused. A PATCH with an `X-Base-Version` header that is not a whole number is refused with 400.
