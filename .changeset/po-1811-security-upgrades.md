---
"@promptowl/contextnest-community": patch
---

This version updates packages that had known security vulnerabilities, including `hono`, `nodemailer`, `markdown-it` and `zod`. A document with a very long run of `mailto:` text no longer blocks the server while its public page renders.

The server now answers 400 to a request whose path contains a backslash (`\`).
