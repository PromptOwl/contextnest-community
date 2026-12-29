---
"@promptowl/contextnest-community": patch
---

Stop the web editor from silently overwriting a colleague's edits on `409 Version conflict` (po-2148).

- Add conservative 3-way paragraph merge helper `mergeDisjointParagraphs` (`ui/src/lib/merge-conflict.ts`).
- In `ui/src/components/DocumentEditor.tsx`:
  - Fetch the server's latest body on `409 Version conflict`.
  - Auto-merge and save once when edits touch disjoint paragraphs (**EX-1**).
  - For overlapping or structural edits, save nothing, keep the user's text in the editor, and open a conflict resolution dialog showing both versions side by side with **Keep editing mine**, **Use theirs**, and **Save mine instead** (**EX-2**, **EX-3**).
