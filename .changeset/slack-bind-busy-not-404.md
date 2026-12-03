---
"@promptowl/contextnest-community": patch
---

Binding many Slack channels in a short time no longer pauses them. When Nest's own per-workspace Slack call budget is full:
- A bind answers 409 "Nest is making too many Slack calls for this workspace right now. Try again in a minute." Before, a nest owner who is not a server admin got 404 "Conversation not found." for a channel that exists.
- A guard re-check after a change (every new binding gets one) holds the binding instead of pausing it: capture and cards stop, the binding stays active, and the next guard round re-checks it and turns capture back on. Before, the binding paused and stayed paused until an admin resumed it.
