---
"@promptowl/contextnest-community": patch
---

The eye button on a secret field in Server settings (Surfaces buffer key, Slack client secret and signing secret, and the other write-only keys) is disabled while the box is empty, with a tooltip that says saved values stay hidden. A saved secret is never sent back to the browser, so before this change the button did nothing (PO-1525).
