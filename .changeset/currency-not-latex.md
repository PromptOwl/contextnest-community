---
"@promptowl/contextnest-community": patch
---

Dollar amounts in a document read as written. "Client dinners up to $100 per person (was $80)" no longer turns into italic math in the read view, the editor's Preview, version history or the public reader. Single-dollar inline math follows the pandoc rule (the opening `$` is not followed by a space or digit, the closing `$` is not preceded by a space or followed by a digit), so `$x^2$` and `$$…$$` blocks still typeset.
