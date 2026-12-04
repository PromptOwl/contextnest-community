---
"@promptowl/contextnest-community": patch
---

Server operators can tell nest owners about readers an @mention added without asking. From 2026-09-11 until the fix in PO-1597, with the people directory on, an @mention of someone off a nest made that person a read collaborator, with no share. `npm run admin:mention-readers` lists those rows (a dry run by default). With `--apply` it sends each affected owner one notification that names the people and opens the nest's Collaborators tab, where the owner removes or keeps them. It never removes anyone, and running it again sends nothing new. A notification of this kind in My Work now opens the nest on Collaborators.
