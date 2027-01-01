---
"@promptowl/contextnest-community": patch
---

The web editor no longer saves over a colleague's change (po-2148). When someone else saved the document while you were editing, changes that do not clash are merged and saved together: text in different paragraphs, title, tags and schedule. When you both changed the same thing, nothing is saved, your edits stay in the editor, and a dialog shows both versions with **Keep editing mine**, **Use theirs** and **Save mine instead**.
