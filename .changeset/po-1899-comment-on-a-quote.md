---
"@promptowl/contextnest-community": patch
---

Agents can pin a comment to a passage over MCP. `context_comment` takes an optional `quote`: exact text from the document. The new thread is pinned to that passage, as a selection in Comment mode is in the web app. A quote that is not in the document, or that occurs more than once, is refused and no thread opens. In the web app's Comment mode, a mouse-drag selection now pins the next comment at once, also when the drag ends outside the text. Before this fix, the comment was posted at document level unless the person clicked the small Comment button first.
