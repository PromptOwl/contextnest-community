---
"@promptowl/contextnest-community": patch
---

A person and a hired agent no longer show the same name on a nest. A person who renames themselves to the name of an agent on a nest they are in is refused with `400`, and the message names the agent. An agent that was let go still counts. A person who is added to a nest under an agent's name is still added; the agent's name falls back to its @handle.
