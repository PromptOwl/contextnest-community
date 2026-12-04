---
"@promptowl/contextnest-community": minor
---

Slack linking gives nest access only as the owner chooses. A nest setting, `slack_link_access`, decides what happens when someone links their Slack account from a card in a nest they cannot open: `ask_owner` (the default for new nests) files an access request that the owner and admins approve or deny, `automatic` makes them a viewer at once as before, and `off` gives nothing. Set it in the nest's Settings ("Slack account links"), over REST (`PATCH /nests/:id/settings`) or over MCP (`context_surfaces_link_access_update`). A private DM nest or a channel's own nest never gives access this way. On upgrade, nests already bound to a Slack channel keep `automatic`; all others ask the owner.
