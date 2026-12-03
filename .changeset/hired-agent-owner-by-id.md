---
"@promptowl/contextnest-community": patch
---

A hired key agent's owner is now stored by user id. An owner who changes their email keeps the agent, and a new account on the old address cannot let it go or show as its owner. Agents hired earlier get the owner id on the next start when the address still names a person. `GET /hire/me` and `context_agent_identity` return `owner: null` when the owner's account is gone; a nest owner or admin can still let the agent go.
