---
"@promptowl/contextnest-community": minor
---

Email a nest. A new member gets a welcome email for the nest. People can email the nest, and Hootie answers by email. Notifications go out as gated emails and digests, with an unsubscribe page and an Email section on Your Account. A nest owner can turn email replies on or off for each nest.

Apps that sign in with ContextNest (OAuth) can use the REST API and the nest deep link `/mcp/nests/<id>`. An app always reaches a nest as the person is in it. A server admin's app does not get the admin override, on REST or on MCP.

`context_ask_nest`, `context_nest_email` and `context_init` are available on `/mcp`, and `/index` and `nest_index` include `me`.
