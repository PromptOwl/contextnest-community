---
"@promptowl/contextnest-community": patch
---

Slack stays responsive in big, busy workspaces. A change to someone's Slack profile now re-checks only the channels that person is in, not every channel in the workspace. At most 3 automatic judge runs work at once on a server; the rest wait their turn and are judged by the next 1-minute round. Explicit asks such as "remember: …" are never held back and are judged first.
