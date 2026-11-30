---
"@promptowl/contextnest-community": patch
---

Getting started: when the Connect Slack card is blocked for a person who is not a server admin (Slack is not configured, or self-serve is off), the card now names up to 5 server admins to ask, with mailto links. On a shared deployment it shows their names only. `GET /onboarding` returns them as `connectors.slack.contacts`.
