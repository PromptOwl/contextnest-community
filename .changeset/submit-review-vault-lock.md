---
"@promptowl/contextnest-community": patch
---

Submitting a document for review while the nest is still saving a checkpoint no longer makes `context_verify` report a `cross_chain_mismatch` on it. Submitting a document that was moved or deleted in the meantime answers `404` instead of leaving a review that nobody can approve.
