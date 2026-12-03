---
"@promptowl/contextnest-community": patch
---

Bulk update, bulk move and bulk delete no longer wait for a nest checkpoint after each row. The checkpoint and the index update now run once, after the last row. Before, the background seal of row 1 held the vault lock while row 2 waited for it, so each row of a batch paid for one full seal. On a nest stored on a network mount (Cloud Storage), this made a 5-row batch take more than a minute.
