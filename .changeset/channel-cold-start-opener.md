---
"@promptowl/contextnest-community": minor
---

A new channel starts with something to say (PO-1549). Its first message comes from the nest agent, called "<nest name> agent". It names up to three documents that match the channel's name and purpose, says what is open about each (no owner named, in review), and offers two questions a person can tap into the composer. It names a document only when every member of the channel can read it. If nothing matches, it says so and offers three ways to start. If the search fails, the channel still works and the message offers Try again, which updates the message on every open screen. No model is called. Existing channels and direct messages get no first message. `CHANNEL_OPENER=false` turns it off.
