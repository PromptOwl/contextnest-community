---
"@promptowl/contextnest-community": patch
---

MCP `context_get` now serves a never-approved draft to the people the web app shows it to: nest members, and a visibility-only reader on their own draft. The result is marked "Status: draft". Search, query and resolve still leave the draft out, and headless keys and hired agents are still refused. A document with an approved version still serves the approved text.
