---
"@promptowl/contextnest-community": patch
---

The billing confirmation no longer tells one organization about another's people. Sharing a nest, a document, a team or a steward role as an editor or user asks first whether or not the person already holds that seat somewhere else on the server, and the answer (REST `409 billing_confirm`, MCP `BILLING_CONFIRMATION_REQUIRED`) is the same whether or not the address has an account: no user id, and `from` is this grant's own starting level. Billing is unchanged: each person is still billed once. The plan limit is now checked after the confirmation.
