---
"@promptowl/contextnest-community": patch
---

The control room Overview shows a server administrator a "Slack workspaces" card with the load on each connected workspace: Slack calls and rate-limited (429) answers since the last server restart, paused channels, the judge queue and the median judge time. `GET /surfaces/status` returns these numbers as `metrics` on each install.
