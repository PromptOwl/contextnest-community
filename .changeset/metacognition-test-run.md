---
"@promptowl/contextnest-community": minor
---

Test run for a metacognition agent (PO-1558 EX-3). `POST /nests/:id/metacognition/:node/run` takes `dry_run: true`. The agent reads and drafts as usual, but it files nothing. Proposals, comments, notifications and access requests are recorded in the run trace as `would` (with the text it would have filed), and `mcp_call` is not made, so a test run has no side effects. It also does not withdraw its own rejected drafts. The trace adds `dry_run`, `read` (the documents it opened) and `would`, and the run is billed like any other. A test run is marked `triggered_by: "test:<email>"`, and it never becomes the agent's memory or the baseline for "nothing changed since the last run". Before the first approval, a test run may use the owner's latest instructions, but never a hidden Surfaces edit. "Keep this nest current" gains a Test run button that shows what it read, what it would suggest and what it cost.
