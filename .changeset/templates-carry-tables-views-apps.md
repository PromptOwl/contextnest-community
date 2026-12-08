---
"@promptowl/contextnest-community": minor
---

Templates can carry tables, dashboards and apps (PO-1618). A template manifest takes `tables`, `views` and `artifacts` lists. On apply, a dashboard that names the template's own table or page is rewired to the new nest's copy, so it shows the new nest's rows. Validation is all-or-nothing (422 before any write). Re-apply, human-edit, upgrade, draft and dry-run rules are the same as for documents. When tables or artifacts are off on the server, those items are skipped with a note, and a dashboard that names one says so. The recipe card and its detail show the tables, dashboards, apps and pages a template gives. Migration `108_seed_item_carried_kinds` widens the seed item kinds.
