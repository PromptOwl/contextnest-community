---
"@promptowl/contextnest-community": minor
---

A view app can know who is signed in (PO-1770). Tag a view `view:viewer` and each of its app frames gets the person viewing as `<script type="application/json" id="nest-viewer">{"id","email","name"}</script>`, next to `nest-data`, so the app can assign work to them. Opt-in per view, read from the approved version; only the viewer's own identity, only for members, only when the frame gets data. Without the tag nothing changes; `/p` never carries it.
