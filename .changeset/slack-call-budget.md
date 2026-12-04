---
"@promptowl/contextnest-community": patch
---

Slack read calls now share one budget per workspace and per method, so binds, guard re-checks and profile fills no longer burst past Slack's per-minute limits. A call waits for a free slot for up to 8 seconds. A Slack answer of 429 with a short `Retry-After` is waited out and retried once, so it no longer fails the guard check. `SLACK_CALL_BUDGET=false` turns the budget off.

Binding a big channel when most member profiles are not cached now starts the bulk profile fill (`users.list`) instead of one `users.info` call per member. The bind answers "Nest is reading this workspace's member profiles. Try again in a few minutes." and works when the fill is done. A periodic re-check that meets the same fill keeps its last verdict and does not pause the channel.
