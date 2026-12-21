---
"@promptowl/contextnest-community": patch
---

When the People directory setting is on, the Chat `@` picker now suggests people outside the nest. Type part of a name or the full address, for example `@gil` or `@gil@globex.test`. Before, the picker said "No one here matches", but the mention still reached the person when the message was sent. The picker inserts the person's address, and the invite offer works as before. While the setting is off, the picker shows only the nest's people. `GET /people/suggest?for=mention` gives these suggestions.
