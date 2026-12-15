---
"@promptowl/contextnest-community": patch
---

Dollar amounts in a document read as written. "Client dinners up to $100 per person (was $80)" no longer turns into italic math in the read view, the editor's Preview, version history or the public reader. A single-dollar span is read as money when there is a space just inside either dollar or a digit right after the closing one; otherwise it is math, so `$x^2$`, `$2x + 3$`, `$1/2$` and `$$…$$` blocks still typeset.
