---
"@promptowl/contextnest-community": patch
---

Fix the **Community** edition badge being clipped underneath the header search box when the left sidebar is collapsed on desktop widths (po-1758).

- Narrow the header search box at medium widths, so the badge shows in full beside it.
- Hide the badge on bars too narrow for it (window under about 1216px) instead of letting the search box cover it.
