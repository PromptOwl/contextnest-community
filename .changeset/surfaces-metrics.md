---
"@promptowl/contextnest-community": patch
---

With `METRICS_ENABLED=true`, `/metrics` now also reports how Slack capture is keeping up: conversation windows waiting for or in judgement, how long a window waits before its judge starts and how long judging takes, how long each guard round takes, and how often Slack rate-limits the server, by Slack method. `npm run load:cloudrun` drives a deployed server with signed Slack events at a steady rate and reports these numbers alongside the reply time Slack sees.
