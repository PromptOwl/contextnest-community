---
"@promptowl/contextnest-community": patch
---

Rollup 4 review fixes. Write answers keep the old `not_in_nest` and `invite_action` fields beside `needs_access` for anyone outside the nest, so existing clients keep working. A database that ran the Slack link migration under its first id (`109_nest_slack_link_access`) no longer runs it again. Clearing leftover chat rows keeps a document or tag steward's DMs and private channels. The Slack link setting is set in nest Settings or `PATCH /nests/:id/settings`; the two extra MCP tools are removed.
