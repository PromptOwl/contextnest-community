---
"@promptowl/contextnest-community": patch
---

An @mention no longer adds anyone to a nest. Before, with the people directory on, mentioning someone who was not on the nest made them a read collaborator, with no sharing step. A removed member or a server admin who was never added came back the same way. Now such a mention adds nobody. It reaches only someone who can already open the document, such as a reader of a public or org nest. Share the nest from Collaborators (or MCP `context_share_nest`) to let someone in. A mention written while someone was off the nest also stays out of their My Work if they are shared in later (PO-1597).
