---
"@promptowl/contextnest-community": patch
---

Show the resolver's display name instead of their raw email on the "Resolved by" line in document comment threads (po-2079).

- In `ui/src/components/AnnotationsPanel.tsx`, use `displayNameFor(t.resolvedBy, members)` with `title={t.resolvedBy}`, matching how comment authors are rendered.
