---
"@promptowl/contextnest-community": patch
---

With `METRICS_ENABLED=true`, `/metrics` now also reports how Slack capture is keeping up: conversation windows waiting for or in judgement, how long a window waits before its judge starts and how long judging takes, how long each guard round takes, and how often Slack rate-limits the server, by Slack method. On a dev server with `SLACK_LOAD_TEST_ALLOWED=true`, setting `slack_load_test_nest` runs a one-off Slack load test inside the server and logs its report as `[load] report`.
