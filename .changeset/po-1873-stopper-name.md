---
"@promptowl/contextnest-community": patch
---

Chat → Agents now names the person who stopped a run, for example "stopped by Dana Okafor", when the stop comes through the MCP tool `context_channels` with `action: "stop"`. Before, it showed the person's email address to everyone who could read the thread. A stop from the Stop button already showed the name.
