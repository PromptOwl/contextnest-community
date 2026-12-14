---
"@promptowl/contextnest-community": patch
---

Sending back, rejecting or withdrawing a review can no longer leave the document saying "in review" with no review open: the file is updated first, then the review and its version close together. Bulk approve keeps going when one document's version history fails to update, as single approve does.
