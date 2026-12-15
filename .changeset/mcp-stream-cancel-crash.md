---
"@promptowl/contextnest-community": patch
---

Fix: an MCP connection (a metacognition agent's, or Hootie's outside tools) closed while the outside server was still sending no longer crashes the server process; the request is hung up instead.
