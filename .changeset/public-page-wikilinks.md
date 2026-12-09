---
"@promptowl/contextnest-community": patch
---

A document opened through its public link shows its `[[links]]` as links or plain words, never as raw `[[nodes/…|Label]]` markup. A link goes to the other document's own public page only when that document has a live public link in the same nest; anything else (a private document, a draft, a passcode, email or invite link, a revoked or expired link, another nest) shows just the label written in the text, so the page reveals nothing about it. The link-preview excerpt reads links the same way, and headings on the page carry anchors so `[[doc#section]]` lands on the section. With comments on, a link opens the other page in a new tab, not inside the comment frame.
