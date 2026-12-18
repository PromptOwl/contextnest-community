---
"@promptowl/contextnest-community": patch
---

The `stewards.yaml` sync reads a steward's role when it is on its own line under `- email:`, the form STEWARDSHIP.md shows. Before this fix, that role was dropped and every such steward became a reviewer, which also took a seat. A role other than editor, reviewer or viewer is now refused with an error that names the entry.
