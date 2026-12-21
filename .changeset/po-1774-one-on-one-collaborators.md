---
"@promptowl/contextnest-community": patch
---

The Collaborators tab of a one-on-one conversation's shared nest no longer shows "You don't have access" and "Nobody's been added yet". It now says that the nest is shared by the two people in the conversation and names them. After the shared nest is stopped, it also says that the nest is read-only. `GET /nests/:nestId` now returns `one_on_one: { stopped, people }` for such a nest.
