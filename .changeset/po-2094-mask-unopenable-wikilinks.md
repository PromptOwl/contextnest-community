---
"@promptowl/contextnest-community": patch
---

Mask links to unopenable tasks/nodes as "1 item you can't open" in normal sentences and standalone lines, matching checklist lines (po-2094, PO-1855).

- In `ui/src/components/DocumentViewer.tsx`, when `!plainLinks && scope && nodes && !resolveWikiTarget(nodes, target)`, render `<span className="text-muted-foreground">{CANT_OPEN}</span>` with no title, no `+` toggle, and no hover preview.
