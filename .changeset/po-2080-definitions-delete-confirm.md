---
"@promptowl/contextnest-community": patch
---

Add a confirmation prompt before permanently deleting a term on the Definitions page (po-2080).

- In `ui/src/components/DefinitionsPage.tsx`, clicking the trash icon now opens an `AlertDialog` (`Delete term "<term>"?`) with **Cancel** and destructive **Delete** buttons (with loading spinner) before calling `api.deleteDefinition`.
