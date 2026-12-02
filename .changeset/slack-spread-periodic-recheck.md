---
"@promptowl/contextnest-community": patch
---

Many bound Slack channels no longer pause together at their daily check. The daily safety re-check now runs a few channels at a time instead of all at once, so it stays inside Slack's rate limits. If Slack still asks Nest to slow down during a daily re-check where nothing changed, the channel keeps running and is checked again half a minute later. A re-check caused by a real change (someone joined, left, or the nest's readers changed) still stops capture when it can't be completed.
