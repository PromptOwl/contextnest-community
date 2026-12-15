---
"@promptowl/contextnest-community": minor
---

Cold start in channels, story 5 (PO-1553): behind `CHANNEL_TURN_CHECK` (off by default), a small model checks every few messages whether a channel's talk holds something settled, and only a yes starts the nest agent's full run. Joined to one check a minute per channel, a daily limit per nest shown in the channel header, one check across server processes, and a ledger row per check with counts and cost, never text.
