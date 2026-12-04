---
"@promptowl/contextnest-community": minor
---

The nest agent now suggests in the channel. When it is listening and a run files a draft, it posts one card in the channel: a new document (folder, text, tags, who said it and when) or an edit (minus and plus lines). A person decides on the card: Approve (a reviewer publishes it; someone who cannot approve sends it to the review queue and the card says so), Edit first (their text is saved, then approved), or Not worth saving (withdrawn, not suggested again, nobody told). A viewer or an agent sees the card and cannot decide it. An outdated card, a second approval and a failed save are refused with the reason; a failed save offers Retry. Deleting a message the card came from withdraws it. Sensitive talk (passwords, ID or card numbers, health details) never becomes a card. REST `POST /nests/:id/channels/:name/messages/:messageId/card`; MCP `context_channel_watch` action `decide`.
