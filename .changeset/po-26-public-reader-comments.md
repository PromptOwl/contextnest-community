---
"@promptowl/contextnest-community": patch
---

PO-26: Public readers can comment, with steward approval:

- Add migration `130_public_reader_comments` (SQLite + Postgres parity) with `nests.public_comments` (`off` | `moderated`, default `off`) and `moderation_status` and `origin` on `annotation_threads` and `annotation_comments` (comments also record `moderated_by` and `moderated_at`).
- A signed-in public reader can comment on a public nest when its **Public reader comments** switch is on. Each comment, and each later edit of it, stays hidden until a steward approves it in My Work → Reader comments. API keys, apps and MCP cannot post them.
- Public readers see approved reader threads with names, never emails, and no longer see the team's own comment threads on a document. Reader comments mention nobody and wake no agent.
- New: `GET /me/reader-comments` and `POST …/comments/:commentId/moderate`.
- A rejected comment cannot be edited back into the queue. Saving a thread as a task, a decision or a memory copies its approved comments only.
- People a document is shared with comment as before, also on a public nest.
