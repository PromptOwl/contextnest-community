---
"@promptowl/contextnest-community": patch
---

Mask links to unopenable tasks/nodes as "1 item you can't open" in normal sentences and standalone lines, matching checklist lines (po-2094, PO-1855).

- In `ui/src/components/DocumentViewer.tsx`, a link that the reader cannot open shows "1 item you can't open" with no title, no `+` toggle and no hover preview. While the nest's document list loads, or when it fails to load, the reader sees "…" and not the title. Checklist lines follow the same rule.
- A person who can write across the nest still sees a link to a missing document as a broken link that they can click to create it.
- A link to a section (`[[Doc#Section]]`) resolves to its document.
