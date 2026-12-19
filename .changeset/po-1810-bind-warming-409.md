---
"@promptowl/contextnest-community": patch
---

While Nest reads a Slack workspace's member profiles, a nest owner who is not a server admin and binds a channel now gets 409 "Nest is reading this workspace's member profiles. Try again in a few minutes." Before, they got 404 "Conversation not found." A server admin already got the 409. During the read, every bind from a person who is not an admin gets the same answer, whatever the channel, so the answer does not show which channels exist.
