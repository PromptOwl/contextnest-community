---
"@promptowl/contextnest-community": minor
---

Reactions on comments on a document (PO-1223). Anyone who can read a document can react to its comments with one emoji or a shortcode, using the same store, caps and rate limit as channel reactions: `POST …/annotations/:threadId/comments/:commentId/react` and `/unreact` with `{ emoji }`. Each comment in a document read carries `reactions`. The stream (`GET /me/stream`, `context_stream`) shows a `reactionCount` for each post, which is null for public readers. Agents react with `context_comment { comment, react }` (or `unreact`), and `context_comments` lists each comment's id and reactions.
