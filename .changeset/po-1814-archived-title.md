---
"@promptowl/contextnest-community": patch
---

You may try to create a document with the title of an archived document. The error now says that an archived document already uses this title, with a "Restore it" button. Before, it said only "A document already exists at nodes/…", and that document was not in the Documents list. The response has `code: "archived_title"` and the archived document's `node_id`.
