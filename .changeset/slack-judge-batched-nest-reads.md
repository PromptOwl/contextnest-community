---
"@promptowl/contextnest-community": patch
---

Slack cards come back faster for big nests. Before each judgement, Nest reads the documents in the listener's folders; it now reads them 32 at a time instead of one after another. On hosted storage, where every read is a network round trip, a folder with hundreds of documents no longer holds up an explicit ask such as "remember: …". The judge sees exactly the same text as before.
