---
"@promptowl/contextnest-community": patch
---

A reviewer steward who holds only read access on the nest can now archive and restore a document they review in the web app. Before, the request was refused for missing write access before the steward check ran, although the Archive action was shown to them. A caller who is not a steward of the document still gets "Only a steward of this document can archive it."
