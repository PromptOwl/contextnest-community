---
"@promptowl/contextnest-community": patch
---

A document can no longer be renamed to a title that another live document in the same folder uses. Case is ignored. The rename answers 409 "Another document in this folder is already called …". The same title in another folder is still allowed, and so is the title of an archived document. When you restore an archived document and a live document in the same folder now has its title, Nest shows a warning and a dialog to give the restored document a new title. The restore response and `context_unarchive` also return a `title_clash`.
