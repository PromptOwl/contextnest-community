# Tracker 0: access cells with no example of their own

Every `deny` and `hidden` cell in the access table names an example. In some rows, though, that example exercises only one action, and the cell's id is repeated across the row. These tests cover the other actions. The PRD can adopt them as example rows.

| Cell | Example named | What it covers | New test (file) |
|---|---|---|---|
| removed member · create | EX-69 (update only) | `POST /nodes` via the view gives 404, and no task is created | `AT-removed-create` (rest.test.ts) |
| removed member · move | EX-69 | `PATCH {stage}` via the view gives 404, and T1 stays in todo | `AT-removed-move` (rest.test.ts) |
| removed member · assign | EX-69 | `PATCH {assignee}` via the view gives 404, and the assignee is unchanged | `AT-removed-assign` (rest.test.ts) |
| removed member · comment | EX-69 | `POST …/comments` via the view gives 404, and no comment is added | `AT-removed-comment` (rest.test.ts) |
| removed member · open | EX-69 | the page an open lands on (`GET T1`) gives 404 | `AT-removed-open` (rest.test.ts) |
| anonymous · create, update, move, assign, comment | EX-70 (read only) | each write via the view gives 401, and nothing changes | `AT-anon-write` (rest.test.ts) |
| anonymous · move (rank) | EX-70 | the b-1 rank via the view gives 401 | `AT-anon-rank` (rest.test.ts) |
| superadmin, not a member · create, update, move, assign, comment (and rank) | EX-22 (read only) | each write via the view gives 404, and nothing changes | `AT-superadmin-write` (rest.test.ts) |
| read-only key · create | EX-72 (update, comment) | `POST /nodes` gives 403 "This API key is read-only…", and no task is created | `AT-rokey-create` (rest.test.ts) |
| read-only key · move | EX-72 | `PATCH {stage}` and the b-1 rank give 403, and nothing moves | `AT-rokey-move` (rest.test.ts) |
| read-only key · assign | EX-72 | `PATCH {assignee}` gives 403, and the assignee is unchanged | `AT-rokey-assign` (rest.test.ts) |

The open cells for anonymous callers, superadmins and read-only keys are covered by their example as written (EX-70, EX-22, EX-71): no page, or a page with no bridge, means nothing to open. The read-only key's comment cell is covered by EX-72.
