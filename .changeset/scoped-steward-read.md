---
"@promptowl/contextnest-community": patch
---

A steward scoped to one document or one tag now reads only what that scope covers (po-1569). Before, any steward row gave read on the whole nest, so a document viewer steward on a private nest could list and open every document and its drafts. Only a nest-scope steward gets nest-wide read now; a document or tag steward reaches the nest the same way a share grantee does, and an editor steward keeps write on its own documents. The nest page no longer calls the nest-wide reads (census, people roster, external-edit count, pending pushes, review queue, settings) for anyone who reaches the nest only through a share or a scoped steward row, so those 404s are gone from the console.
