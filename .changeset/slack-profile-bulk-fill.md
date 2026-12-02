---
"@promptowl/contextnest-community": patch
---

Big Slack channels can be bound. Nest now fills its Slack profile cache in bulk — up to 200 people per call — shortly after a workspace is installed and again every 12 hours, so profiles never expire together. Before, binding or re-checking a channel looked up each uncached member one by one, and a channel with a few thousand people ran into Slack's rate limit and was refused. A missing profile still means Nest can't check the channel, so it still says no when unsure.
