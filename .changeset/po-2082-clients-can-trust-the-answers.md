---
"@promptowl/contextnest-community": minor
---

Apps that keep a copy of a nest, or send messages over a weak connection, can trust what the server answers.

- **`GET /nests/:id/changes` loses nothing between two calls.** `now` is taken before the changes are read and set 10 seconds back, so a note saved, approved or deleted during a call comes with the next one. A change can come twice.
- **Read-only members learn which notes were deleted.** `deleted` lists the notes that they could read at the time, without who deleted them. Before, it was always `null` for them. It is still `null` when the server can't say, for example for deletions from before this version.
- **`GET /nests/:id/nodes` has an `ETag`.** With `If-None-Match`, an unchanged listing is `304` with no body.
- **A message can be sent again without a double.** With the same `client.nonce`, a repeated message or reply is answered with the one that is already there, and nobody is notified twice.
- **A search across nests names the nests it could not search**, in `failed_nests`, over REST and MCP `context_search`.

Two migrations (133, 134) run at start: a nullable column and a new empty table.
