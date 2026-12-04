---
"@promptowl/contextnest-community": minor
---

The silent mention invite is now an explicit one. Mentioning someone outside the nest (with the people directory on) used to make them a reader with no sharing step; PO-1597 stopped that. Now the writer sees, right after posting, "Sal isn't in this nest. Invite Sal?". Someone who can share the nest invites through the ordinary share (Viewer by default, or Editor), with its notification and billing confirm. Someone who cannot share gets "Ask an owner to invite Sal", which files an access request the owners approve or deny in My Work. Nothing is granted until a person with sharing rights acts. Works in channel posts, document comments, document text and message edits. Agents see `not_in_nest` on `context_comment`, `context_create` and `context_update`, invite with `context_share_nest`, or ask with `context_request_access` and `invite` (PO-1625).
