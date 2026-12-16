---
"@promptowl/contextnest-community": patch
---

Saving a nest as a template now leaves out documents that hold a Stripe-style key, a PEM private key, a JWT, a Google API key, a password in a connection string, or a `password: …` / `API_KEY=…` line. The outbound message log and the judge-failure log redact the same shapes.
