---
"@promptowl/contextnest-community": minor
---

Approvals in Slack (PO-1762). A document submitted for review now reaches each reviewer who is linked to Slack as a DM from the Nest app, with Approve, Request changes and Reject (the last two ask for a note) and Open in ContextNest. A click counts only from that person, in their own DM, on the version the DM was sent for; an edit that lands first moves the DM to the new version instead. Every copy is updated in place when the review is decided anywhere, the submitter gets the verdict, bursts become one summary, SLA escalations reply "Overdue", and disconnecting marks open DMs "No longer connected". Admins can turn it off with `approvals_dm` in Surfaces settings; each person can turn theirs off on the Account page. Email is unchanged.
