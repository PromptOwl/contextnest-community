---
"@promptowl/contextnest-community": patch
---

Surfaces log lines now name the install and the binding whenever they are known (po-1447 QA). A failed Slack card update, for example after the bot token is revoked, now logs `[surfaces] card failed: code=account_inactive install=<id> binding=<id> proposal=<id> call=update`. The card delete, permalink, record title and redaction notice lines, the guard sweep, the judge, the commit window guard, proposal withdrawal and other binding-level lines carry the same ids. No line contains message text, tokens or secrets.
