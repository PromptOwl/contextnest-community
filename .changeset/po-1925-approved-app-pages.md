---
"@promptowl/contextnest-community": patch
---

In a governed nest, an app page runs only its approved version. This applies to a view frame, the hosted page, `?format=raw` and public links. A draft or pending version is not served as a page: `?v=` for that version returns "Version not found". A page that nobody has approved yet shows "This page is waiting for review" and runs no code. You can still read and edit the draft as text in the editor and in version history.
