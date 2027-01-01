---
"@promptowl/contextnest-community": patch
---

Pages load faster for people with many nests (PO-2078). The My Work badge now reads only its totals, from a new route, `GET /me/work/count`, instead of building the whole inbox on every page. A burst of changes causes one refresh for each browser tab, about 3.5 seconds after the first change, and a slow refresh finishes before the next one starts. `GET /me/work` stops its remaining database work when the client disconnects. The My Work preview shows when it is loading or could not load.
