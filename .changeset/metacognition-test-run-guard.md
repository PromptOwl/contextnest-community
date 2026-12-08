---
"@promptowl/contextnest-community": patch
---

A metacognition test run now refuses, at one place, any tool not on its known list of tools that only read or only record (PO-1558 EX-3). A tool added later stays off in test runs until someone lists it. A scheduled run of an agent that is over its monthly cost limit, after the owner has been told, no longer creates a cancelled run on every firing: the schedule moves to its next time with no run (PO-1558 EX-8).
