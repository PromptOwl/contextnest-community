---
"@promptowl/contextnest-community": minor
---

Apps that keep a copy of a nest, or send messages over a weak connection, can trust what the server answers.

- **`GET /nests/:id/changes` no longer skips what is saved during a call.** `now` is taken before the changes are read and set 10 seconds back, so a note saved, approved or deleted meanwhile comes with the next call. A change can come twice.
- **`GET /nests/:id/nodes` has an `ETag`.** With `If-None-Match`, an unchanged listing is `304` with no body. A client that may only read uses it to find out cheaply whether notes are gone.
- **A message can be sent again without a double.** With the same `client.nonce`, a repeated message or reply is answered with the one that is already there, and nobody is notified twice. If the server stops between saving a message and notifying, sending it again does not notify.
- **A search across nests names the nests it could not search**, in `failed_nests`, over REST and MCP `context_search`.

One migration (133) runs at start: a new empty table.
