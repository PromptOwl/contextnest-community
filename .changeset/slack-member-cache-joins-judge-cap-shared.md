---
"@promptowl/contextnest-community": patch
---

A person who joins a Slack channel is now counted as a member of it at once, so a change to their Slack profile re-checks that channel too. A person who leaves is removed at once. The limit on automatic judge runs at a time now counts across all servers, not on each server, and a server admin can set it under Settings → Surfaces ("Judge runs at once", 1 to 20, default 3). A judge run that a stopped server left behind stops counting after 5 minutes. Explicit asks are still never held back.
