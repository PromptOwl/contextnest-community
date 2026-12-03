---
"@promptowl/contextnest-community": patch
---

The Relations list on a task now shows the stage of each related task as an icon: a dashed circle at the first stage, a circle that fills more at each later stage in the stage colour, a green check when done and a grey cross when cancelled. The tooltip names the stage. An open "Blocked by" task keeps its title in red. The relations response carries `stage` on each related node. The blocked badge on board cards, My Work rows and the Relations header is now a red icon with the count of open blockers; the tooltip says "Blocked by N open tasks".
