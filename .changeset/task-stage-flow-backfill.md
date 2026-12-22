---
"@promptowl/contextnest-community": patch
---

Older and imported nests now get task stages. A nest whose task rules have no stage flow gets one built from the stage tags its tasks already use: early stages such as backlog first, closing stages such as done last, and new tasks start in icebox or backlog. This runs once on the first start after this update, and on every import. An import that uses no stage tags gets the same five stages as a new nest. A nest that already has a stage flow, or whose tasks use no stage tags, is not changed. Every other task rule, such as ticket numbering, is kept.
