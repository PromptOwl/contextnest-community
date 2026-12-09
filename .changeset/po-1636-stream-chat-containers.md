---
"@promptowl/contextnest-community": patch
---

Fixed (PO-1636): the document stream (`GET /me/stream`, MCP `context_stream`) listed a nest's direct messages, group conversations and private channels to every member who reads the whole nest, not only to their members. A DM or private channel now shows only to its members, in items, `total` and the facet counts alike; its members still see it on the stream.

Fixed (PO-1636, follow-up): the same member could still learn of a direct message or private channel they are not in from four whole-nest reads: `GET /nests/:id/comment-counts` (its id and message counts), `GET /nests/:id/export?format=bundle` (its file, its version history, and the nest's checkpoint chain, which lists every document), `GET /nests/:id/folders` (folder counts), and the structure compliance report (`GET /nests/:id/structure?report=1`, `POST /nests/:id/structure/check`, and the count a save returns). MCP `context_overview` also counted them in "N node(s) not visible to you". All of them now leave those chats out; their members are unaffected. A bundle exported by a member who is not in every chat no longer carries the nest's checkpoint chain; the importer starts a new one.

Fixed (PO-1636, found on the red-team recording): a member in no DM still got an empty `conversations` folder in the Documents tree and in `GET /nests/:id/folders` (with or without `recursive`), present only because a DM existed. A chat folder (`conversations/`, `channels/`) is now listed only when it holds a chat the caller can read; its members still see it.

Fixed (PO-1636, review): a bundle export by a member who is not in every chat is in the access log again. A bundle without the checkpoint chain says so in the response header `X-Bundle-Checkpoints: omitted`. The structure compliance report no longer names a chat folder (for example `conversations` under a closed structure) to a member who is in no chat in it. MCP `context_overview` no longer counts a DM or a private channel in "N node(s) not visible to you" for any caller, not only for a whole-nest member.
