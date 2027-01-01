---
"@promptowl/contextnest-community": minor
---

Extend `message_reactions` to support reactions on document comment threads and document stream posts without adding a parallel table (po-1223).

- Migration `132_message_reactions_doc_targets` (SQLite + Postgres parity): make `thread_id`/`comment_id` nullable on `message_reactions`, add `version`, and replace the PK with partial unique indexes per target kind. On SQLite the rebuild is one transaction.
- Reuse C1 reaction validation (`parseEmoji`), caps, rate limits, and person + agent attribution for document comments and stream posts.
- Add `POST /nests/:nestId/nodes/:nodeId/annotations/:threadId/comments/:commentId/reactions` (and `/reactions/remove`) and attach reactions to `GET .../annotations`.
- Add `POST /me/stream/reactions` (and `/reactions/remove`), attach `reactions` to `GET /me/stream` items (`null` for public readers), and show counts in `context_stream`.
- Someone who reads a nest only because it is Organization or Public sees no reactions and can't add one. The document routes refuse a chat message. A read-only server refuses stream reactions (`503`).
- Extend MCP `context_message` (`react` / `unreact`) to handle stream post IDs and document comment IDs in addition to channel messages. Stream posts are refused while `EXPERIMENTAL_DOC_STREAM` is off.
- Add responsive `ReactionBar` / `ReactionPicker` controls to `AnnotationsPanel` and `DocStream`.
