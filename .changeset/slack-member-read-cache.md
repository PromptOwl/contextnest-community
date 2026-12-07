---
"@promptowl/contextnest-community": patch
---

Big Slack channels stay bound. Reading a channel's members now takes each person's profile from the 24-hour profile cache and asks Slack only for people missing from it, a few at a time. Before, every guard check, bind and card routing asked Slack once per member, one after another, so a channel with a few hundred people timed out and paused. A profile that is out of date and that Slack cannot refresh still counts as unknown, so the guard still says no when it is unsure.
